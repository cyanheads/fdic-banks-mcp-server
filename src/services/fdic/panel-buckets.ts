/**
 * @fileoverview Validate BankFind financial aggregations before planning pages or joining reporter counts.
 * @module services/fdic/panel-buckets
 */

import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import type { MetricName } from './metric-catalog.js';
import { metricValues, num } from './normalize.js';
import { REPORT_DATE_PATTERN, repdteToIso } from './query-builder.js';
import type { FdicEnvelope } from './types.js';

interface Bucket {
  count: number;
  data: Record<string, unknown>;
}

function filingDate(raw: unknown) {
  return typeof raw === 'string' && raw.length === 8 && REPORT_DATE_PATTERN.test(raw)
    ? repdteToIso(raw)
    : undefined;
}

/**
 * An absent key means zero reporters only if all matched rows are accounted for.
 * FDIC uses a literal empty string for the unassigned state bucket.
 */
export function panelBuckets(envelope: FdicEnvelope, field: 'REPDTE' | 'STALP') {
  const buckets = new Map<string, Bucket>();
  let total = 0;
  for (const { data } of envelope.rows) {
    const key = field === 'REPDTE' ? filingDate(data.REPDTE) : data.STALP;
    const count = num(data.count);
    if (typeof key !== 'string' || count === null || !Number.isSafeInteger(count) || count < 0) {
      throw serviceUnavailable('FDIC returned an invalid financial bucket. Retry the query.');
    }
    if (buckets.has(key)) {
      throw serviceUnavailable('FDIC repeated a financial bucket. Retry the query.');
    }
    buckets.set(key, { count, data });
    total += count;
  }
  if (total !== envelope.total) {
    throw serviceUnavailable('FDIC returned incomplete financial buckets. Retry the query.');
  }
  // Empty buckets still participate in the duplicate-key check.
  for (const [key, bucket] of buckets) if (!bucket.count) buckets.delete(key);
  return buckets;
}

/** One unit of a Call Report balance is a thousand dollars. */
export const CENTS_PER_THOUSAND = 100_000;

/** Per-bucket sums in cents, kept separate from cached BankFind responses. */
export interface CapitalTotals {
  amounts: Map<MetricName, { cents: number; reporters: number }>;
  banks: number;
}

/**
 * Pre-2002 RBCT1J, RBC and RWAJ include fractions of a thousand that BankFind
 * discards in agg_sum_fields. Reconcile one run at a time to bound memory.
 */
export async function capitalTotals(
  pages: AsyncIterable<FdicEnvelope>,
  run: { newest: string; oldest: string; rows: number },
  field: 'REPDTE' | 'STALP',
  metrics: readonly MetricName[],
  dataAsOf: string,
) {
  const totals = new Map<string, CapitalTotals>();
  const seen = new Set<string>();
  for await (const page of pages) {
    if (page.total !== run.rows || page.dataAsOf !== dataAsOf) {
      throw serviceUnavailable('FDIC capital filings changed during the query. Retry the query.');
    }
    for (const { data } of page.rows) {
      const cert = num(data.CERT);
      const date = filingDate(data.REPDTE);
      const key = field === 'REPDTE' ? date : data.STALP;
      const id = `${date}:${cert}`;
      if (
        cert === null ||
        !date ||
        date < run.oldest ||
        date > run.newest ||
        typeof key !== 'string' ||
        seen.has(id)
      ) {
        throw serviceUnavailable(
          'FDIC returned an invalid or repeated capital filing. Retry the query.',
        );
      }
      seen.add(id);
      let bucket = totals.get(key);
      if (!bucket) {
        bucket = { banks: 0, amounts: new Map() };
        totals.set(key, bucket);
      }
      bucket.banks++;
      const values = metricValues(data, metrics);
      for (const metric of metrics) {
        const value = values[metric];
        if (value == null) continue;
        const amount = bucket.amounts.get(metric) ?? { cents: 0, reporters: 0 };
        // A source decimal can arrive as 53097.700000000004 thousands.
        amount.cents += Math.round(value * CENTS_PER_THOUSAND);
        if (!Number.isSafeInteger(amount.cents)) {
          throw serviceUnavailable('FDIC capital totals exceed exact monetary precision.');
        }
        amount.reporters++;
        bucket.amounts.set(metric, amount);
      }
    }
  }
  if (seen.size !== run.rows) {
    throw serviceUnavailable('FDIC returned incomplete capital filings. Retry the query.');
  }
  return totals;
}
