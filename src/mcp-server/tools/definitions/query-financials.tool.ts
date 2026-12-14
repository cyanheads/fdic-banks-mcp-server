/**
 * @fileoverview fdic_query_financials — a multi-institution, multi-quarter Call
 * Report panel filtered by CERTs, state, asset range, and metric thresholds. An
 * aggregation preflight sizes the panel, quarters are fetched newest first up to
 * the panel row cap, and the sorted panel is returned a page at a time by offset;
 * the first page stages a panel larger than itself as a dataframe for SQL.
 * Grouped requests aggregate the full cohort at FDIC and reconcile historical capital from filings.
 * @module mcp-server/tools/definitions/query-financials
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import type { ColumnSchema } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '@/config/server-config.js';
import {
  type ColumnUnit,
  getCanvasBridge,
  stagedNotice,
} from '@/services/canvas-bridge/canvas-bridge.js';
import {
  callBudget,
  getFdicService,
  PANEL_BUDGET_MS,
  planPanelQuarters,
} from '@/services/fdic/fdic-service.js';
import {
  METRIC_BASES,
  METRIC_CATALOG,
  METRIC_NAMES,
  METRIC_UNITS,
  type MetricName,
  metricDefinitions,
  resolveMetrics,
} from '@/services/fdic/metric-catalog.js';
import { reportDateToIso } from '@/services/fdic/query-builder.js';
import type { MetricFilter, PanelFilters, PanelRow } from '@/services/fdic/types.js';
import { normalizeState } from '@/services/fdic/us-states.js';
import { blankAsUnset, metricEnum, reportDateInput, stateInput } from '../input-schemas.js';
import { cell, inline, metricValue, num } from '../markdown.js';
import {
  certSelectionFields,
  certSelectionTrailer,
  metricSelectionFields,
  metricSelectionTrailer,
  partitionSelection,
} from '../read-bounds.js';

const MetricDefinitionSchema = z
  .object({
    metric: z.string().describe("Catalog metric name, the key in each row or bucket's values."),
    field: z.string().describe('FDIC Call Report field code the metric maps to, e.g. ROAQ.'),
    unit: z.enum(METRIC_UNITS).describe('usd_thousands, percent (1.71 = 1.71%), or count.'),
    basis: z
      .enum(METRIC_BASES)
      .describe(
        'point_in_time = balance at quarter end; quarter = that quarter alone; quarter_annualized = ratio from the quarter, annualized; year_to_date = accumulated since January 1; ytd_annualized = ratio from the year-to-date flow, annualized.',
      ),
    note: z.string().optional().describe('Caveat, such as zero meaning not reported.'),
  })
  .describe('Definition of one projected metric.');

const unreportedMetrics = new Intl.ListFormat('en', { type: 'disjunction' }).format(
  METRIC_NAMES.filter((metric) => METRIC_CATALOG[metric].zeroMeansUnreported),
);

/**
 * Names, from the catalog's flags, every metric whose unreported `0` a threshold
 * skips: the panel query adds `!(FIELD:0)` beside each bound on one.
 */
const UNREPORTED_THRESHOLD_NOTE = `A threshold on ${unreportedMetrics} skips filers that did not report it.`;

/** Order: the sort metric (nulls last), then newest quarter, then lowest CERT. */
function comparePanelRows(sortBy: MetricName | undefined, order: 'asc' | 'desc') {
  return (a: PanelRow, b: PanelRow): number => {
    if (sortBy) {
      const av = a.values[sortBy] ?? null;
      const bv = b.values[sortBy] ?? null;
      if (av !== bv) {
        if (av === null) return 1;
        if (bv === null) return -1;
        return order === 'asc' ? av - bv : bv - av;
      }
    }
    if (a.report_date !== b.report_date) return a.report_date < b.report_date ? 1 : -1;
    return a.cert - b.cert;
  };
}

export const queryFinancialsTool = tool('fdic_query_financials', {
  title: 'Query a multi-bank financial panel',
  description:
    'Pull a multi-institution, multi-quarter Call Report panel — one row per institution per quarter — filtered by CERTs, headquarters state, asset range, and thresholds on any catalog metric. Use it to screen (every bank in a state with a noncurrent-loan rate above 3%) or to build a trend panel for SQL. Returns one page of the panel sorted as requested, continued with offset; at offset 0 a panel larger than the page is also staged as a dataframe for fdic_dataframe_query. With no dates it covers the latest published quarter only. Set group_by for sums and reporter counts over all matching quarters or by state in one quarter, outside the panel row cap.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    group_by: blankAsUnset(z.enum(['quarter', 'state']).optional()).describe(
      'quarter returns totals newest first. state returns totals by headquarters state for one quarter (pass to_date alone). Both ignore row sorting, limit and offset and never stage a dataframe. Pre-2002 capital totals require individual filings. If a nationwide series times out, split it into shorter, non-overlapping date ranges. Omit for individual rows.',
    ),
    certs: z
      .array(z.number().int().min(1).describe('FDIC certificate number.'))
      .min(1, 'Provide at least one CERT, or omit certs for an unrestricted panel.')
      .max(1000)
      .optional()
      .describe(
        'Nonempty selection, at most 1000 raw CERTs. Deduplicated before querying the first 100; deferred_certs holds the rest for another call. Omit to screen every filer.',
      ),
    state: stateInput(
      'Headquarters state: two-letter code in any case or full name. Branch locations are in fdic_get_deposits.',
    ),
    min_assets: blankAsUnset(z.number().min(0).optional()).describe(
      "Minimum total assets in that quarter, thousands of US dollars (1000000 = $1 billion); applied to each quarter's report.",
    ),
    max_assets: blankAsUnset(z.number().min(0).optional()).describe(
      "Maximum total assets in that quarter, thousands of US dollars; applied to each quarter's report.",
    ),
    metric_filters: z
      .array(
        z
          .object({
            metric: metricEnum,
            min: blankAsUnset(z.number().optional()).describe(
              "Inclusive lower bound in the metric's unit: percent for ratios (3 = 3%), thousands of dollars for amounts.",
            ),
            max: blankAsUnset(z.number().optional()).describe(
              "Inclusive upper bound in the metric's unit.",
            ),
          })
          .describe('One threshold: a metric with min, max, or both.'),
      )
      .max(5)
      .optional()
      .describe(
        `Up to 5 metric thresholds, all of which a row must meet. ${UNREPORTED_THRESHOLD_NOTE} Each filtered metric is added to row projections. In groups, thresholds only select banks and can include percentages.`,
      ),
    metrics: z
      .array(metricEnum)
      .max(1000)
      .optional()
      .describe(
        'At most 1000 raw metric names. Deduplicated before querying the first 30; deferred_metrics holds the rest. Sort/filter metrics are added to row projections. Omit or pass [] for the default health set. With group_by, only dollar amounts and counts can be summed and only those defaults apply.',
      ),
    from_date: reportDateInput(
      'Earliest quarter: a quarter-end date (2024-03-31), the same without dashes, or a quarter label (2024Q1). Omit for to_date alone.',
    ),
    to_date: reportDateInput(
      'Latest quarter, in the same forms as from_date. Omit for the latest published quarter; beside from_date, a later quarter is cut back to it.',
    ),
    sort_by: blankAsUnset(metricEnum.optional()).describe(
      'Metric to order the pages (and the staged table) by; added to row metrics when absent. Omit to order by newest quarter, then CERT. Ignored with group_by.',
    ),
    sort_order: blankAsUnset(z.enum(['asc', 'desc']).default('desc')).describe(
      'desc (default, largest first) or asc; applies to sort_by. Rows without a value sort last.',
    ),
    limit: blankAsUnset(z.number().int().min(1).default(50)).describe(
      'Positive count of rows per page, sliced from the already-fetched panel at offset. At offset 0 a larger panel is also staged whole as a dataframe when this deployment stages dataframes.',
    ),
    offset: blankAsUnset(z.number().int().min(0).default(0)).describe(
      'Fetched panel rows to skip; pass next_offset from the previous page. Only offset 0 stages a dataframe.',
    ),
  }),

  output: z.object({
    report_dates: z
      .object({
        from: z
          .string()
          .describe(
            'Applied start (YYYY-MM-DD), advanced to the oldest retained quarter if the panel was capped.',
          ),
        to: z
          .string()
          .describe(
            'Latest quarter-end covered (YYYY-MM-DD), never past the latest published quarter.',
          ),
      })
      .describe('Quarter range as applied.'),
    report_dates_defaulted: z
      .boolean()
      .describe(
        'True when neither from_date nor to_date was given, so only the latest published quarter was covered.',
      ),
    total_matching: z
      .number()
      .int()
      .describe('Institution-quarter rows at FDIC matching the filters.'),
    group_by: z
      .enum(['quarter', 'state'])
      .optional()
      .describe('Grouping key when returning totals instead of panel rows.'),
    buckets: z
      .array(
        z
          .object({
            report_date: z
              .string()
              .optional()
              .describe('Quarter-end date (YYYY-MM-DD) for quarter grouping.'),
            state: z
              .string()
              .optional()
              .describe(
                'Headquarters postal code for state grouping. The empty string is an unassigned state.',
              ),
            banks: z.number().int().describe('All matching banks in this group.'),
            values: z
              .record(
                z.string(),
                z
                  .object({
                    sum: z
                      .number()
                      .nullable()
                      .describe('Sum in the catalog unit, null if no bank reported the metric.'),
                    reporting_banks: z
                      .number()
                      .int()
                      .describe('Banks that reported this metric, including reported zeroes.'),
                  })
                  .describe('One metric total and its coverage.'),
              )
              .describe('Totals by projected metric name.'),
          })
          .describe('One matching quarter or state.'),
      )
      .optional()
      .describe('Complete groups, ordered by descending quarter or ascending state.'),
    rows_fetched: z.number().int().optional().describe('Rows fetched into the panel.'),
    panel_row_cap: z.number().int().optional().describe("This server's row cap for one panel."),
    panel_truncated: z
      .boolean()
      .optional()
      .describe(
        'True when total_matching exceeded the panel row cap. Whole quarters are kept newest first, so a truncated panel is missing its oldest quarters — or, when the newest quarter alone exceeds the cap, the higher-numbered CERTs of that quarter.',
      ),
    rows: z
      .array(
        z
          .object({
            cert: z.number().int().describe('FDIC certificate number.'),
            name: z.string().describe('Name as filed on the Call Report for the quarter.'),
            state: z.string().describe('Headquarters state postal code.'),
            report_date: z.string().describe('Quarter-end report date (YYYY-MM-DD).'),
            values: z
              .record(z.string(), z.number().nullable())
              .describe(
                "Metric name → value in that metric's unit (see metric_definitions); null when not reported.",
              ),
          })
          .describe('One institution-quarter.'),
      )
      .optional()
      .describe(
        'One page of the fetched panel in the requested order, starting at offset. Absent for groups.',
      ),
    next_offset: z
      .number()
      .int()
      .optional()
      .describe('Offset of the next page; present while fetched rows remain past this page.'),
    metric_definitions: z
      .array(MetricDefinitionSchema)
      .describe('Field, unit, and basis of each projected metric.'),
    dataset: z
      .object({
        name: z.string().describe('Dataframe name for fdic_dataframe_query.'),
        row_count: z.number().int().describe('Rows staged: the whole fetched panel.'),
        expires_at: z.string().describe('When the dataframe is dropped (ISO 8601).'),
      })
      .optional()
      .describe(
        'The staged full panel; present only at offset 0 when the panel exceeded limit and this deployment staged it as a dataframe.',
      ),
    data_as_of: z.string().describe('When FDIC last rebuilt the financials index (ISO timestamp).'),
  }),

  enrichment: {
    ...certSelectionFields,
    ...metricSelectionFields,
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance for zero matches, more pages remaining, a page past the end, a capped panel, or where the full panel is staged.',
      ),
    truncated: z
      .boolean()
      .optional()
      .describe('True when fetched rows remain past this page (next_offset is set).'),
    shown: z.number().optional().describe('Rows on this page.'),
    cap: z.number().optional().describe('The limit applied to this page.'),
  },

  enrichmentTrailer: { ...certSelectionTrailer, ...metricSelectionTrailer },
  errors: [
    {
      reason: 'non_additive_metric',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A grouped projection includes a percentage',
      recovery:
        'Sum only dollar amounts or counts. Use percent metrics in metric_filters or omit group_by to read individual ratios.',
      severity: 'notice',
    },
    {
      reason: 'state_requires_quarter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Grouping by state spans multiple quarters after applying the latest published date',
      recovery: 'Pass to_date alone for one quarter or use group_by quarter for a time series.',
      severity: 'notice',
    },
    {
      reason: 'invalid_state',
      code: JsonRpcErrorCode.ValidationError,
      when: 'state is not a US state, DC, or territory code or name',
      recovery: 'Pass a two-letter postal code such as WA or a full state name such as Washington.',
      severity: 'notice',
    },
    {
      reason: 'invalid_date_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'from_date is after to_date, or the requested quarters (from_date, or to_date alone) start after the latest published quarter',
      recovery: 'Set from_date on or before to_date, or omit one of them.',
      severity: 'notice',
    },
    {
      reason: 'invalid_metric_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A metric_filters entry has neither min nor max, or min exceeds max',
      recovery:
        'Give each metric_filters entry a min, a max, or both, with min at or below max, in the unit fdic_list_reference topic metrics gives.',
      severity: 'notice',
    },
    {
      reason: 'invalid_asset_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'min_assets exceeds max_assets',
      recovery: 'Set min_assets at or below max_assets, both in thousands of dollars.',
      severity: 'notice',
    },
    {
      reason: 'pacer_shed',
      code: JsonRpcErrorCode.RateLimited,
      when: "This server's shared FDIC request queue is saturated and the call would wait past its budget",
      recovery:
        'The shared FDIC request budget is busy; wait retryAfter seconds and call again, or narrow the request to fewer quarters or institutions.',
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'FDIC answered 429 and retries were exhausted',
      recovery:
        'FDIC is throttling requests; wait retryAfter seconds before calling again, and send fewer, narrower calls.',
      retryable: true,
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const state = input.state === undefined ? undefined : normalizeState(input.state);
    if (input.state !== undefined && state === undefined) {
      throw ctx.fail('invalid_state', `"${input.state}" is not a US state, DC, or territory.`);
    }
    if (
      input.min_assets !== undefined &&
      input.max_assets !== undefined &&
      input.min_assets > input.max_assets
    ) {
      throw ctx.fail(
        'invalid_asset_range',
        `min_assets (${input.min_assets}) exceeds max_assets (${input.max_assets}).`,
      );
    }
    const metricFilters: MetricFilter[] = [];
    for (const [index, f] of (input.metric_filters ?? []).entries()) {
      if (f.min === undefined && f.max === undefined) {
        throw ctx.fail(
          'invalid_metric_filter',
          `metric_filters[${index}] (${f.metric}) has neither min nor max.`,
        );
      }
      if (f.min !== undefined && f.max !== undefined && f.min > f.max) {
        throw ctx.fail(
          'invalid_metric_filter',
          `metric_filters[${index}] (${f.metric}) has min ${f.min} above max ${f.max}.`,
        );
      }
      metricFilters.push({
        metric: f.metric,
        ...(f.min !== undefined ? { min: f.min } : {}),
        ...(f.max !== undefined ? { max: f.max } : {}),
      });
    }
    const fromInput = input.from_date === undefined ? undefined : reportDateToIso(input.from_date);
    const toInput = input.to_date === undefined ? undefined : reportDateToIso(input.to_date);
    if (fromInput && toInput && fromInput > toInput) {
      throw ctx.fail('invalid_date_range', `from_date ${fromInput} is after to_date ${toInput}.`);
    }

    const groupBy = input.group_by;
    const requested = resolveMetrics(input.metrics);
    const percent = (name: MetricName) => METRIC_CATALOG[name].unit === 'percent';
    if (groupBy && input.metrics?.length && requested.some(percent)) {
      throw ctx.fail(
        'non_additive_metric',
        `Cannot sum percentage metrics: ${requested.filter(percent).join(', ')}.`,
      );
    }
    const projection = partitionSelection(
      groupBy ? requested.filter((m) => !percent(m)) : requested,
      30,
    );
    const metrics = groupBy
      ? projection.processed
      : [
          ...new Set<MetricName>([
            ...projection.processed,
            ...metricFilters.map((f) => f.metric),
            ...(input.sort_by ? [input.sort_by] : []),
          ]),
        ];
    const selected = input.certs === undefined ? undefined : partitionSelection(input.certs, 100);
    const certs = selected?.processed;
    const deferredMetrics = projection.deferred.filter((metric) => !metrics.includes(metric));
    const selectionNotes: string[] = [];
    if (selected?.deferred.length)
      selectionNotes.push(
        groupBy
          ? 'Totals cover only processed_certs. Pass deferred_certs as certs in a new call.'
          : 'Panel totals, staged rows, and filters cover only processed_certs. Pass deferred_certs as certs in a new call.',
      );
    if (deferredMetrics.length)
      selectionNotes.push(
        groupBy
          ? 'Pass deferred_metrics as metrics in a new call for the remaining totals.'
          : 'Pass deferred_metrics as metrics in a new call for the remaining projection. Sort/filter metrics are always processed.',
      );
    ctx.enrich({
      processed_metrics: metrics,
      deferred_metrics: deferredMetrics,
      ...(selected
        ? { processed_certs: selected.processed, deferred_certs: selected.deferred }
        : {}),
      ...(selectionNotes.length ? { selection_notice: selectionNotes.join(' ') } : {}),
    });
    // A minimum of 0 bounds nothing; a form client sends it for an untouched field.
    const minAssets = input.min_assets || undefined;
    const filters: PanelFilters = {
      ...(certs ? { certs } : {}),
      ...(state ? { state } : {}),
      ...(minAssets !== undefined ? { minAssets } : {}),
      ...(input.max_assets !== undefined ? { maxAssets: input.max_assets } : {}),
      ...(metricFilters.length ? { metricFilters } : {}),
    };

    const service = getFdicService();
    const budget = callBudget(PANEL_BUDGET_MS);
    const defaulted = fromInput === undefined && toInput === undefined;
    const latest = (await service.latestReportDate(ctx, budget)).reportDate;
    // to_date alone is a one-quarter panel, so it opens the window when from_date is omitted.
    const start = fromInput ?? toInput ?? latest;
    if (start > latest) {
      const field = fromInput === undefined ? 'to_date' : 'from_date';
      // Omitting from_date alone would leave a to_date alone that fails the same way.
      const omit = fromInput !== undefined && toInput !== undefined ? 'omit both dates' : 'omit it';
      throw ctx.fail(
        'invalid_date_range',
        `${field} ${start} is after ${latest}, the latest published quarter.`,
        {
          recovery: {
            hint: `Set ${field} on or before ${latest} (the latest published quarter), or ${omit}.`,
          },
        },
      );
    }
    const clamped = toInput !== undefined && toInput > latest;
    const to = clamped || toInput === undefined ? latest : toInput;
    const from = fromInput ?? to;
    const clampNote = clamped
      ? `to_date ${toInput} is after the latest published quarter, so the panel ends at ${latest}.`
      : undefined;

    if (groupBy === 'state' && from !== to) {
      throw ctx.fail(
        'state_requires_quarter',
        `State totals require one quarter. The applied window spans ${from} to ${to}.`,
      );
    }
    const preflight = groupBy
      ? await service.aggregatePanel(filters, from, to, groupBy, metrics, ctx, budget)
      : await service.panelQuarterCounts(filters, from, to, ctx, budget);
    const common = {
      report_dates_defaulted: defaulted,
      total_matching: preflight.total,
      metric_definitions: metricDefinitions(metrics),
      data_as_of: preflight.dataAsOf,
    };
    if (preflight.total === 0) {
      const fragments: string[] = [];
      if (clampNote) fragments.push(clampNote);
      if (defaulted) {
        fragments.push(
          `Only the latest published quarter (${to}) was searched; set from_date to cover earlier quarters.`,
        );
      }
      if (metricFilters.length) {
        fragments.push(
          `Metric thresholds are in each metric's unit — percentages for ratios (3 = 3%), thousands of dollars for amounts; fdic_list_reference with topic metrics lists each unit. ${UNREPORTED_THRESHOLD_NOTE}`,
        );
      }
      const assetBounded = minAssets !== undefined || input.max_assets !== undefined;
      if (assetBounded) {
        fragments.push('Asset bounds are in thousands of dollars (1000000 = $1 billion).');
      }
      if (state) {
        fragments.push(
          'state is the headquarters state; branch locations are in fdic_get_deposits.',
        );
      }
      if (certs) {
        const narrowedBeyondCerts = state !== undefined || assetBounded || metricFilters.length > 0;
        fragments.push(
          narrowedBeyondCerts
            ? 'These CERTs may also have filed for none of the requested quarters; check them with fdic_search_institutions.'
            : 'None of these CERTs filed for the requested quarters; check them with fdic_search_institutions.',
        );
      }
      ctx.enrich.notice(
        fragments.length ? fragments.join(' ') : 'No Call Report rows matched these filters.',
      );
    }

    if ('buckets' in preflight) {
      if (preflight.total && clampNote) ctx.enrich.notice(clampNote);
      return {
        ...common,
        report_dates: { from, to },
        group_by: groupBy,
        buckets: preflight.buckets,
      };
    }

    const panelMaxRows = getServerConfig().panelMaxRows;
    const plan = planPanelQuarters(preflight.quarters, panelMaxRows);
    const plannedRows = plan.reduce((sum, q) => sum + q.rows, 0);
    // The plan covers every page, even if this sort puts the oldest row last.
    const panelTruncated = plannedRows < preflight.total;
    const oldest = plan.at(-1);
    const retainedFrom = panelTruncated && oldest ? oldest.reportDate : from;
    const panel = plan.length
      ? await service.getPanelRows(filters, plan, metrics, ctx, budget)
      : [];
    panel.sort(comparePanelRows(input.sort_by, input.sort_order));
    const page = panel.slice(input.offset, input.offset + input.limit);
    const end = input.offset + page.length;
    const hasMore = end < panel.length;

    const bridge = getCanvasBridge();
    // Only the first page stages: every later page re-fetches the same panel, and staging it again would mint a table per page.
    const dataset =
      bridge && input.offset === 0 && panel.length > input.limit
        ? await bridge.stage(ctx, {
            sourceTool: 'fdic_query_financials',
            queryParams: {
              ...input,
              ...(certs ? { certs } : {}),
              ...(state ? { state } : {}),
              metrics,
              from_date: retainedFrom,
              to_date: to,
            },
            rows: panel.map((row) => ({
              cert: row.cert,
              name: row.name,
              state: row.state,
              report_date: row.report_date,
              ...Object.fromEntries(metrics.map((metric) => [metric, row.values[metric] ?? null])),
            })),
            schema: [
              { name: 'cert', type: 'INTEGER' },
              { name: 'name', type: 'VARCHAR' },
              { name: 'state', type: 'VARCHAR' },
              { name: 'report_date', type: 'DATE' },
              ...metrics.map((metric): ColumnSchema => ({ name: metric, type: 'DOUBLE' })),
            ],
            columnUnits: Object.fromEntries(
              metrics.map((metric): [string, ColumnUnit] => {
                const { unit, basis } = METRIC_CATALOG[metric];
                return [metric, { unit, basis }];
              }),
            ),
            truncated: panelTruncated,
            ...(panelTruncated ? { maxRows: panelMaxRows } : {}),
          })
        : undefined;

    if (preflight.total > 0) {
      const notes: string[] = clampNote ? [clampNote] : [];
      if (hasMore) {
        notes.push(
          `Showing rows ${input.offset + 1}–${end} of ${panel.length} fetched rows; pass offset ${end} for the next page.`,
        );
      } else if (input.offset > 0 && page.length === 0) {
        notes.push(
          `offset ${input.offset} is past the last of ${panel.length} fetched rows; lower offset or omit it.`,
        );
      }
      const newest = preflight.quarters[0];
      const omitted = preflight.quarters[plan.length];
      if (newest && plannedRows < newest.rows) {
        notes.push(
          `The newest matching quarter (${retainedFrom}) alone exceeds the panel row cap (${panelMaxRows}), so only its first ${plannedRows} institutions by CERT were fetched. Keep from_date ${from} and narrow the filters to complete that quarter before moving backward.`,
        );
      } else if (omitted) {
        notes.push(
          `The panel matched ${preflight.total} rows. The row cap (${panelMaxRows}) kept ${plannedRows} rows from ${retainedFrom} onward. To resume, keep from_date ${from} and the same filters, set to_date to ${omitted.reportDate} and restart at offset 0.`,
        );
      }
      if (dataset) notes.push(stagedNotice(dataset));
      if (hasMore) {
        ctx.enrich.truncated({
          shown: page.length,
          cap: input.limit,
          guidance: notes.join(' '),
        });
      } else if (notes.length) {
        ctx.enrich.notice(notes.join(' '));
      }
    }

    ctx.log.info('Financial panel', {
      from: retainedFrom,
      to,
      totalMatching: preflight.total,
      fetched: panel.length,
      offset: input.offset,
      staged: dataset?.name,
    });

    return {
      ...common,
      report_dates: { from: retainedFrom, to },
      rows_fetched: panel.length,
      panel_row_cap: panelMaxRows,
      panel_truncated: panelTruncated,
      rows: page,
      ...(hasMore ? { next_offset: end } : {}),
      ...(dataset ? { dataset } : {}),
    };
  },

  format: (result) => {
    const lines = [
      `## Call Report ${result.group_by ? `totals by ${result.group_by}` : 'panel'} — ${result.report_dates.from} to ${result.report_dates.to}`,
      `Report dates ${result.report_dates_defaulted ? 'defaulted to the latest published quarter' : 'based on caller input'}. Data as of ${result.data_as_of}. Dollar amounts are thousands of US dollars.`,
    ];
    if (result.buckets) {
      lines.push(
        `${num(result.total_matching)} matching institution-quarters. Each sum is followed by the number of reporting banks.`,
      );
      const first = result.buckets[0];
      if (first) {
        const columns = Object.keys(first.values);
        lines.push(
          '',
          `| ${result.group_by === 'quarter' ? 'Report date' : 'State'} | Banks | ${columns.map((m) => `${cell(m)} sum | Reporting banks`).join(' | ')} |`,
          `|:--|--:|${columns.map(() => '--:|--:|').join('')}`,
        );
        for (const bucket of result.buckets) {
          const key = [bucket.report_date, bucket.state]
            .filter((k) => k !== undefined)
            .map(cell)
            .join(' ');
          const values = Object.values(bucket.values).map(
            (value) => `${num(value.sum)} | ${num(value.reporting_banks)}`,
          );
          lines.push(`| ${key} | ${num(bucket.banks)} | ${values.join(' | ')} |`);
        }
      }
    }
    if (result.rows) {
      lines.push(
        `${num(result.total_matching)} matching institution-quarters · ${num(result.rows_fetched)} fetched (panel row cap ${num(result.panel_row_cap)}${result.panel_truncated ? '; panel truncated at the row cap — matching rows past it were not fetched' : '; panel complete'}) · ${result.rows.length} shown.`,
      );
      if (result.next_offset !== undefined) lines.push(`Next page: offset ${result.next_offset}.`);
      if (result.dataset) {
        lines.push(
          `**Staged:** ${result.dataset.name} — ${num(result.dataset.row_count)} rows, expires ${result.dataset.expires_at}. Query it with fdic_dataframe_query.`,
        );
      }

      const columns: string[] = [];
      for (const row of result.rows) {
        for (const key of Object.keys(row.values)) if (!columns.includes(key)) columns.push(key);
      }
      const units = new Map(result.metric_definitions.map((def) => [def.metric, def.unit]));
      if (result.rows.length) {
        lines.push(
          '',
          `| CERT | Name | State | Report date | ${columns.map(cell).join(' | ')} |`,
          `|--:|:--|:--|:--|${columns.map(() => '--:').join('|')}|`,
        );
        for (const row of result.rows) {
          const values = columns.map((metric) =>
            metricValue(row.values[metric], units.get(metric)),
          );
          lines.push(
            `| ${row.cert} | ${cell(row.name)} | ${cell(row.state)} | ${row.report_date} | ${values.join(' | ')} |`,
          );
        }
      }
    }
    lines.push(
      '',
      '**Metrics** (usd_thousands values are thousands of US dollars; — means not reported):',
    );
    for (const def of result.metric_definitions) {
      const note = def.note ? ` — ${inline(def.note)}` : '';
      lines.push(
        `- ${def.metric}: field ${def.field} · unit ${def.unit} · basis ${def.basis}${note}`,
      );
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
