// PUT /api/v1/admin/users/:id/role-assignments/:aid: give a person a role in a scope (G-1…G-7).
import { assignRole } from '@elisapart/core';
import { newAssignmentParams, roleAssignment } from '@/server/admin-schemas';
import { route } from '@/server/route';

export const PUT = route(
  { auth: 'session', params: newAssignmentParams, body: roleAssignment },
  async ({ ctx, session, params, body }) => ({
    data: await assignRole(ctx, session, params.id, params.aid, body),
    status: 201,
  }),
);
