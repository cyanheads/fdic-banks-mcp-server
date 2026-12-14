/**
 * @fileoverview The curated financial metric catalog: friendly names mapped to
 * FDIC `/financials` fields, with unit, quarter vs. year-to-date basis, the
 * default health set, and the zero-means-unreported flags.
 * @module services/fdic/metric-catalog
 */

export const METRIC_BASES = [
  'point_in_time',
  'quarter',
  'quarter_annualized',
  'year_to_date',
  'ytd_annualized',
] as const;

/** How a metric accumulates over the reporting period. */
export type MetricBasis = (typeof METRIC_BASES)[number];

export const METRIC_UNITS = ['usd_thousands', 'percent', 'count'] as const;

/** Unit a metric's values carry. Dollar amounts are in thousands, as FDIC publishes them. */
export type MetricUnit = (typeof METRIC_UNITS)[number];

export const METRIC_NAMES = [
  'total_assets',
  'total_liabilities',
  'total_deposits',
  'domestic_deposits',
  'noninterest_bearing_deposits',
  'interest_bearing_deposits',
  'time_deposits',
  'large_time_deposits',
  'core_deposits',
  'insured_deposits',
  'uninsured_deposits',
  'insured_deposit_share',
  'brokered_deposits',
  'equity_capital',
  'tier1_capital',
  'total_risk_based_capital',
  'risk_weighted_assets',
  'gross_loans',
  'net_loans',
  'securities',
  'held_to_maturity_amortized_cost',
  'held_to_maturity_fair_value',
  'available_for_sale_amortized_cost',
  'available_for_sale_fair_value',
  'cash_and_due',
  'real_estate_loans',
  'construction_loans',
  'multifamily_loans',
  'nonfarm_nonresidential_loans',
  'nonfarm_nonresidential_non_owner_occupied_loans',
  'farmland_loans',
  'residential_mortgage_loans',
  'commercial_industrial_loans',
  'agricultural_production_loans',
  'cre_loans_not_secured_by_real_estate',
  'consumer_loans',
  'loans_past_due_30_89',
  'noncurrent_loans',
  'loan_loss_allowance',
  'other_real_estate_owned',
  'net_income',
  'net_income_ytd',
  'noninterest_income',
  'noninterest_expense',
  'provision_for_credit_losses',
  'net_charge_offs',
  'roa',
  'roa_ytd',
  'roe',
  'roe_ytd',
  'net_interest_margin',
  'net_interest_margin_ytd',
  'cost_of_funds',
  'efficiency_ratio',
  'efficiency_ratio_ytd',
  'net_charge_off_rate',
  'net_charge_off_rate_ytd',
  'noncurrent_loan_rate',
  'nonperforming_asset_rate',
  'reserve_coverage',
  'loans_to_deposits',
  'equity_to_assets',
  'leverage_ratio',
  'cet1_ratio',
  'tier1_risk_based_ratio',
  'total_risk_based_capital_ratio',
  'employees',
  'domestic_offices',
] as const;

export type MetricName = (typeof METRIC_NAMES)[number];

/** One catalog entry. */
export interface MetricDefinition {
  basis: MetricBasis;
  /** FDIC `/financials` field name — case-sensitive upstream. */
  field: string;
  label: string;
  metric: MetricName;
  note?: string;
  unit: MetricUnit;
  /** FDIC reports `0` for this field when the institution did not report it. */
  zeroMeansUnreported: boolean;
}

export const ZERO_UNREPORTED_NOTE =
  'Zero means not reported (not yet collected, community bank leverage ratio filer, uninsured trust company, or foreign-bank branch)';

type Entry = [field: string, unit: MetricUnit, basis: MetricBasis, label: string, note?: string];

const ENTRIES: Record<MetricName, Entry> = {
  total_assets: ['ASSET', 'usd_thousands', 'point_in_time', 'Total assets'],
  total_liabilities: ['LIAB', 'usd_thousands', 'point_in_time', 'Total liabilities'],
  total_deposits: ['DEP', 'usd_thousands', 'point_in_time', 'Total deposits'],
  domestic_deposits: ['DEPDOM', 'usd_thousands', 'point_in_time', 'Deposits in domestic offices'],
  noninterest_bearing_deposits: [
    'DEPNIDOM',
    'usd_thousands',
    'point_in_time',
    'Noninterest-bearing deposits in domestic offices',
    'Domestic demand deposits and noninterest-bearing time and savings deposits. Unavailable for Thrift Financial Report filers before 2004.',
  ],
  interest_bearing_deposits: [
    'DEPIDOM',
    'usd_thousands',
    'point_in_time',
    'Interest-bearing deposits in domestic offices',
    'Domestic interest-bearing time and savings deposits. Unavailable for thrift filers with assets under $300 million and a risk-based capital ratio of at least 12%.',
  ],
  time_deposits: [
    'NTRTIME',
    'usd_thousands',
    'point_in_time',
    'Time deposits in domestic offices',
    'Domestic nontransaction time deposits. Before 2004, unavailable for thrift filers with assets under $300 million and a risk-based capital ratio above 12%.',
  ],
  large_time_deposits: [
    'NTRTMLGJ',
    'usd_thousands',
    'point_in_time',
    'Large time deposits in domestic offices',
    'Domestic time deposits over $250,000 from 2010Q1. The earlier threshold was $100,000 or more through 2009Q4, with different coverage for historical thrift reports. Unavailable for insured US branches of foreign banks.',
  ],
  core_deposits: [
    'COREDEP',
    'usd_thousands',
    'point_in_time',
    'Core deposits',
    'Retail deposits in domestic offices',
  ],
  insured_deposits: [
    'DEPINS',
    'usd_thousands',
    'point_in_time',
    'Estimated insured deposits',
    'Estimated; null before FDIC collected it',
  ],
  uninsured_deposits: [
    'DEPUNINS',
    'usd_thousands',
    'point_in_time',
    'Estimated uninsured deposits',
    'Estimated, domestic offices',
  ],
  insured_deposit_share: [
    'ESTINS',
    'percent',
    'point_in_time',
    'Estimated insured share of domestic deposits',
  ],
  brokered_deposits: ['BRO', 'usd_thousands', 'point_in_time', 'Brokered deposits'],
  equity_capital: ['EQ', 'usd_thousands', 'point_in_time', 'Total equity capital'],
  tier1_capital: ['RBCT1J', 'usd_thousands', 'point_in_time', 'Tier 1 (core) capital'],
  total_risk_based_capital: ['RBC', 'usd_thousands', 'point_in_time', 'Total risk-based capital'],
  risk_weighted_assets: ['RWAJ', 'usd_thousands', 'point_in_time', 'Total risk-weighted assets'],
  gross_loans: [
    'LNLSGR',
    'usd_thousands',
    'point_in_time',
    'Gross loans and leases',
    'Total loans and lease financing receivables net of unearned income',
  ],
  net_loans: ['LNLSNET', 'usd_thousands', 'point_in_time', 'Net loans and leases'],
  securities: ['SC', 'usd_thousands', 'point_in_time', 'Total securities'],
  held_to_maturity_amortized_cost: [
    'SCHA',
    'usd_thousands',
    'point_in_time',
    'Held-to-maturity securities at amortized cost',
  ],
  held_to_maturity_fair_value: [
    'SCHF',
    'usd_thousands',
    'point_in_time',
    'Held-to-maturity securities at fair value',
  ],
  available_for_sale_amortized_cost: [
    'SCAA',
    'usd_thousands',
    'point_in_time',
    'Available-for-sale securities at amortized cost',
  ],
  available_for_sale_fair_value: [
    'SCAF',
    'usd_thousands',
    'point_in_time',
    'Available-for-sale debt securities at fair value',
  ],
  cash_and_due: ['CHBAL', 'usd_thousands', 'point_in_time', 'Cash and balances due'],
  real_estate_loans: ['LNRE', 'usd_thousands', 'point_in_time', 'Real estate loans'],
  construction_loans: [
    'LNRECONS',
    'usd_thousands',
    'point_in_time',
    'Construction and land development loans',
    'Construction and land development',
  ],
  multifamily_loans: [
    'LNREMULT',
    'usd_thousands',
    'point_in_time',
    'Multifamily real estate loans',
  ],
  nonfarm_nonresidential_loans: [
    'LNRENRES',
    'usd_thousands',
    'point_in_time',
    'Nonfarm nonresidential real estate loans',
    'Includes owner-occupied loans; the interagency CRE concentration test counts only the non-owner-occupied part',
  ],
  nonfarm_nonresidential_non_owner_occupied_loans: [
    'LNRENROT',
    'usd_thousands',
    'point_in_time',
    'Non-owner-occupied nonfarm nonresidential real estate loans',
    'Null before 2007',
  ],
  farmland_loans: ['LNREAG', 'usd_thousands', 'point_in_time', 'Loans secured by farmland'],
  residential_mortgage_loans: [
    'LNRERES',
    'usd_thousands',
    'point_in_time',
    'Residential mortgage loans',
    '1–4 family',
  ],
  commercial_industrial_loans: [
    'LNCI',
    'usd_thousands',
    'point_in_time',
    'Commercial and industrial loans',
  ],
  agricultural_production_loans: [
    'LNAG',
    'usd_thousands',
    'point_in_time',
    'Loans to finance agricultural production and other loans to farmers',
  ],
  cre_loans_not_secured_by_real_estate: [
    'LNCOMRE',
    'usd_thousands',
    'point_in_time',
    'Commercial real estate loans not secured by real estate',
  ],
  consumer_loans: ['LNCON', 'usd_thousands', 'point_in_time', 'Consumer loans'],
  loans_past_due_30_89: [
    'P3LNLS',
    'usd_thousands',
    'point_in_time',
    'Loans and leases 30–89 days past due',
    'Outstanding balances still accruing interest. Null before 2001Q1.',
  ],
  noncurrent_loans: ['NCLNLS', 'usd_thousands', 'point_in_time', 'Noncurrent loans and leases'],
  loan_loss_allowance: [
    'LNATRES',
    'usd_thousands',
    'point_in_time',
    'Allowance for loan and lease losses',
  ],
  other_real_estate_owned: ['ORE', 'usd_thousands', 'point_in_time', 'Other real estate owned'],
  net_income: ['NETINCQ', 'usd_thousands', 'quarter', 'Net income (quarter)'],
  net_income_ytd: ['NETINC', 'usd_thousands', 'year_to_date', 'Net income (year to date)'],
  noninterest_income: ['NONIIQ', 'usd_thousands', 'quarter', 'Noninterest income (quarter)'],
  noninterest_expense: ['NONIXQ', 'usd_thousands', 'quarter', 'Noninterest expense (quarter)'],
  provision_for_credit_losses: [
    'ELNATQ',
    'usd_thousands',
    'quarter',
    'Provision for credit losses (quarter)',
  ],
  net_charge_offs: ['NTLNLSQ', 'usd_thousands', 'quarter', 'Net charge-offs (quarter)'],
  roa: ['ROAQ', 'percent', 'quarter_annualized', 'Return on assets (quarter, annualized)'],
  roa_ytd: ['ROA', 'percent', 'ytd_annualized', 'Return on assets (year to date, annualized)'],
  roe: ['ROEQ', 'percent', 'quarter_annualized', 'Return on equity (quarter, annualized)'],
  roe_ytd: ['ROE', 'percent', 'ytd_annualized', 'Return on equity (year to date, annualized)'],
  net_interest_margin: [
    'NIMYQ',
    'percent',
    'quarter_annualized',
    'Net interest margin (quarter, annualized)',
  ],
  net_interest_margin_ytd: [
    'NIMY',
    'percent',
    'ytd_annualized',
    'Net interest margin (year to date, annualized)',
  ],
  cost_of_funds: [
    'INTEXPYQ',
    'percent',
    'quarter_annualized',
    'Cost of funding earning assets (quarter, annualized)',
    'Annualized interest expense on deposits and other borrowings as a percentage of average earning assets on a consolidated basis',
  ],
  efficiency_ratio: [
    'EEFFQR',
    'percent',
    'quarter',
    'Efficiency ratio (quarter)',
    'Noninterest expense / revenue',
  ],
  efficiency_ratio_ytd: ['EEFFR', 'percent', 'year_to_date', 'Efficiency ratio (year to date)'],
  net_charge_off_rate: [
    'NTLNLSQR',
    'percent',
    'quarter_annualized',
    'Net charge-off rate (quarter, annualized)',
  ],
  net_charge_off_rate_ytd: [
    'NTLNLSR',
    'percent',
    'ytd_annualized',
    'Net charge-off rate (year to date, annualized)',
  ],
  noncurrent_loan_rate: [
    'NCLNLSR',
    'percent',
    'point_in_time',
    'Noncurrent loan rate',
    'Noncurrent / gross loans',
  ],
  nonperforming_asset_rate: [
    'NPERFV',
    'percent',
    'point_in_time',
    'Nonperforming asset rate',
    'Nonperforming / total assets',
  ],
  reserve_coverage: [
    'LNRESNCR',
    'percent',
    'point_in_time',
    'Reserve coverage of noncurrent loans',
    'Allowance / noncurrent loans',
  ],
  loans_to_deposits: ['LNLSDEPR', 'percent', 'point_in_time', 'Net loans to deposits'],
  equity_to_assets: ['EQV', 'percent', 'point_in_time', 'Equity capital to assets'],
  leverage_ratio: ['RBC1AAJ', 'percent', 'point_in_time', 'Tier 1 leverage ratio'],
  cet1_ratio: ['IDT1CER', 'percent', 'point_in_time', 'Common equity tier 1 capital ratio'],
  tier1_risk_based_ratio: [
    'IDT1RWAJR',
    'percent',
    'point_in_time',
    'Tier 1 risk-based capital ratio',
  ],
  total_risk_based_capital_ratio: [
    'RBCRWAJ',
    'percent',
    'point_in_time',
    'Total risk-based capital ratio',
  ],
  employees: ['NUMEMP', 'count', 'point_in_time', 'Employees', 'Full-time equivalent'],
  domestic_offices: ['OFFDOM', 'count', 'point_in_time', 'Domestic offices'],
};

/**
 * Fields FDIC reports as `0` when the institution did not report them. `RBC` and
 * `RWAJ` read `0` for community bank leverage ratio filers, which file no
 * risk-based capital; those filers do report tier 1 capital (`RBCT1J`), so it
 * stays unflagged.
 */
const ZERO_UNREPORTED_FIELDS = new Set([
  'ESTINS',
  'RBC1AAJ',
  'IDT1CER',
  'IDT1RWAJR',
  'RBCRWAJ',
  'RBC',
  'RWAJ',
]);

export const METRIC_CATALOG: Record<MetricName, MetricDefinition> = Object.fromEntries(
  METRIC_NAMES.map((metric) => {
    const [field, unit, basis, label, note] = ENTRIES[metric];
    const zeroMeansUnreported = ZERO_UNREPORTED_FIELDS.has(field);
    const resolvedNote = zeroMeansUnreported ? ZERO_UNREPORTED_NOTE : note;
    const definition: MetricDefinition = {
      metric,
      field,
      unit,
      basis,
      label,
      zeroMeansUnreported,
      ...(resolvedNote ? { note: resolvedNote } : {}),
    };
    return [metric, definition];
  }),
) as Record<MetricName, MetricDefinition>;

/** Metrics returned when a caller omits `metrics`. */
export const DEFAULT_METRICS: readonly MetricName[] = [
  'total_assets',
  'total_deposits',
  'uninsured_deposits',
  'equity_capital',
  'net_income',
  'roa',
  'roe',
  'net_interest_margin',
  'efficiency_ratio',
  'noncurrent_loan_rate',
  'net_charge_off_rate',
  'loans_to_deposits',
  'leverage_ratio',
  'cet1_ratio',
  'total_risk_based_capital_ratio',
];

const DEFAULT_SET = new Set<MetricName>(DEFAULT_METRICS);

/** True when the metric is part of the default health set. */
export function isDefaultMetric(metric: MetricName): boolean {
  return DEFAULT_SET.has(metric);
}

/** The requested metrics, deduplicated in request order, or the default set when none. */
export function resolveMetrics(requested: readonly MetricName[] | undefined): MetricName[] {
  return requested?.length ? [...new Set(requested)] : [...DEFAULT_METRICS];
}

/** The self-describing definition block a response carries for its metrics. */
export function metricDefinitions(metrics: readonly MetricName[]) {
  return metrics.map((metric) => {
    const { field, unit, basis, note } = METRIC_CATALOG[metric];
    return { metric, field, unit, basis, ...(note ? { note } : {}) };
  });
}
