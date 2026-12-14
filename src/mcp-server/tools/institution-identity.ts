/**
 * @fileoverview Shared identity fields and Markdown for financials and history.
 * @module mcp-server/tools/institution-identity
 */

import { z } from '@cyanheads/mcp-ts-core';
import { inline } from './markdown.js';

/** Historical filers may have only a partial, dated identity. */
export const InstitutionIdentity = z.object({
  cert: z.number().int().describe('FDIC certificate number.'),
  name: z.string().optional().describe('Name on the institution profile or latest Call Report.'),
  active: z
    .boolean()
    .optional()
    .describe(
      'Active on status_as_of when present, otherwise the profile status. Omitted when unknown.',
    ),
  status_as_of: z
    .string()
    .optional()
    .describe('Quarter end (YYYY-MM-DD) when active comes from a historical filing.'),
  profile_note: z
    .string()
    .optional()
    .describe('Identifies the Call Report used when FDIC has no institution profile.'),
  city: z.string().optional().describe('Headquarters city.'),
  state: z.string().optional().describe('Headquarters state postal code.'),
  ended_on: z
    .string()
    .optional()
    .describe('Date the charter ended (YYYY-MM-DD); inactive institutions only.'),
  successor_cert: z
    .number()
    .int()
    .optional()
    .describe('CERT of the institution that continued the franchise.'),
});

/** A filing's status is meaningful only alongside its quarter end. */
export function identityLines(inst: z.infer<typeof InstitutionIdentity>): string[] {
  const heading = inst.name === undefined ? '' : `${inline(inst.name)} — `;
  const status = inst.active === undefined ? 'Status unknown' : inst.active ? 'Active' : 'Inactive';
  const location = [inst.city, inst.state]
    .filter((s) => s !== undefined)
    .map(inline)
    .join(', ');
  const lines = [
    `## ${heading}CERT ${inst.cert}`,
    [`${status}${inst.status_as_of ? ` as of ${inst.status_as_of}` : ''}`, location]
      .filter(Boolean)
      .join(' · '),
  ];
  if (inst.profile_note) lines.push(inst.profile_note);
  return lines;
}
