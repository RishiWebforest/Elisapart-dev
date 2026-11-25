// Request schemas of the task routes (COM-09, COM-10, COM-11).
import { z } from 'zod';
import { day, reason } from './admin-schemas';

export const version = z.number().int().min(1);
export const taskFields = {
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).nullable().optional(),
  assigneeUserId: z.uuid(),
  dueOn: day.nullable().optional(),
  /** The clock time on that day, 24-hour HH:mm. */
  dueTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .optional(),
};
export const versionOnly = z.object({ version });
export const withReason = z.object({ version, reason });
