// Ids for records the screens create (PUT /api/v1/<things>/:id). UUID version 7: time-ordered, so new
// rows land at the end of the database index, and the only kind the API takes for a create (X-4).
import { v7 } from 'uuid';

export const newId = (): string => v7();
