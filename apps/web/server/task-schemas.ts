// Request schemas of the task routes (COM-09 to COM-12; slice 2e: series and checklist answers).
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

/** RC-1: the calendar rule of a recurring task. */
export const recurrenceRule = z.object({
  every: z.number().int().min(1).max(366),
  unit: z.enum(['DAY', 'WEEK', 'MONTH', 'YEAR']),
  weekdays: z.array(z.number().int().min(1).max(7)).max(7).optional(),
  monthDay: z.number().int().min(-1).max(31).nullable().optional(),
  month: z.number().int().min(1).max(12).nullable().optional(),
});
export const seriesFields = {
  title: taskFields.title,
  description: taskFields.description,
  assigneeUserId: taskFields.assigneeUserId,
  reviewRequired: z.boolean().optional(),
  reviewerUserId: z.uuid().nullable().optional(),
  proofRequired: z.boolean().optional(),
  compliance: z.boolean().optional(),
  rule: recurrenceRule,
  endsOn: day.nullable().optional(),
  dueTime: taskFields.dueTime,
};
/** CL-2, CL-3: one answer to a checklist item. */
export const itemAnswer = z.object({
  version,
  result: z.enum(['OPEN', 'DONE', 'FAILED']),
  valueNumber: z.number().finite().nullable().optional(),
  valueText: z.string().max(2000).nullable().optional(),
  comment: z.string().max(2000).nullable().optional(),
});
