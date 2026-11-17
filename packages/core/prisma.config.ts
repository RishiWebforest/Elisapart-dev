// Prisma CLI config. The CLI (migrate, diff) connects as the owner role; the app connects as
// elisapart_app through the pg adapter in src/db/client.ts and never uses this file.
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_OWNER_URL ?? '' },
});
