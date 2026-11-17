import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Self-contained server build for the Docker image (step 0).
  output: 'standalone',
  outputFileTracingRoot: fileURLToPath(new URL('../../', import.meta.url)),
  // core ships TypeScript source; Next compiles it with the app.
  transpilePackages: ['@elisapart/core'],
  serverExternalPackages: ['pg', 'pg-boss', 'pino'],
  poweredByHeader: false,
};

export default nextConfig;
