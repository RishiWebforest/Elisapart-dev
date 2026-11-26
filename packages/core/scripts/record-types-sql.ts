// Prints the statements that renew the checks on the record-type columns from the register in code
// (rule RT-2). Usage: pnpm --filter @elisapart/core exec tsx scripts/record-types-sql.ts
// Paste the output into a new migration whenever a record type is registered.
import { recordTypeSql } from '../src/platform/registry/record-types';

process.stdout.write(`${recordTypeSql()}\n`);
