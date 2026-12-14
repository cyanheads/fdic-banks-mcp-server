/**
 * @fileoverview Grouped fdic_query_financials contracts over the BankFind transport.
 * @module tests/tools/grouped-financials.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { queryFinancialsTool as tool } from '@/mcp-server/tools/definitions/query-financials.tool.js';
import { initCanvasBridge } from '@/services/canvas-bridge/canvas-bridge.js';
import { disposeFdicService } from '@/services/fdic/fdic-service.js';
import { METRIC_CATALOG, METRIC_NAMES } from '@/services/fdic/metric-catalog.js';
import { canvasDouble } from '../helpers/canvas.js';
import {
  aggEnvelope,
  envelope,
  FakeFdic,
  INDEX,
  installFakeService,
} from '../helpers/fake-fdic.js';
import { readMarkdownText, structured, textOf, toolError } from '../helpers/tool-results.js';

let fake: FakeFdic;
beforeEach(() => {
  fake = new FakeFdic().on(
    'financials',
    (p) => p.fields === 'REPDTE',
    envelope('financials', [{ REPDTE: '20260930' }]),
  );
  installFakeService(fake);
});
afterEach(() => {
  disposeFdicService();
  initCanvasBridge(undefined);
});

describe('full-cohort financial totals', () => {
  it('sums pre-2002 capital in cents and keeps the modern quarter on the aggregate path', async () => {
    const quarters = [
      { key: '20011231', count: 3 },
      { key: '20020331', count: 1 },
    ];
    fake
      .on(
        'financials',
        (p) => !!p.agg_sum_fields,
        aggEnvelope('financials', 'REPDTE', [
          { key: '20011231', count: 3, sums: { RBCT1J: 100, RBC: -182, RWAJ: 0, DEP: 500 } },
          { key: '20020331', count: 1, sums: { RBCT1J: 45, RBC: 17, RWAJ: 80, DEP: 600 } },
        ]),
      )
      .on(
        'financials',
        (p) => !!p.agg_by && !!p.filters?.includes('RBC:['),
        aggEnvelope('financials', 'REPDTE', [
          { key: '20011231', count: 1 },
          { key: '20020331', count: 1 },
        ]),
      )
      .on(
        'financials',
        (p) => !!p.agg_by && !!p.filters?.includes('RWAJ:['),
        aggEnvelope('financials', 'REPDTE', [{ key: '20020331', count: 1 }]),
      )
      .on('financials', (p) => !!p.agg_by, aggEnvelope('financials', 'REPDTE', quarters))
      .on(
        'financials',
        (p) => !!p.fields,
        envelope('financials', [
          { CERT: 1, REPDTE: '20011231', RBCT1J: 100.1, RBC: -182.1255, RWAJ: 0 },
          { CERT: 2, REPDTE: '20011231', RBCT1J: 0.2, RBC: 0 },
          { CERT: 3, REPDTE: '20011231', RBCT1J: 0 },
        ]),
      );
    const result = await runToolContract(tool, {
      group_by: 'quarter',
      from_date: '2001Q4',
      to_date: '2002Q1',
      state: 'DE',
      metrics: [
        'tier1_capital',
        'total_risk_based_capital',
        'risk_weighted_assets',
        'total_deposits',
      ],
      metric_filters: [{ metric: 'roa', min: -100 }],
    });
    expect(structured(result)).toMatchObject({
      total_matching: 4,
      buckets: [
        {
          report_date: '2002-03-31',
          values: { tier1_capital: { sum: 45 }, risk_weighted_assets: { sum: 80 } },
        },
        {
          report_date: '2001-12-31',
          values: {
            tier1_capital: { sum: 100.3, reporting_banks: 3 },
            total_risk_based_capital: { sum: -182.1255, reporting_banks: 1 },
            risk_weighted_assets: { sum: null, reporting_banks: 0 },
            total_deposits: { sum: 500, reporting_banks: 3 },
          },
        },
      ],
    });
    expect(readMarkdownText(textOf(result))).toContain(
      '| 2001-12-31 | 3 | 100.3 | 3 | -182.1255 | 1 | — | 0 | 500 | 3 |',
    );
    const pages = fake.requests.slice(1).filter(({ params }) => !!params.fields);
    expect(pages).toHaveLength(1);
    expect(pages[0]?.params.filters).toBe('STALP:"DE" AND ROAQ:[-100 TO *] AND REPDTE:"20011231"');
    expect(pages[0]?.params.fields).not.toContain('DEP');
  });

  it('reads both CERT pages in an early state grouping and keeps the unassigned state', async () => {
    const states = [
      { key: 'DE', count: 10_000, sums: { RWAJ: 10_000 } },
      { key: '', count: 1, sums: { RWAJ: 8 } },
    ];
    fake
      .on('financials', (p) => !!p.agg_by, aggEnvelope('financials', 'STALP', states))
      .on(
        'financials',
        (p) => !!p.fields,
        ({ params }) =>
          envelope(
            'financials',
            params.offset === '0'
              ? Array.from({ length: 10_000 }, (_, i) => ({
                  CERT: i + 1,
                  REPDTE: '19981231',
                  STALP: 'DE',
                  RWAJ: 1.1,
                }))
              : [{ CERT: 10_001, REPDTE: '19981231', STALP: '', RWAJ: 8.7 }],
            { total: 10_001 },
          ),
      );
    const result = await runToolContract(tool, {
      group_by: 'state',
      to_date: '1998Q4',
      metrics: ['risk_weighted_assets'],
    });
    expect(structured(result)).toMatchObject({
      buckets: [
        { state: '', values: { risk_weighted_assets: { sum: 8.7, reporting_banks: 1 } } },
        { state: 'DE', values: { risk_weighted_assets: { sum: 11_000, reporting_banks: 10_000 } } },
      ],
    });
    expect(textOf(result)).toContain('| `""` | 1 | 8.7 | 1 |');
    expect(fake.requests.at(-1)?.params).toMatchObject({
      sort_by: 'CERT',
      sort_order: 'ASC',
      offset: '10000',
      limit: '1',
    });
  });

  it('skips historical runs with no capital reporters', async () => {
    fake
      .on(
        'financials',
        (p) => !!p.agg_sum_fields,
        aggEnvelope('financials', 'REPDTE', [
          { key: '19861231', count: 17930, sums: { RWAJ: 0 } },
          { key: '19901231', count: 1, sums: { RWAJ: 1 } },
        ]),
      )
      .on(
        'financials',
        (p) => !!p.agg_by,
        aggEnvelope('financials', 'REPDTE', [{ key: '19901231', count: 1 }]),
      )
      .on(
        'financials',
        (p) => !!p.fields,
        envelope('financials', [{ CERT: 1, REPDTE: '19901231', RWAJ: 1.5 }]),
      );
    const result = await runToolContract(tool, {
      from_date: '1986Q4',
      to_date: '1990Q4',
      group_by: 'quarter',
      metrics: ['risk_weighted_assets'],
    });
    expect(structured(result)).toMatchObject({
      buckets: [
        { values: { risk_weighted_assets: { sum: 1.5, reporting_banks: 1 } } },
        { values: { risk_weighted_assets: { sum: null, reporting_banks: 0 } } },
      ],
    });
    expect(fake.requests).toHaveLength(4);
  });

  it.each([
    'short page',
    'index',
    'quarter',
    'reporters',
    'duplicate',
    'state',
    'total',
    'wrong state',
    'malformed date',
    'unsafe amount',
  ])('rejects incomplete historical capital reads (%s)', async (kind) => {
    const group = [{ key: 'DE', count: 2, sums: { RBCT1J: 20 } }];
    fake
      .on('financials', (p) => !!p.agg_by, aggEnvelope('financials', 'STALP', group))
      .on(
        'financials',
        (p) => !!p.fields,
        () => {
          const first = { CERT: 1, REPDTE: '20001231', STALP: 'DE', RBCT1J: 10.2 };
          const second = {
            CERT: kind === 'duplicate' ? 1 : 2,
            REPDTE:
              kind === 'quarter'
                ? '19991231'
                : kind === 'malformed date'
                  ? '200012311'
                  : '20001231',
            ...(kind === 'state' ? {} : { STALP: kind === 'wrong state' ? 'WA' : 'DE' }),
            ...(kind === 'reporters'
              ? {}
              : { RBCT1J: kind === 'unsafe amount' ? Number.MAX_SAFE_INTEGER : 10.4 }),
          };
          const body = envelope('financials', kind === 'short page' ? [first] : [first, second], {
            total: kind === 'total' ? 3 : 2,
          });
          return kind === 'index'
            ? { ...body, meta: { ...body.meta, index: INDEX.institutions } }
            : body;
        },
      );
    const result = await runToolContract(tool, {
      group_by: 'state',
      to_date: '2000Q4',
      metrics: ['tier1_capital'],
    });
    expect(toolError(result).code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(result.structuredContent).not.toHaveProperty('buckets');
  });

  it('cancels other historical runs on a failed page and starts no queued run', async () => {
    const quarters = ['19991231', '20000331', '20000630', '20000930'].map((key) => ({
      key,
      count: 9000,
      sums: { RBC: 27000 },
    }));
    const reads: AbortSignal[] = [];
    fake
      .on('financials', (p) => !!p.agg_by, aggEnvelope('financials', 'REPDTE', quarters))
      .on(
        'financials',
        (p) => !!p.fields,
        ({ signal }) => {
          reads.push(signal);
          if (reads.length === 3) return envelope('financials', []);
          return new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
          );
        },
      );
    const result = await runToolContract(tool, {
      group_by: 'quarter',
      from_date: '1999Q4',
      to_date: '2000Q3',
      metrics: ['total_risk_based_capital'],
    });
    expect(toolError(result).code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(reads).toHaveLength(3);
    expect(reads.every((signal) => signal.aborted)).toBe(true);
  });

  it('joins counts by quarter, keeps losses and reported zeros, and distinguishes a missing field', async () => {
    const stage = canvasDouble();
    initCanvasBridge(stage.canvas);
    fake
      .on(
        'financials',
        (p) => p.agg_sum_fields === 'DEP,RBC',
        aggEnvelope('financials', 'REPDTE', [
          { key: '20170630', count: 50_001, sums: { DEP: 0, RBC: 0 } },
          { key: '20170930', count: 2, sums: { DEP: 3500, RBC: -182 } },
        ]),
      )
      .on(
        'financials',
        (p) => !!p.filters?.includes('RBC:[* TO *] AND !(RBC:0)'),
        aggEnvelope('financials', 'REPDTE', [{ key: '20170930', count: 1 }]),
      )
      .on(
        'financials',
        (p) => !!p.filters?.endsWith('DEP:[* TO *]'),
        aggEnvelope('financials', 'REPDTE', [
          { key: '20170930', count: 2 },
          { key: '20170630', count: 50_001 },
        ]),
      );
    const result = await runToolContract(tool, {
      group_by: 'quarter',
      metrics: ['total_deposits', 'total_risk_based_capital'],
      from_date: '2017Q2',
      to_date: '2017Q3',
      state: 'Washington',
      min_assets: 10,
      max_assets: 1000,
      metric_filters: [{ metric: 'roa', max: 2 }],
      limit: 1,
      offset: 9,
      sort_by: 'roe',
      sort_order: 'asc',
    });
    const output = structured(result);
    expect(output).toMatchObject({
      report_dates: { from: '2017-06-30', to: '2017-09-30' },
      report_dates_defaulted: false,
      group_by: 'quarter',
      total_matching: 50_003,
      data_as_of: INDEX.financials.createTimestamp,
      processed_metrics: ['total_deposits', 'total_risk_based_capital'],
      deferred_metrics: [],
      buckets: [
        {
          report_date: '2017-09-30',
          banks: 2,
          values: {
            total_deposits: { sum: 3500, reporting_banks: 2 },
            total_risk_based_capital: { sum: -182, reporting_banks: 1 },
          },
        },
        {
          report_date: '2017-06-30',
          banks: 50_001,
          values: {
            total_deposits: { sum: 0, reporting_banks: 50_001 },
            total_risk_based_capital: { sum: null, reporting_banks: 0 },
          },
        },
      ],
    });
    for (const field of [
      'rows',
      'rows_fetched',
      'panel_truncated',
      'panel_row_cap',
      'dataset',
      'next_offset',
      'cap',
      'truncated',
      'shown',
    ]) {
      expect(output).not.toHaveProperty(field);
    }
    expect(stage.registrations).toHaveLength(0);
    const text = readMarkdownText(textOf(result));
    expect(text).toContain('| 2017-09-30 | 2 | 3,500 | 2 | -182 | 1 |');
    expect(text).toContain('| 2017-06-30 | 50,001 | 0 | 50,001 | — | 0 |');
    expect(text).toContain('total_risk_based_capital');
    expect(text).toContain('Zero means not reported');
    expect(text).toContain('50,003');
    expect(text).not.toContain('next page');
    expect(fake.requests).toHaveLength(4);
    for (const { params } of fake.requests.slice(1)) {
      expect(params).toMatchObject({ agg_by: 'REPDTE', agg_limit: '10000', limit: '0' });
      expect(params.filters).toContain(
        'REPDTE:[20170630 TO 20170930] AND STALP:"WA" AND ASSET:[10 TO 1000] AND ROAQ:[* TO 2]',
      );
    }
  });

  it('groups one applied quarter by state, including the blank key, without staging at offset zero', async () => {
    const stage = canvasDouble();
    initCanvasBridge(stage.canvas);
    fake
      .on(
        'financials',
        (p) => p.agg_sum_fields === 'DEP',
        aggEnvelope('financials', 'STALP', [
          { key: 'WA', count: 29, sums: { DEP: 77082971 } },
          { key: '', count: 1, sums: { DEP: 141354 } },
        ]),
      )
      .on(
        'financials',
        (p) => !!p.filters?.includes('DEP:[* TO *]'),
        aggEnvelope('financials', 'STALP', [
          { key: '', count: 1 },
          { key: 'WA', count: 29 },
        ]),
      );
    const result = await runToolContract(tool, {
      group_by: 'state',
      from_date: '2026Q3',
      to_date: '2027Q1',
      metrics: ['total_deposits'],
      limit: 1,
    });
    expect(structured(result)).toMatchObject({
      group_by: 'state',
      report_dates: { from: '2026-09-30', to: '2026-09-30' },
      total_matching: 30,
      buckets: [
        { state: '', banks: 1, values: { total_deposits: { sum: 141354, reporting_banks: 1 } } },
        { state: 'WA', banks: 29 },
      ],
      notice: expect.stringContaining('2027-03-31'),
    });
    expect(fake.requests.slice(1).map((r) => r.params.agg_by)).toEqual(['STALP', 'STALP']);
    expect(stage.registrations).toHaveLength(0);
    expect(textOf(result)).toContain('| `""` | 1 | 141,354 | 1 |');
    expect(textOf(result)).toContain('| WA | 29 | 77,082,971 | 29 |');
    expect(textOf(result)).toContain('2027-03-31');
  });

  it.each([{}, { metrics: [] }])(
    'uses only additive defaults on empty cohorts (%j)',
    async (options) => {
      fake.on(
        'financials',
        (p) => p.agg_sum_fields === 'ASSET,DEP,DEPUNINS,EQ,NETINCQ',
        aggEnvelope('financials', 'REPDTE', []),
      );
      const result = await runToolContract(tool, { ...options, group_by: 'quarter', state: 'WA' });
      expect(structured(result)).toMatchObject({
        total_matching: 0,
        buckets: [],
        report_dates_defaulted: true,
        processed_metrics: [
          'total_assets',
          'total_deposits',
          'uninsured_deposits',
          'equity_capital',
          'net_income',
        ],
        notice: expect.stringContaining('headquarters'),
      });
      expect(textOf(result)).toContain('headquarters');
      expect(textOf(result)).toContain('latest published quarter');
      expect(fake.requests).toHaveLength(2);
    },
  );

  it('defers unique projections and CERTs on both surfaces', async () => {
    const metrics = METRIC_NAMES.filter((m) => METRIC_CATALOG[m].unit !== 'percent');
    const certs = Array.from({ length: 102 }, (_, i) => i + 1);
    fake.on('financials', (p) => !!p.agg_sum_fields, aggEnvelope('financials', 'REPDTE', []));
    const result = await runToolContract(tool, {
      group_by: 'quarter',
      certs: [1, ...certs],
      metrics: ['total_assets', ...metrics],
    });
    expect(structured(result)).toMatchObject({
      processed_certs: certs.slice(0, 100),
      deferred_certs: [101, 102],
      processed_metrics: metrics.slice(0, 30),
      deferred_metrics: metrics.slice(30),
    });
    const text = readMarkdownText(textOf(result));
    expect(text).toContain('Deferred CERTs (not queried): 101, 102');
    expect(text).toContain(`Deferred metrics (not queried): ${metrics.slice(30).join(', ')}`);
    expect(text).not.toContain('Sort/filter metrics are always processed');
    expect(fake.requests[1]?.params.filters).not.toContain(' OR 101');
    expect(fake.requests[1]?.params.agg_sum_fields?.split(',')).toHaveLength(30);
  });

  it.each<[string, z.input<typeof tool.input>, string, number]>([
    [
      'non_additive_metric',
      { group_by: 'quarter', metrics: ['total_assets', 'roa'] },
      'percent',
      0,
    ],
    ['state_requires_quarter', { group_by: 'state', from_date: '2017Q1' }, 'to_date', 1],
  ])('explains %s with recovery', async (reason, input, hint, count) => {
    const result = await runToolContract(tool, input);
    expect(toolError(result)).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason, recovery: { hint: expect.stringContaining(hint) } },
    });
    expect(readMarkdownText(textOf(result))).toContain(reason);
    expect(fake.requests).toHaveLength(count);
  });

  it('cancels reporter reads as one group, including workers waiting for a slot', async () => {
    const counts: AbortSignal[] = [];
    const controller = new AbortController();
    fake
      .on(
        'financials',
        (p) => !!p.agg_sum_fields,
        aggEnvelope('financials', 'REPDTE', [
          { key: '20260930', count: 1, sums: { DEP: 10, ASSET: 12, EQ: 2, NETINCQ: 1 } },
        ]),
      )
      .on(
        'financials',
        (p) => p.agg_by === 'REPDTE',
        ({ signal }) => {
          counts.push(signal);
          if (counts.length === 3) controller.abort();
          signal.throwIfAborted();
          return new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
          );
        },
      );
    const result = await runToolContract(
      tool,
      {
        group_by: 'quarter',
        metrics: ['total_deposits', 'total_assets', 'equity_capital', 'net_income'],
      },
      { context: { signal: controller.signal } },
    );
    expect(result.isError).toBe(true);
    expect(counts).toHaveLength(3);
    expect(counts.every((signal) => signal.aborted)).toBe(true);
    expect(result.structuredContent).not.toHaveProperty('buckets');
  });

  it.each([
    'partial',
    'extra key',
    'overcount',
    'duplicate',
    'duplicate after zero',
    'missing sum',
    'absent state',
    'invalid count',
    'index changed',
    'failed read',
  ])('withholds inconsistent totals (%s)', async (kind) => {
    fake.on(
      'financials',
      (p) => !!p.agg_sum_fields,
      aggEnvelope('financials', 'STALP', [
        { key: 'WA', count: 2, sums: kind === 'missing sum' ? {} : { DEP: 10 } },
      ]),
    );
    fake.on(
      'financials',
      (p) => p.agg_by === 'STALP',
      () => {
        if (kind === 'failed read') throw serviceUnavailable('BankFind unavailable');
        const body = aggEnvelope(
          'financials',
          'STALP',
          [
            ...(kind === 'duplicate after zero' ? [{ key: 'WA', count: 0 }] : []),
            { key: kind === 'extra key' ? 'OR' : 'WA', count: kind === 'overcount' ? 3 : 1 },
            ...(kind === 'duplicate' ? [{ key: 'WA', count: 1 }] : []),
          ],
          kind === 'partial' ? { total: 2 } : {},
        );
        if (kind === 'absent state') return envelope('financials', [{ count: 1 }]);
        if (kind === 'invalid count') return envelope('financials', [{ STALP: 'WA', count: -1 }]);
        return kind === 'index changed'
          ? { ...body, meta: { ...body.meta, index: INDEX.institutions } }
          : body;
      },
    );
    const result = await runToolContract(tool, {
      group_by: 'state',
      to_date: '2026Q3',
      metrics: ['total_deposits'],
    });
    expect(toolError(result).code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(textOf(result)).not.toContain('| WA |');
  });
});
