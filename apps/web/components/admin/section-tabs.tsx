// Tabs between sibling screens of one admin area (design: SectionTabs). They are links: each tab is a
// page with its own address. Tabs the person may not open are left out by the caller.
import Link from 'next/link';
import { cn } from '@/lib/cn';

export function SectionTabs({ label, tabs, current }: { label: string; tabs: { href: string; label: string }[]; current: string }) {
  return (
    <nav aria-label={label} className="overflow-x-auto border-b border-border">
      <ul className="flex gap-1">
        {tabs.map((tab) => (
          <li key={tab.href}>
            <Link
              href={tab.href}
              aria-current={tab.href === current ? 'page' : undefined}
              className={cn(
                'inline-flex h-11 items-center whitespace-nowrap border-b-2 border-transparent px-3 text-sm text-fg-muted hover:text-fg',
                tab.href === current && 'border-secondary font-medium text-fg-brand',
              )}
            >
              {tab.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
