// Rebuilds the search rows (slice 2f, SE-9): every kind, or one (`tsx scripts/search-reindex.ts task`).
// Run after a migration that added a kind or changed a mapper, and on a database whose rows were
// written before search existed (the demo). Rows are replaced in place: search stays usable meanwhile.
import { disconnectDb } from '../src/db/client';
import { reindexSearch } from '../src/platform/search/index.service';
import { SEARCH_KINDS, type SearchKind } from '../src/platform/search/mappers';

const kind = process.argv[2] as SearchKind | undefined;
if (kind && !SEARCH_KINDS.includes(kind)) {
  process.stderr.write(`Unknown kind "${kind}". Kinds: ${SEARCH_KINDS.join(', ')}\n`);
  process.exit(1);
}
const counts = await reindexSearch({ kind: kind ?? null });
process.stdout.write(`search rows written: ${JSON.stringify(counts)}\n`);
await disconnectDb();
