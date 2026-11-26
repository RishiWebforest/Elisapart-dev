import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const nextConfig: NextConfig = {
  // The demo (pnpm demo) builds into its own folder, so a test run or another build never replaces
  // the files a running demo is serving.
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  // Self-contained server build for the Docker image (step 0).
  output: 'standalone',
  outputFileTracingRoot: fileURLToPath(new URL('../../', import.meta.url)),
  // core ships TypeScript source; Next compiles it with the app.
  transpilePackages: ['@elisapart/core'],
  serverExternalPackages: ['pg', 'pg-boss', 'pino', '@node-rs/argon2'],
  poweredByHeader: false,
  // `forbidden()` from a page (server/pages.ts): a refused page of the menu answers 403 and renders
  // app/(app)/forbidden.tsx. The switch is marked experimental in Next.js 16.
  experimental: { authInterrupts: true },
  // `next dev` would write an AGENTS.md into this folder on every start; our rules are in AGENT.md.
  agentRules: false,
  // Static security headers on every response. HSTS is set by the reverse proxy in front (Caddy).
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(), payment=()' },
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
        ],
      },
    ];
  },
};

const withNextIntl = createNextIntlPlugin('./i18n/request.ts');

export default withNextIntl(nextConfig);
