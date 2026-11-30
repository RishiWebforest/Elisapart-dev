// PUT /api/v1/problem-reports/:id: "Report a problem" under the id the device made (COM-22; RP-1 to
// RP-4). The same id again returns the report. A screenshot comes as base64, within its setting's size.
import { changeProblemReport, problemReportDetail, reportProblem } from '@elisapart/core';
import { z } from 'zod';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

/** The transport's ceiling for a screenshot in base64; the setting is checked by core. */
const CEILING = 14_000_000;

const body = z.object({
  area: z.string().max(80),
  page: z.string().min(1).max(200),
  occurredAt: z.iso.datetime({ offset: true }),
  description: z.string().max(2000),
  errorReference: z.string().max(100).nullable().optional(),
  screenshot: z
    .object({ type: z.enum(['image/png', 'image/jpeg']), base64: z.string().max(CEILING) })
    .nullable()
    .optional(),
  context: z.record(z.string().max(40), z.union([z.string().max(300), z.number(), z.boolean()])).optional(),
  activeUnitId: z.uuid().nullable().optional(),
});

export const PUT = route({ auth: 'session', params: newIdParams, body, maxBodyBytes: CEILING + 20_000 }, async ({ ctx, params, body }) => ({
  data: await reportProblem(ctx, params.id, body, body.activeUnitId ?? null),
  status: 201,
}));

// Slice 2h (PB-1, PB-4): the report for system administration, and its state and "forwarded" note.
export const GET = route({ auth: 'session', params: z.object({ id: z.uuid() }) }, async ({ ctx, params }) => ({
  data: await problemReportDetail(ctx, params.id),
}));

const change = z.object({
  version: z.number().int().min(1),
  state: z.enum(['OPEN', 'IN_PROGRESS', 'COMPLETED']).optional(),
  forwardedNote: z.string().max(500).nullable().optional(),
});

export const PATCH = route({ auth: 'session', params: z.object({ id: z.uuid() }), body: change }, async ({ ctx, params, body }) => ({
  data: await changeProblemReport(ctx, params.id, body),
}));
