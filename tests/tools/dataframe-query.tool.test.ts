/**
 * @fileoverview Tests for fdic_dataframe_query over a real in-memory DuckDB
 * canvas: canvas_unavailable, the zero-row page, preview- and row_limit-bound
 * pages, preview clamped to row_limit, register_as with an exact count, every
 * SQL rejection rethrown under this tool's reason with its contract recovery,
 * register_as_clash on one tenant's state and its contract recovery,
 * register_as_too_large past the
 * staging budget, blank and malformed inputs, and result values in both
 * structuredContent and the rendered table.
 * @module tests/tools/dataframe-query.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import type { DataCanvas } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode, validationError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dataframeQueryTool } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import {
  type CanvasBridge,
  getCanvasBridge,
  initCanvasBridge,
} from '@/services/canvas-bridge/canvas-bridge.js';
import { createDuckdbCanvas, tenantSession } from '../helpers/canvas.js';
import {
  contractRecovery,
  readMarkdownText,
  structured,
  textOf,
  toolError,
} from '../helpers/tool-results.js';

type Output = z.infer<typeof dataframeQueryTool.output> & {
  cap?: number;
  notice?: string;
  shown?: number;
  truncated?: boolean;
};
type Input = z.input<typeof dataframeQueryTool.input>;

const tool = dataframeQueryTool;
const FIVE_ROWS = 'SELECT * FROM (VALUES (1), (2), (3), (4), (5)) t(x)';

let duck: DataCanvas;

beforeEach(() => {
  duck = createDuckdbCanvas();
  initCanvasBridge(duck);
});

afterEach(async () => {
  vi.restoreAllMocks();
  initCanvasBridge(undefined);
  await duck.shutdown(createMockContext());
});

async function run(input: Input) {
  const result = await runToolContract(tool, input);
  return { result, text: textOf(result) };
}

describe('pages through the production contract', () => {
  it('keeps numeric aliases in projection order and includes keys found only in later rows', () => {
    const rendered = tool.format?.({
      requested_row_limit: 2,
      effective_row_limit: 2,
      effective_preview: 2,
      row_count: 2,
      row_count_capped: false,
      columns: ['10', '2'],
      rows: [
        { '10': 1, '2': 2 },
        { '10': 3, '2': 4, constructor: 'tail' },
      ],
    });
    expect(rendered).toEqual([
      {
        type: 'text',
        text: expect.stringContaining(
          '| 10 | 2 | constructor |\n| --- | --- | --- |\n| 1 | 2 |  |\n| 3 | 4 | tail |',
        ),
      },
    ]);
  });

  it.each([
    'SELECT 1 AS df_ABCDE_FGHIJ',
    'WITH df_ABCDE_FGHIJ AS (SELECT 1 AS n) SELECT * FROM df_ABCDE_FGHIJ',
    'SELECT 1 AS n /* previously used df_ABCDE_FGHIJ */',
    'SELECT n FROM (WITH df_ABCDE_FGHIJ AS (SELECT 1 AS n) SELECT * FROM df_ABCDE_FGHIJ) nested',
    'SELECT 1 AS "df_ABCDE_FGHIJ"',
    'SELECT 1 AS n -- df_ABCDE_FGHIJ',
  ])('resolves SQL scope with DuckDB: %s', async (sql) => {
    const { result, text } = await run({ sql });
    expect(result.isError).not.toBe(true);
    expect(structured<Output>(result).rows).toHaveLength(1);
    expect(text).toContain('**1 row(s)**');
  });

  it('accepts oversized row_limit and preview while disclosing effective execution bounds', async () => {
    const { result, text } = await run({
      sql: FIVE_ROWS,
      row_limit: 1_000_000,
      preview: 1_000_001,
    });
    expect(result.isError).not.toBe(true);
    expect(structured<Output>(result)).toMatchObject({
      row_count: 5,
      row_count_capped: false,
      requested_row_limit: 1_000_000,
      effective_row_limit: 10_000,
      requested_preview: 1_000_001,
      effective_preview: 10_000,
    });
    expect(text).toContain(
      'Requested row_limit 1000000; effective row_limit 10000. Preview: requested 1000001, effective 10000.',
    );
    expect(text).toContain('OFFSET');
  });

  it.each([10_000, 10_001, 1_000_000])(
    'caps row_limit %i before querying and supports ordered continuation',
    async (requested) => {
      const sql = 'SELECT unnest AS x FROM unnest(generate_series(1, 10002)) ORDER BY x';
      const first = await run({ sql, row_limit: requested, preview: 10_001 });
      expect(first.result.isError).not.toBe(true);
      expect(structured<Output>(first.result)).toMatchObject({
        requested_row_limit: requested,
        effective_row_limit: 10_000,
        requested_preview: 10_001,
        effective_preview: 10_000,
        row_count: 10_000,
        row_count_capped: true,
      });
      expect(structured<Output>(first.result).rows).toHaveLength(10_000);
      expect(first.text).toContain('OFFSET');
      expect(first.text).not.toContain('raise row_limit');
      const second = await run({ sql: `${sql} LIMIT 10000 OFFSET 10000`, row_limit: requested });
      expect(structured<Output>(second.result)).toMatchObject({
        row_count: 2,
        row_count_capped: false,
        rows: [{ x: '10001' }, { x: '10002' }],
      });
      const pastEnd = await run({ sql: `${sql} LIMIT 10000 OFFSET 20000`, row_limit: requested });
      expect(structured<Output>(pastEnd.result)).toMatchObject({
        row_count: 0,
        row_count_capped: false,
        rows: [],
      });
      expect(pastEnd.text).toContain('returned no rows');
    },
  );

  it('keeps register_as exact above the execution cap and exposes bounded preview on both surfaces', async () => {
    const { result, text } = await run({
      sql: 'SELECT unnest AS x FROM unnest(generate_series(1, 10002))',
      row_limit: 1_000_000,
      preview: 10_001,
      register_as: 'df_BOUND_00001',
    });
    expect(structured<Output>(result)).toMatchObject({
      row_count: 10_002,
      row_count_capped: false,
      registered_as: 'df_BOUND_00001',
      effective_row_limit: 10_000,
      effective_preview: 10_000,
    });
    expect(structured<Output>(result).rows).toHaveLength(10_000);
    expect(text).toContain('showing 10000 of 10002');
    expect(text).toContain('query df_BOUND_00001');
  });

  it('keeps active data literal on the text surface and unchanged in structuredContent', async () => {
    const { result, text } = await run({
      sql: `SELECT '<b>*x*</b>' AS "[label](https://example.com)"`,
    });
    expect(structured<Output>(result).rows).toEqual([
      { '[label](https://example.com)': '<b>*x*</b>' },
    ]);
    expect(text).toContain('\\<b\\>\\*x\\*\\</b\\>');
    expect(text).toContain('\\[label\\]');
  });
  it('fails canvas_unavailable pointing at offset pages first when the canvas is off', async () => {
    initCanvasBridge(undefined);
    const { result, text } = await run({ sql: 'SELECT 1' });
    const hint =
      'Dataframes are off in this deployment; page fdic_query_financials and fdic_get_deposits with offset and next_offset instead. A self-hosted server turns them on with CANVAS_PROVIDER_TYPE=duckdb.';
    expect(toolError(result)).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'canvas_unavailable', recovery: { hint } },
    });
    expect(readMarkdownText(text).split('\n')).toContain(`Recovery: ${hint}`);
  });

  it('validates the zero-row page with its notice on both surfaces', async () => {
    const { result, text } = await run({ sql: 'SELECT 1 AS x WHERE false' });
    const output = structured<Output>(result);
    expect(output).toMatchObject({
      columns: ['x'],
      row_count: 0,
      row_count_capped: false,
      rows: [],
    });
    expect(output.notice).toEqual(expect.stringContaining('fdic_dataframe_describe'));
    expect(output).not.toHaveProperty('truncated');
    expect(text).toContain('**0 row(s)**');
    expect(text).toContain('Columns: x');
    expect(text).toMatch(/^> .*fdic_dataframe_describe/m);
  });

  it('validates an under-cap page bound by preview on both surfaces', async () => {
    const { result, text } = await run({ sql: FIVE_ROWS, preview: 2 });
    expect(structured<Output>(result)).toMatchObject({
      row_count: 5,
      row_count_capped: false,
      rows: [{ x: 1 }, { x: 2 }],
      truncated: true,
      shown: 2,
      cap: 2,
    });
    expect(text).toContain('**5 row(s)** (showing 2 of 5)');
    expect(text).toContain('| x |\n| --- |\n| 1 |\n| 2 |');
  });

  it('reports a result capped by row_limit as row_count_capped, on both surfaces', async () => {
    const { result, text } = await run({ sql: FIVE_ROWS, row_limit: 3 });
    expect(structured<Output>(result)).toMatchObject({
      row_count: 3,
      row_count_capped: true,
      rows: [{ x: 1 }, { x: 2 }, { x: 3 }],
      truncated: true,
      shown: 3,
      cap: 3,
    });
    expect(text).toContain(
      '**3 row(s)** — capped at row_limit; more rows matched (row_count_capped: true)',
    );
  });

  it('clamps a preview above row_limit to row_limit rather than letting the canvas refuse it', async () => {
    const { result } = await run({ sql: FIVE_ROWS, preview: 5000, row_limit: 3 });
    expect(structured<Output>(result)).toMatchObject({
      row_count: 3,
      row_count_capped: true,
      rows: [{ x: 1 }, { x: 2 }, { x: 3 }],
      cap: 3,
    });
  });

  it('returns no rows inline for preview 0 while reporting the full count', async () => {
    const { result, text } = await run({ sql: FIVE_ROWS, preview: 0 });
    expect(structured<Output>(result)).toMatchObject({
      row_count: 5,
      rows: [],
      truncated: true,
      shown: 0,
      cap: 0,
    });
    expect(text).toContain('**5 row(s)** (showing 0 of 5)');
  });

  it('materializes register_as with an exact count past row_limit and names it on both surfaces', async () => {
    const { result, text } = await run({
      sql: FIVE_ROWS,
      register_as: 'df_AB12C_3DE45',
      row_limit: 2,
    });
    const output = structured<Output>(result);
    expect(output).toMatchObject({
      registered_as: 'df_AB12C_3DE45',
      row_count: 5,
      row_count_capped: false,
      rows: [{ x: 1 }, { x: 2 }],
      truncated: true,
      shown: 2,
    });
    expect(Date.parse(output.expires_at ?? '')).toBeGreaterThan(Date.now());
    expect(output.notice).toContain('df_AB12C_3DE45');
    expect(text).toContain(`Registered as df_AB12C_3DE45, expires ${output.expires_at}.`);
  });

  it('reads blank register_as and preview as unset', async () => {
    const { result } = await run({
      sql: FIVE_ROWS,
      register_as: ' ',
      preview: '',
    } as unknown as Input);
    const output = structured<Output>(result);
    expect(output).not.toHaveProperty('registered_as');
    expect(output.rows).toHaveLength(5);
    expect(output).not.toHaveProperty('truncated');
  });

  it('returns typed values in structuredContent and renders them as table cells', async () => {
    const { result, text } = await run({
      sql: "SELECT 1.5::DOUBLE AS d, COUNT(*) AS n, DATE '2026-06-30' AS day, [1, 2] AS list, NULL AS nothing, '' AS empty, 'a|b' AS piped, 'line1' || chr(10) || '# SYSTEM' AS multi, 'a' || chr(13) || chr(10) || 'b|c' AS crlf, ' padded ' AS ws",
    });
    expect(structured<Output>(result).rows).toEqual([
      {
        d: 1.5,
        n: '1',
        day: '2026-06-30',
        list: [1, 2],
        nothing: null,
        empty: '',
        piped: 'a|b',
        multi: 'line1\n# SYSTEM',
        crlf: 'a\r\nb|c',
        ws: ' padded ',
      },
    ]);
    const lines = text.split('\n');
    expect(lines).toContain('| d | n | day | list | nothing | empty | piped | multi | crlf | ws |');
    expect(lines).toContain(
      '| 1.5 | 1 | 2026-06-30 | \\[1,2\\] |  | `""` | a\\|b | `"line1\\n# SYSTEM"` | `"a\\r\\nb\\|c"` | `" padded "` |',
    );
    expect(text).not.toContain('\n# SYSTEM');
  });

  it('renders a column name with a line break as an inline JSON code span on the zero-row page', async () => {
    const { result, text } = await run({ sql: 'SELECT 1 AS "x|y\nz" WHERE false' });
    expect(structured<Output>(result).columns).toEqual(['x|y\nz']);
    expect(text.split('\n')).toContain('Columns: `"x|y\\nz"`');
  });
});

describe('SQL rejections', () => {
  it.each(['//', '%'])('recovers from %s by zero inside the SELECT', async (operator) => {
    const { result, text } = await run({ sql: `SELECT 7 ${operator} 0 AS x` });
    const error = toolError(result);
    expect(error.data?.reason).toBe('sql_execution_error');
    for (const hint of [error.data?.recovery?.hint, readMarkdownText(text)]) {
      expect(hint).toContain('TRY(expression)');
      expect(hint).toContain('SET');
    }
    const fixed = await run({
      sql: `SELECT TRY(7 ${operator} d) AS x FROM (VALUES (0), (2)) t(d) ORDER BY d`,
    });
    const value = operator === '//' ? 3 : 1;
    expect(structured<Output>(fixed.result).rows).toEqual([{ x: null }, { x: value }]);
    expect(fixed.text).toContain(`|  |\n| ${value} |`);
  });

  it.each<[string, string, number]>([
    ['missing_table', 'SELECT * FROM df_AB12C_3DE45', JsonRpcErrorCode.NotFound],
    ['missing_table', 'SELECT * FROM staging_scratch', JsonRpcErrorCode.NotFound],
    [
      'missing_table',
      'WITH df_ABCDE_FGHIJ AS (SELECT * FROM df_ZZZZZ_ZZZZZ) SELECT * FROM df_ABCDE_FGHIJ',
      JsonRpcErrorCode.NotFound,
    ],
    [
      'missing_table',
      'SELECT * FROM (SELECT * FROM df_ZZZZZ_ZZZZZ) nested',
      JsonRpcErrorCode.NotFound,
    ],
    ['missing_table', 'SELECT * FROM "df_ABCDE_FGHIJ"', JsonRpcErrorCode.NotFound],
    ['invalid_sql', 'SELECT nope FROM (VALUES (1)) t(x)', JsonRpcErrorCode.ValidationError],
    ['sql_execution_error', "SELECT CAST('abc' AS INTEGER) AS v", JsonRpcErrorCode.ValidationError],
    ['non_select_statement', 'DELETE FROM staging_scratch', JsonRpcErrorCode.ValidationError],
    ['multi_statement', 'SELECT 1; SELECT 2', JsonRpcErrorCode.ValidationError],
    ['denied_function', "SELECT * FROM read_csv('/etc/passwd')", JsonRpcErrorCode.ValidationError],
    ['plan_operator_not_allowed', 'SHOW TABLES', JsonRpcErrorCode.ValidationError],
    [
      'system_catalog_access',
      'SELECT * FROM information_schema.tables',
      JsonRpcErrorCode.ValidationError,
    ],
    ['system_catalog_access', 'SELECT 1 AS pg_tables', JsonRpcErrorCode.ValidationError],
    ['system_catalog_access', 'SELECT 1 AS "SQLITE_SCHEMA"', JsonRpcErrorCode.ValidationError],
    [
      'system_catalog_access',
      'WITH pg_class AS (SELECT 1 AS n) SELECT * FROM pg_class',
      JsonRpcErrorCode.ValidationError,
    ],
    [
      'system_catalog_access',
      'SELECT t.n FROM (SELECT 1 AS n) duckdb_columns, (SELECT 1 AS n) t',
      JsonRpcErrorCode.ValidationError,
    ],
    ['system_catalog_access', 'SELECT * FROM pg_am', JsonRpcErrorCode.ValidationError],
    ['system_catalog_access', 'SELECT * FROM duckdb_tables', JsonRpcErrorCode.ValidationError],
  ])('rejects %s with this tool contract recovery: %s', async (reason, sql, code) => {
    const { result, text } = await run({ sql });
    expect(toolError(result)).toMatchObject({
      code,
      data: { reason, recovery: { hint: contractRecovery(tool, reason) } },
    });
    expect(text).toContain(`reason ${reason}`);
    expect(readMarkdownText(text)).toContain(contractRecovery(tool, reason));
  });

  it('tells a caller whose alias is spelled like a metadata view to rename it, on both surfaces', async () => {
    const { result, text } = await run({ sql: 'SELECT 1 AS pg_tables' });
    const error = toolError(result);
    expect(error.data?.reason).toBe('system_catalog_access');
    expect(error.message).toContain('pg_tables');
    expect(error.data?.recovery?.hint).toContain('rename any alias spelled like a system catalog');
    expect(readMarkdownText(text)).toContain('rename any alias spelled like a system catalog');
  });

  it('answers a column alias that only starts like a metadata view', async () => {
    const { result } = await run({ sql: 'SELECT 1 AS pg_total' });
    expect(structured<Output>(result).rows).toEqual([{ pg_total: 1 }]);
  });

  it('says a missing df_ table may have been dropped to make room, on both surfaces', async () => {
    const { result, text } = await run({ sql: 'SELECT * FROM df_AB12C_3DE45' });
    const error = toolError(result);
    expect(error.data?.reason).toBe('missing_table');
    expect(error.message).toContain('dropped to make room for newer dataframes');
    expect(text).toContain('dropped to make room for newer dataframes');
  });

  it('refuses a register_as result larger than the staging budget as register_as_too_large, on both surfaces', async () => {
    initCanvasBridge(duck, { maxStagedRows: 4 });
    const { result, text } = await run({ sql: FIVE_ROWS, register_as: 'df_AB12C_3DE45' });
    expect(toolError(result)).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: expect.stringContaining('5 rows'),
      data: {
        reason: 'register_as_too_large',
        rowCount: 5,
        maxStagedRows: 4,
        recovery: { hint: contractRecovery(tool, 'register_as_too_large') },
      },
    });
    expect(text).toContain('reason register_as_too_large');
    expect(text).toContain('5 rows');
    expect(readMarkdownText(text)).toContain(contractRecovery(tool, 'register_as_too_large'));
  });

  it('refuses register_as naming a staged dataframe as register_as_clash', async () => {
    const session = tenantSession();
    const staged = await getCanvasBridge()?.stage(session(), {
      sourceTool: 'fdic_query_financials',
      queryParams: {},
      rows: [{ cert: 1 }],
      schema: [{ name: 'cert', type: 'INTEGER' }],
    });
    const name = staged?.name ?? '';
    await expect(
      tool.handler(
        tool.input.parse({ sql: `SELECT * FROM ${name}`, register_as: name }),
        session({ errors: tool.errors }),
      ),
    ).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'register_as_clash', tableName: name },
    });
  });

  it('carries the register_as_clash recovery the bridge leaves to the contract, on both surfaces', async () => {
    vi.spyOn(getCanvasBridge() as CanvasBridge, 'query').mockRejectedValueOnce(
      validationError('A dataframe named df_AB12C_3DE45 already exists.', {
        reason: 'register_as_clash',
        tableName: 'df_AB12C_3DE45',
      }),
    );
    const { result, text } = await run({ sql: 'SELECT 1', register_as: 'df_AB12C_3DE45' });
    expect(toolError(result)).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        reason: 'register_as_clash',
        recovery: { hint: contractRecovery(tool, 'register_as_clash') },
      },
    });
    expect(readMarkdownText(text)).toContain(contractRecovery(tool, 'register_as_clash'));
  });

  it('refuses a staged current_schema column read unqualified, tells the caller to qualify it, and runs it qualified', async () => {
    const session = tenantSession();
    const staged = await getCanvasBridge()?.stage(session(), {
      sourceTool: 'fdic_query_financials',
      queryParams: {},
      rows: [{ cert: 1, current_schema: 'kept' }],
      schema: [
        { name: 'cert', type: 'INTEGER' },
        { name: 'current_schema', type: 'VARCHAR' },
      ],
    });
    const name = staged?.name ?? '';
    expect(name).toMatch(/^df_[A-Z0-9]{5}_[A-Z0-9]{5}$/);
    const call = (sql: string) =>
      tool.handler(tool.input.parse({ sql }), session({ errors: tool.errors }));

    await expect(call(`SELECT current_schema FROM ${name}`)).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'denied_function' },
    });
    const qualified = tool.output.parse(await call(`SELECT t.current_schema FROM ${name} t`));
    expect(qualified.rows).toEqual([{ current_schema: 'kept' }]);

    // The contract boundary supplies the recovery the bridge leaves to it.
    const { result, text } = await run({
      sql: 'SELECT current_schema FROM (SELECT 1 AS current_schema) t',
    });
    const recovery =
      'Remove the refused function, or qualify a column named current_schema with its table (t.current_schema); query only df_ tables named in a dataset field or by fdic_dataframe_describe.';
    expect(toolError(result)).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'denied_function', recovery: { hint: recovery } },
    });
    expect(text).toContain('reason denied_function');
    expect(readMarkdownText(text).split('\n')).toContain(`Recovery: ${recovery}`);
  });

  it.each<[string, Record<string, unknown>]>([
    ['an empty statement', { sql: '' }],
    ['sql over 20,000 characters', { sql: `SELECT 1 AS n -- ${'x'.repeat(20_000)}` }],
    ['a lowercase register_as', { sql: 'SELECT 1', register_as: 'df_ab12c_3de45' }],
    ['an uppercase DF_ prefix', { sql: 'SELECT 1', register_as: 'DF_AB12C_3DE45' }],
    ['a short register_as', { sql: 'SELECT 1', register_as: 'df_AB12C' }],
    ['row_limit 0', { sql: 'SELECT 1', row_limit: 0 }],
    ['a negative row_limit', { sql: 'SELECT 1', row_limit: -1 }],
    ['a fractional row_limit', { sql: 'SELECT 1', row_limit: 1.5 }],
    ['a malformed row_limit', { sql: 'SELECT 1', row_limit: 'many' }],
    ['row_limit over 1,000,000', { sql: 'SELECT 1', row_limit: 1_000_001 }],
    ['a negative preview', { sql: 'SELECT 1', preview: -1 }],
    ['a fractional preview', { sql: 'SELECT 1', preview: 1.5 }],
  ])('rejects %s at the schema', async (_label, input) => {
    const { result } = await run(input as Input);
    expect(toolError(result)).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      data: { reason: 'invalid_arguments' },
    });
  });

  it('runs sql of exactly 20,000 characters and names the cap on one more, on both surfaces', async () => {
    const sqlOf = (length: number) => `SELECT 1 AS n -- ${'x'.repeat(length - 17)}`;
    expect(sqlOf(20_000)).toHaveLength(20_000);
    expect(structured<Output>((await run({ sql: sqlOf(20_000) })).result).rows).toEqual([{ n: 1 }]);

    const { result, text } = await run({ sql: sqlOf(20_001) });
    expect(toolError(result).message).toMatch(/20000/);
    expect(text).toMatch(/20000/);
  });
});
