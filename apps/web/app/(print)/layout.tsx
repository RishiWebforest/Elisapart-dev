// Pages made for paper (build step 5, part 3; decision 7): signed in like every page, without the portal's frame,
// so the browser prints or saves them as PDF as they are.
import type { ReactNode } from 'react';

export default function PrintLayout({ children }: { children: ReactNode }) {
  return <div className="min-h-screen bg-surface text-fg">{children}</div>;
}
