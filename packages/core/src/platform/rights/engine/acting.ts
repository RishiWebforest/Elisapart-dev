// Review 05 fixes, F-36: what a substitute does is written "for whom" in the history. `authorize` notes,
// per request context, the person whose right let the last write through (a representation's right is
// marked `actingFor` by the engine); `actorOf` puts that person on the audit entry. A write let through by
// the reader's own right clears it.
const acting = new WeakMap<object, string>();

export function noteActing(ctx: object, actingFor: string | undefined): void {
  if (actingFor) acting.set(ctx, actingFor);
  else acting.delete(ctx);
}

export const actingOf = (ctx: object): string | undefined => acting.get(ctx);
