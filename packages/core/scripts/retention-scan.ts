// Runs the weekly retention scan now (slice 2f, RT-4): lists the records whose retention period has
// ended and tells the Super Admin. Nothing is deleted or anonymised.
import { disconnectDb } from '../src/db/client';
import { stopSenderBoss } from '../src/platform/jobs';
import { runRetentionScan } from '../src/platform/retention/retention.service';

const result = await runRetentionScan();
process.stdout.write(`retention scan: ${JSON.stringify(result)}\n`);
await stopSenderBoss();
await disconnectDb();
