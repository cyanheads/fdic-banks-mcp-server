/**
 * @fileoverview BankFind funding and credit metrics through the three financial tools.
 * @module tests/tools/funding-and-loan-metrics.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { comparePeersTool } from '@/mcp-server/tools/definitions/compare-peers.tool.js';
import { getInstitutionFinancialsTool } from '@/mcp-server/tools/definitions/get-institution-financials.tool.js';
import { queryFinancialsTool } from '@/mcp-server/tools/definitions/query-financials.tool.js';
import { disposeFdicService } from '@/services/fdic/fdic-service.js';
import { aggEnvelope, envelope, FakeFdic, installFakeService } from '../helpers/fake-fdic.js';
import { structured, type ToolResult, textOf } from '../helpers/tool-results.js';

const metrics = [
  'cost_of_funds',
  'noninterest_bearing_deposits',
  'interest_bearing_deposits',
  'time_deposits',
  'large_time_deposits',
  'core_deposits',
  'loans_past_due_30_89',
  'gross_loans',
] as const;
const fields = 'INTEXPYQ,DEPNIDOM,DEPIDOM,NTRTIME,NTRTMLGJ,COREDEP,P3LNLS,LNLSGR';

// BankFind CERT 628, first quarter at the new large time deposit threshold.
const row = {
  CERT: 628,
  REPDTE: '20100331',
  INTEXPYQ: 0.52,
  DEPNIDOM: 213262000,
  DEPIDOM: 423180000,
  NTRTIME: 100733000,
  NTRTMLGJ: 49568000,
  COREDEP: 582980000,
  P3LNLS: 10556000,
  LNLSGR: 567058000,
};

let fake: FakeFdic;
beforeEach(() => {
  fake = new FakeFdic();
  installFakeService(fake);
});
afterEach(() => {
  disposeFdicService();
});

function checkProjection(result: ToolResult) {
  const { rows, metric_definitions } =
    structured<
      z.infer<typeof getInstitutionFinancialsTool.output | typeof queryFinancialsTool.output>
    >(result);
  const text = textOf(result);
  if (!rows) throw new Error('Expected individual financial rows');
  expect(rows[0]?.values).toEqual({
    cost_of_funds: 0.52,
    noninterest_bearing_deposits: 213262000,
    interest_bearing_deposits: 423180000,
    time_deposits: 100733000,
    large_time_deposits: 49568000,
    core_deposits: 582980000,
    loans_past_due_30_89: 10556000,
    gross_loans: 567058000,
  });
  expect(text).toContain(
    '| 2010-03-31 | 0.52% | 213,262,000 | 423,180,000 | 100,733,000 | 49,568,000 | 582,980,000 | 10,556,000 | 567,058,000 |',
  );
  expect(metric_definitions.map((d) => d.metric)).toEqual(metrics);
  expect(metric_definitions.map((d) => d.field).join(',')).toBe(fields);
  for (const { metric, field, unit, basis, note } of metric_definitions) {
    expect(unit).toBe(metric === 'cost_of_funds' ? 'percent' : 'usd_thousands');
    expect(basis).toBe(metric === 'cost_of_funds' ? 'quarter_annualized' : 'point_in_time');
    expect(note).toBeTruthy();
    expect(text).toContain(`${metric}: field ${field} · unit ${unit} · basis ${basis} — ${note}`);
  }
  return rows;
}

it('keeps historical balances across both the deposit threshold and delinquency coverage breaks', async () => {
  fake.on(
    'institutions',
    () => true,
    envelope('institutions', [{ CERT: 628, NAME: 'Bank', ACTIVE: 1 }]),
  );
  fake.on(
    'financials',
    () => true,
    envelope('financials', [
      row,
      { REPDTE: '20091231', NTRTMLGJ: 77400000 },
      { REPDTE: '20010331', P3LNLS: 1035000 },
      { REPDTE: '20001231', P3LNLS: null },
    ]),
  );
  const result = await runToolContract(getInstitutionFinancialsTool, {
    cert: 628,
    metrics: [...metrics],
  });
  const rows = checkProjection(result);
  expect(fake.to('financials')[0]?.params.fields).toBe(`REPDTE,${fields}`);
  expect(rows[1]?.values.large_time_deposits).toBe(77400000);
  expect(rows[2]?.values.loans_past_due_30_89).toBe(1035000);
  expect(rows[3]?.values.loans_past_due_30_89).toBeNull();
  expect(textOf(result)).toContain('| 2009-12-31 | — | — | — | — | 77,400,000 |');
  expect(textOf(result)).toContain('| 2001-03-31 | — | — | — | — | — | — | 1,035,000 |');
  expect(textOf(result)).toContain('| 2000-12-31 | — | — | — | — | — | — | — | — |');
});

it('filters and sorts a panel on new metrics without excluding reported zeroes', async () => {
  fake.on(
    'financials',
    (p) => p.fields === 'REPDTE',
    envelope('financials', [{ REPDTE: '20100331' }]),
  );
  fake.on(
    'financials',
    (p) => p.agg_by === 'REPDTE',
    aggEnvelope('financials', 'REPDTE', [{ key: '20100331', count: 2 }]),
  );
  fake.on(
    'financials',
    (p) => p.sort_by === 'CERT',
    envelope('financials', [
      { CERT: 1, REPDTE: '20100331', NAME: 'Peer', STALP: 'WA', INTEXPYQ: 0, P3LNLS: 0 },
      { ...row, NAME: 'Bank', STALP: 'OH' },
    ]),
  );
  const result = await runToolContract(queryFinancialsTool, {
    metrics: [...metrics],
    metric_filters: [{ metric: 'loans_past_due_30_89', min: 0 }],
    sort_by: 'cost_of_funds',
  });
  const rows = checkProjection(result);
  expect(rows[1]?.values).toMatchObject({
    cost_of_funds: 0,
    loans_past_due_30_89: 0,
    gross_loans: null,
  });
  expect(textOf(result)).toContain(
    '| 1 | Peer | WA | 2010-03-31 | 0% | — | — | — | — | — | 0 | — |',
  );
  const page = fake.to('financials').find(({ params }) => params.sort_by === 'CERT');
  expect(page?.params.fields).toBe(`CERT,NAME,STALP,REPDTE,${fields}`);
  expect(page?.params.filters).toContain('P3LNLS:[0 TO *]');
  expect(page?.params.filters).not.toContain('!(P3LNLS:0)');
});

it('includes zeroes and excludes missing values from peer statistics', async () => {
  fake.on(
    'financials',
    (p) => p.limit === '1',
    envelope('financials', [{ ...row, NAME: 'Bank', STALP: 'OH' }]),
  );
  fake.on(
    'financials',
    (p) => p.limit === '10000',
    envelope('financials', [
      { CERT: 1, P3LNLS: 0 },
      { CERT: 2, P3LNLS: null },
    ]),
  );
  const result = await runToolContract(comparePeersTool, {
    cert: 628,
    report_date: '2010Q1',
    metrics: [...metrics],
    peer_certs: [1, 2],
  });
  const { comparisons } = structured<z.infer<typeof comparePeersTool.output>>(result);
  expect(comparisons.map((c) => c.metric)).toEqual(metrics);
  expect(comparisons.map((c) => c.field).join(',')).toBe(fields);
  for (const { metric, field, unit, basis } of comparisons) {
    expect(unit).toBe(metric === 'cost_of_funds' ? 'percent' : 'usd_thousands');
    expect(basis).toBe(metric === 'cost_of_funds' ? 'quarter_annualized' : 'point_in_time');
    expect(textOf(result)).toContain(`| ${metric} | ${field} | ${unit} | ${basis} |`);
  }
  expect(comparisons.find((c) => c.metric === 'loans_past_due_30_89')).toMatchObject({
    value: 10556000,
    peer_count_with_value: 1,
    peer_median: 0,
  });
  expect(textOf(result)).toContain('| P3LNLS | usd_thousands | point_in_time | 10,556,000 | 0 |');
});
