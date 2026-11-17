// UUID v7: time-ordered, so new rows land at the end of the index. The app also accepts v7 IDs made
// by the client (PUT /api/v1/<things>/:id), which makes a retried create safe.
import { v7, validate, version } from 'uuid';

export function newId(): string {
  return v7();
}

export function isUuidV7(value: string): boolean {
  return validate(value) && version(value) === 7;
}
