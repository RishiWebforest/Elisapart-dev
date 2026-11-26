// COM-23, the designed error pages: a page heading with the kind of error under it, and one card with
// an icon, a sentence, a second line and at most one action (the shared empty block, rule U-6).
import { type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { ListEmpty } from '@/components/admin/list-empty';
import { PageHeader } from '@/components/admin/page-header';

export function ErrorState({
  heading,
  kind,
  icon,
  title,
  text,
  action,
  below,
}: {
  heading: string;
  /** The line under the heading: "Error 404", "Module not enabled". */
  kind: string;
  icon: LucideIcon;
  title: string;
  text: string;
  action?: ReactNode;
  /** Further actions under the card. */
  below?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-6" data-error-page>
      <PageHeader title={heading} subtitle={kind} />
      <ListEmpty on="page" icon={icon} title={title} text={text} action={action} />
      {below}
    </div>
  );
}
