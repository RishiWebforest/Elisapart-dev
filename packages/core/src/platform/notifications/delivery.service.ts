// Deliveries of a message beyond the Info Board: push per device, e-mail for the offices (slice 2b-2).
// Called by the fan-out inside the transaction that writes the message.
import type { Tx } from '../../db/scope';
import type { EventTypeDef } from './events';

export interface PlanInput {
  notificationId: string;
  userId: string;
  event: EventTypeDef;
  now: Date;
}

/** Part 2b-1 writes Info Board rows only; push and e-mail deliveries follow with part 2b-2. */
export async function planDeliveries(tx: Tx, input: PlanInput): Promise<void> {
  void tx;
  void input;
}
