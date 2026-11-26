// /api/v1/master-values/:id: PUT adds a value under a client id (central, or a hotel's own with its
// central mapping); GET reads it with where it is used and its history; PATCH renames it, changes
// its English name, synonyms, order or mapping (version required). Rules MD-1 to MD-4.
import { createMasterValue, getMasterValue, updateMasterValue } from '@elisapart/core';
import { z } from 'zod';
import { idParams, newIdParams } from '@/server/auth-schemas';
import { listKey, valueLabel, valueSynonyms, version } from '@/server/masterdata-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const create = z.object({
  listKey,
  label: valueLabel,
  labelEn: valueLabel.nullable().optional(),
  synonyms: valueSynonyms.optional(),
  unitId: z.uuid().nullable().optional(),
  centralMappingId: z.uuid().nullable().optional(),
});

const change = z.object({
  version,
  label: valueLabel.optional(),
  labelEn: valueLabel.nullable().optional(),
  synonyms: valueSynonyms.optional(),
  sortOrder: z.number().int().min(0).max(100_000).optional(),
  centralMappingId: z.uuid().optional(),
});

export const PUT = route({ auth: 'session', params: newIdParams, body: create }, async ({ ctx, params, body }) => ({
  data: await createMasterValue(ctx, params.id, body),
  status: 201,
}));

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({
  data: await getMasterValue(ctx, params.id),
}));

export const PATCH = route({ auth: 'session', params: idParams, body: change }, async ({ ctx, params, body }) => ({
  data: await updateMasterValue(ctx, params.id, body),
}));
