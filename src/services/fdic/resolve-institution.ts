/**
 * @fileoverview Resolve a CERT from its profile or, for historical filers
 * absent from the directory, its newest Call Report across all dates.
 * @module services/fdic/resolve-institution
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import type { FdicService } from './fdic-service.js';
import { str } from './normalize.js';
import { eq, REPORT_DATE_PATTERN, reportDateToIso } from './query-builder.js';
import type { CallBudget, InstitutionRecord } from './types.js';

type ResolvedInstitution = Pick<InstitutionRecord, 'holding_company' | 'last_report_date'> & {
  identity: Pick<InstitutionRecord, 'cert' | 'ended_on' | 'successor_cert'> &
    Partial<Pick<InstitutionRecord, 'name' | 'city' | 'state' | 'active'>> & {
      status_as_of?: string;
      profile_note?: string;
    };
};

/** Returns undefined only after both indexes confirm absence. */
export async function resolveInstitution(
  service: FdicService,
  cert: number,
  ctx: Context,
  budget: CallBudget,
): Promise<ResolvedInstitution | undefined> {
  const { institution } = await service.getInstitution(cert, ctx, budget);
  ctx.signal.throwIfAborted();
  if (institution) {
    const {
      name,
      active,
      city,
      state,
      ended_on,
      successor_cert,
      holding_company,
      last_report_date,
    } = institution;
    return {
      identity: {
        cert: institution.cert,
        name,
        active,
        city,
        state,
        ...(ended_on ? { ended_on } : {}),
        ...(successor_cert !== undefined ? { successor_cert } : {}),
      },
      ...(holding_company ? { holding_company } : {}),
      ...(last_report_date ? { last_report_date } : {}),
    };
  }

  const { rows, total } = await service.query(
    'financials',
    {
      filters: eq('CERT', cert),
      fields: 'REPDTE,NAME,CITY,STALP,ACTIVE',
      sort_by: 'REPDTE',
      sort_order: 'DESC',
      limit: 1,
    },
    ctx,
    budget,
  );
  ctx.signal.throwIfAborted();
  const filing = rows[0]?.data;
  if (!filing) {
    if (total === 0) return;
    throw serviceUnavailable(
      `FDIC counted Call Reports for CERT ${cert} but returned no filing. Retry the lookup.`,
    );
  }

  const repdte = str(filing.REPDTE);
  const date = repdte && REPORT_DATE_PATTERN.test(repdte) ? reportDateToIso(repdte) : undefined;
  const active = str(filing.ACTIVE);
  const name = str(filing.NAME);
  const city = str(filing.CITY);
  const state = str(filing.STALP);
  return {
    identity: {
      cert,
      ...(name ? { name } : {}),
      ...(city ? { city } : {}),
      ...(state ? { state } : {}),
      ...(date && (active === '0' || active === '1')
        ? { active: active === '1', status_as_of: date }
        : {}),
      profile_note: `No FDIC institution profile is on file. Identity comes from the latest Call Report${date ? ` (${date})` : ''}. Current status is unknown.`,
    },
    ...(date ? { last_report_date: date } : {}),
  };
}
