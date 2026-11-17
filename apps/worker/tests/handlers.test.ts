import { QUEUES } from '@elisapart/core/jobs';
import { describe, expect, it } from 'vitest';
import { handlers } from '../src/handlers';

describe('worker handlers', () => {
  it('every queue in core has exactly one handler', () => {
    expect(Object.keys(handlers).sort()).toEqual(Object.values(QUEUES).sort());
  });
});
