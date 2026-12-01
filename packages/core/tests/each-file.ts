// Runs before every test file: the job queues start empty (see `clearWaitingJobs`).
import { beforeAll } from 'vitest';
import { clearWaitingJobs } from '../src/testing';

beforeAll(clearWaitingJobs);
