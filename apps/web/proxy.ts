// Next.js 16 proxy (formerly middleware): only the Content-Security-Policy with a fresh nonce per
// request. Authentication is not done here; it is in the route wrapper and in server components.
import { type NextRequest, NextResponse } from 'next/server';

export function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const dev = process.env.NODE_ENV === 'development';
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    // Style attributes (positioning in shadcn/Radix components) need 'unsafe-inline'; scripts don't.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    `connect-src 'self'${dev ? ' ws:' : ''}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(dev ? [] : ['upgrade-insecure-requests']),
  ].join('; ');

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('content-security-policy', csp);
  // Server layouts need the path for redirects (sign-in and lock come back here afterwards). Always
  // overwritten here, so a value sent by the client never arrives; it decides nothing but "where to
  // return to" (review 01, F-03).
  requestHeaders.set('x-pathname', `${request.nextUrl.pathname}${request.nextUrl.search}`);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('content-security-policy', csp);
  return response;
}

export const config = {
  // Prefetch requests are included: a request marked as one by hand must not skip the proxy.
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'],
};
