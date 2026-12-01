// Next.js's own hooks (slice 2h, explicit yes of 30 Nov 2026). `onRequestError` is called by the framework
// for every failure of a page, a layout or a server action that our code did not catch. The failure is
// kept for System status (SA-16) with the framework's code (`digest`), by which the error page then finds
// its short reference (ER-2); the failure is noted for the person whose session the request carried
// (ER-10). API routes never arrive here: the route wrapper catches and keeps them.
// Keeping an error never throws (ER-5).
export function register(): void {
  // Nothing to start: the hook below is all this file is for.
}

export async function onRequestError(
  error: unknown,
  request: { path: string; method: string; headers?: Record<string, string | string[] | undefined> },
  context: { routerKind: string; routePath: string; routeType: string },
): Promise<void> {
  // The hook also loads in the edge runtime of the proxy, where the database is not reachable.
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  try {
    const { captureError, sessionUserId } = await import('@elisapart/core');
    const digest = typeof (error as { digest?: unknown } | null)?.digest === 'string' ? (error as { digest: string }).digest : null;
    // ER-10: the failure is noted for the person whose session the request carried, so only they find its
    // reference from the error page. Without a session it stays without a person.
    const { cookieFrom, SESSION_COOKIE } = await import('@/server/cookies');
    const cookies = request.headers?.cookie;
    const userId = await sessionUserId(cookieFrom(Array.isArray(cookies) ? cookies.join('; ') : cookies, SESSION_COOKIE())).catch(
      () => null,
    );
    await captureError({ source: 'PAGE', route: context.routePath || request.path, error, digest, userId });
  } catch {
    // The failure is in the server log already; nothing more can be done here.
  }
}
