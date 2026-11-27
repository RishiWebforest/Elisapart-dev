// The answer for a picture of a file (slice 2c, PV-1): a WebP made by the portal, shown in the page.
// Kept by the browser for a few minutes only (rights can change); never by a shared cache.
export function pictureResponse(bytes: Buffer): Response {
  return new Response(new Uint8Array(bytes), {
    headers: {
      'content-type': 'image/webp',
      'content-length': String(bytes.length),
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'",
      'cache-control': 'private, max-age=300',
    },
  });
}
