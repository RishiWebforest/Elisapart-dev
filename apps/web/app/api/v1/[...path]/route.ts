// Unknown API paths answer in the API's error format instead of Next.js's HTML 404 page.
import { AppError } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const notFound = route({ auth: 'public' }, async () => {
  throw new AppError('NOT_FOUND', 404, 'This address does not exist.');
});

export { notFound as GET, notFound as POST, notFound as PUT, notFound as PATCH, notFound as DELETE };
