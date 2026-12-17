// Build step 6, part 1 (docs/plans/time-clock.md): input shapes of the reception phone's routes. The limits a person
// can get wrong (name length, idle return, language) are checked by the services, with a named reason.
import { CLOCK_ACTIONS } from '@elisapart/core';
import { z } from 'zod';

/** A phone's settings as ADM-18 and KIO-03 send them. */
export const deviceSettings = {
  name: z.string().max(200),
  idleReturnSeconds: z.number().int(),
  displayLocale: z.string().max(10),
};

/** The digits typed on the pad; their number is a setting, checked by `identify`. */
export const pinBody = z.object({ pin: z.string().max(20) });

/** A ticket given by `identify` (a signed text). */
const ticket = z.string().min(1).max(500);

export const actionBody = z.object({
  ticket,
  action: z.enum(CLOCK_ACTIONS),
  /** When the button was pressed by the phone's clock (kept beside the server's time). */
  deviceRecordedAt: z.iso.datetime({ offset: true }).optional(),
});
