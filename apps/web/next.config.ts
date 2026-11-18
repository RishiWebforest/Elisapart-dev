import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Self-contained server build for the Docker image (step 0).
  output: 'standalone',
  outputFileTracingRoot: fileURLToPath(new URL('../../', import.meta.url)),
  // core ships TypeScript source; Next compiles it with the app.
  transpilePackages: ['@elisapart/core'],
  serverExternalPackages: ['pg', 'pg-boss', 'pino', '@node-rs/argon2'],
  poweredByHeader: false,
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

export default nextConfig;
