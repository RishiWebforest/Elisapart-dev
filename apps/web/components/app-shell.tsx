'use client';
// A minimal shell for build step 1 (foundation plan decision 17): charcoal sidebar with the
// navigation the person's rights allow, a top bar with the hotel switcher and the account menu.
// The full shell (COM-05: new-item menu, search, notifications, bottom bar) comes in step 2.
import type { SessionOverview } from '@elisapart/core';
import {
  Building2,
  Check,
  Contact,
  History,
  House,
  Languages,
  LogOut,
  Monitor,
  Moon,
  ShieldCheck,
  Sun,
  Users,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { selectClass } from '@/components/admin/form';
import { useEndView } from '@/components/admin/use-end-view';
import { Button } from '@/components/ui/button';
import { LOCALES, type AppLocale } from '@/i18n/locales';
import { api, setShownView } from '@/lib/api';
import { cn } from '@/lib/cn';
import { Alert } from '@/components/ui/alert';

type Theme = 'SYSTEM' | 'LIGHT' | 'DARK';
const THEMES = [
  { value: 'LIGHT', Icon: Sun, label: 'theme-light' },
  { value: 'DARK', Icon: Moon, label: 'theme-dark' },
  { value: 'SYSTEM', Icon: Monitor, label: 'theme-system' },
] as const;

/** The tokens follow data-theme on <html>; without it, the system setting (app/tokens.css). */
function applyTheme(theme: Theme): void {
  if (theme === 'SYSTEM') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme.toLowerCase();
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('');

export function AppShell({ overview, children }: { overview: SessionOverview; children: ReactNode }) {
  const t = useTranslations('shell');
  const tNav = useTranslations('nav');
  const tAuth = useTranslations('auth');
  const tSystem = useTranslations('system');
  const tCommon = useTranslations('common');
  const tUsers = useTranslations('users');
  const tAudit = useTranslations('audit');
  const tAccount = useTranslations('account');
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const [activeUnit, setActiveUnit] = useState(overview.session.activeUnitId ?? '');
  const [menuOpen, setMenuOpen] = useState(false);
  const [switchProblem, setSwitchProblem] = useState(false);
  const [languageProblem, setLanguageProblem] = useState(false);
  const [themeProblem, setThemeProblem] = useState(false);
  const [theme, setTheme] = useState(overview.user.theme ?? 'SYSTEM');
  const { endView, busy: endingView } = useEndView();
  const units = overview.units ?? [];
  // While the person views as someone else (SA-14), hotels, rights and so the menu are that person's.
  const view = overview.viewAs;
  // Every call from this page names the view it shows (V-11).
  useEffect(() => {
    setShownView(view?.id ?? null);
    return () => setShownView(null);
  }, [view?.id]);
  const holdsInAnyUnit = (key: string) =>
    Object.entries(overview.permissions ?? {}).some(([scope, keys]) => scope !== 'group' && keys.includes(key));
  const nav = [
    { href: '/', label: tNav('home'), Icon: House },
    // One's own security settings are not part of a view of someone else's portal.
    ...(view ? [] : [{ href: '/account/security', label: tAuth('security'), Icon: ShieldCheck }]),
    ...(holdsInAnyUnit('tasks.view') ? [{ href: '/tasks', label: tNav('tasks'), Icon: Check }] : []),
    // Employees (ADM-19) for those who manage them; a person's own record comes with "my data" (COM-20).
    ...(holdsInAnyUnit('hr.employee_edit') ? [{ href: '/admin/employees', label: tNav('employees'), Icon: Contact }] : []),
    // System section (foundation-1b.md row 36): the admin screens that exist, by right.
    ...(holdsInAnyUnit('admin.settings_view') ? [{ href: '/settings/hotels', label: tNav('hotels-central'), Icon: Building2 }] : []),
    ...(holdsInAnyUnit('admin.users_view') ? [{ href: '/settings/users', label: tNav('users-rights'), Icon: Users }] : []),
    ...(overview.permissions?.group?.includes('admin.view_as')
      ? [{ href: '/settings/view-as', label: tNav('audit-support'), Icon: History }]
      : []),
  ];

  // An entry stays highlighted on its sub-pages; Rollout & go-live belongs to Hotels & Central,
  // Roles & profiles to Users & Rights.
  const isActive = (href: string) =>
    href === '/'
      ? pathname === '/'
      : pathname === href ||
        pathname.startsWith(`${href}/`) ||
        (href === '/settings/hotels' && pathname.startsWith('/settings/rollout')) ||
        (href === '/settings/users' && ['/settings/roles', '/settings/group', '/settings/support'].some((p) => pathname.startsWith(p)));

  async function switchUnit(unitId: string) {
    const before = activeUnit;
    setActiveUnit(unitId);
    setSwitchProblem(false);
    try {
      await api('/session/active-unit', { method: 'PUT', body: { unitId: unitId || null } });
      router.refresh();
    } catch {
      // The switch did not happen: show the hotel that is still active, and say so (review 01, F-25).
      setActiveUnit(before);
      setSwitchProblem(true);
    }
  }

  // The account menu closes on a click or tap beside it and on Esc (manual test of 25 Nov 2026, point K).
  const accountMenu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (!accountMenu.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  // U-3: how tall the fixed top is, for the filter rows that stay in place below it (ListToolbar).
  const topBar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = topBar.current;
    if (!element) return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => root.style.setProperty('--shell-top', `${element.offsetHeight}px`));
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--shell-top');
    };
  }, []);

  // The saved appearance on a device that has no theme cookie yet (first sign-in there).
  useEffect(() => applyTheme(overview.user.theme ?? 'SYSTEM'), [overview.user.theme]);

  /** Light, dark or the system's: shown at once, saved with the account and as a cookie for the next page. */
  async function switchTheme(next: Theme) {
    const before = theme;
    setTheme(next);
    applyTheme(next);
    setThemeProblem(false);
    try {
      await api('/account/preferences', { method: 'PATCH', body: { theme: next } });
    } catch {
      setTheme(before);
      applyTheme(before);
      setMenuOpen(false);
      setThemeProblem(true);
    }
  }

  /** The person's own language (X-9): saved with the account, so it also applies on the next device. */
  async function switchLanguage(next: AppLocale) {
    setLanguageProblem(false);
    try {
      await api('/account/preferences', { method: 'PATCH', body: { locale: next } });
      // A full load: every text of the page, the frame included, comes in the new language.
      window.location.reload();
    } catch {
      setMenuOpen(false);
      setLanguageProblem(true);
    }
  }

  async function signOut() {
    await api('/auth/logout', { body: {} }).catch(() => undefined);
    router.replace('/login');
  }

  return (
    <div className="flex min-h-dvh">
      <aside className="hidden w-60 shrink-0 flex-col gap-6 overflow-y-auto bg-sidebar p-4 text-fg-on-sidebar md:sticky md:top-0 md:flex md:h-dvh">
        {/* eslint-disable-next-line @next/next/no-img-element -- fixed SVG */}
        <img src="/brand/elisapart-logo-on-dark.svg" alt="elisapart" width={140} height={42} className="h-10 w-auto self-start" />
        <nav aria-label={t('main-navigation')} className="flex flex-col gap-1">
          {nav.map(({ href, label, Icon }) => (
            <Link
              key={href}
              href={href}
              aria-current={isActive(href) ? 'page' : undefined}
              className={cn(
                'flex items-center gap-3 rounded-sm px-3 py-2 text-sm text-fg-on-sidebar-muted hover:bg-white/10',
                isActive(href) && 'bg-white/10 font-medium text-fg-on-sidebar',
              )}
            >
              <Icon aria-hidden className="size-5" />
              {label}
            </Link>
          ))}
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        {/* U-3: the view banner, the top bar and the phone menu stay in place while the page scrolls. */}
        <div ref={topBar} className="sticky top-0 z-20">
          {view ? (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 bg-status-warning-bg px-4 py-2 text-sm text-status-warning-fg"
            >
              <Link href="/settings/view-as" className="hover:underline" title={tUsers('view-overview')}>
                {tUsers('view-banner', { name: view.targetName })}
              </Link>
              <Button variant="outline" size="small" disabled={endingView} onClick={() => void endView()}>
                {tAudit('end-view')}
              </Button>
            </div>
          ) : null}
          <header className="flex h-14 items-center justify-between gap-3 border-b border-border bg-surface px-4">
            {units.length > 1 ? (
              <label className="flex items-center gap-2 text-sm">
                <span className="sr-only">{t('switch-hotel')}</span>
                <select
                  value={activeUnit}
                  disabled={Boolean(view)}
                  onChange={(e) => switchUnit(e.target.value)}
                  className={cn(selectClass, 'h-10 w-auto md:h-10')}
                >
                  <option value="">{tSystem('all-hotels')}</option>
                  {units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.shortName} · {unit.code}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <span className="text-sm font-medium">{units[0] ? `${units[0].shortName} · ${units[0].code}` : ''}</span>
            )}
            <div className="relative" ref={accountMenu}>
              <button
                type="button"
                aria-label={t('account-menu')}
                aria-expanded={menuOpen}
                aria-controls="account-menu"
                onClick={() => setMenuOpen((open) => !open)}
                className="flex size-10 items-center justify-center rounded-full bg-primary-subtle text-sm font-medium text-fg-brand"
              >
                {initials(overview.user.displayName)}
              </button>
              {menuOpen ? (
                <div
                  id="account-menu"
                  className="absolute end-0 z-10 mt-2 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-1 rounded-md border border-border bg-raised p-2 shadow-lg"
                >
                  <p className="px-3 py-2 text-sm font-medium">{overview.user.displayName}</p>
                  {view ? null : (
                    <Link
                      href="/account/security"
                      onClick={() => setMenuOpen(false)}
                      className="flex items-center gap-2 rounded-sm px-3 py-2 text-sm hover:bg-muted"
                    >
                      <ShieldCheck aria-hidden className="size-4" />
                      {t('passkeys-password-sessions')}
                    </Link>
                  )}
                  {/* Each language under its own name. Not in a view: the language belongs to the person's own account. */}
                  {view ? null : (
                    <MenuChoice label={tAccount('language')} Icon={Languages}>
                      {LOCALES.map((code) => (
                        <button
                          key={code}
                          type="button"
                          lang={code}
                          aria-pressed={locale === code}
                          onClick={() => void switchLanguage(code)}
                          className={segmentClass(locale === code)}
                        >
                          <span className="truncate">{new Intl.DisplayNames([code], { type: 'language' }).of(code)}</span>
                        </button>
                      ))}
                    </MenuChoice>
                  )}
                  {view ? null : (
                    <MenuChoice label={tAccount('appearance')} Icon={Monitor}>
                      {THEMES.map(({ value, Icon, label }) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={theme === value}
                          onClick={() => void switchTheme(value)}
                          className={segmentClass(theme === value)}
                        >
                          <Icon aria-hidden className="size-4 shrink-0" />
                          <span className="truncate">{t(label)}</span>
                        </button>
                      ))}
                    </MenuChoice>
                  )}
                  <button
                    type="button"
                    onClick={signOut}
                    className="flex items-center gap-2 rounded-sm px-3 py-2 text-start text-sm hover:bg-muted"
                  >
                    <LogOut aria-hidden className="size-4" />
                    {tCommon('sign-out')}
                  </button>
                </div>
              ) : null}
            </div>
          </header>
          <nav aria-label={t('main-navigation')} className="flex gap-1 overflow-x-auto border-b border-border bg-surface px-2 md:hidden">
            {nav.map(({ href, label }) => (
              <Link
                key={href}
                href={href}
                aria-current={isActive(href) ? 'page' : undefined}
                className={cn(
                  'whitespace-nowrap px-3 py-3 text-sm text-fg-muted',
                  isActive(href) && 'border-b-2 border-primary font-medium text-fg',
                )}
              >
                {label}
              </Link>
            ))}
          </nav>
        </div>
        <main className="flex-1 p-4 md:p-8">
          {switchProblem ? <Alert tone="danger" title={t('hotel-switch-failed')} className="mb-4" /> : null}
          {languageProblem ? <Alert tone="danger" title={t('language-switch-failed')} className="mb-4" /> : null}
          {themeProblem ? <Alert tone="danger" title={t('theme-switch-failed')} className="mb-4" /> : null}
          {children}
        </main>
      </div>
    </div>
  );
}

/** Segmented choice: equal parts, the chosen one filled. */
const segmentClass = (chosen: boolean) =>
  cn(
    'flex min-w-0 items-center justify-center gap-1.5 rounded-sm px-2 py-1.5 text-sm',
    chosen ? 'bg-secondary font-medium text-fg-on-brand' : 'text-fg-muted hover:bg-muted hover:text-fg',
  );

/** A labelled row of the account menu with a segmented choice that always fits the menu's width. */
function MenuChoice({ label, Icon, children }: { label: string; Icon: LucideIcon; children: ReactNode[] }) {
  return (
    <div className="flex flex-col gap-1.5 border-t border-border px-3 py-2">
      <span className="flex items-center gap-1.5 text-xs text-fg-muted">
        <Icon aria-hidden className="size-3.5" />
        {label}
      </span>
      <div
        role="group"
        aria-label={label}
        className="grid gap-0.5 rounded-sm border border-border-control bg-surface p-0.5"
        style={{ gridTemplateColumns: `repeat(${children.length}, minmax(0, 1fr))` }}
      >
        {children}
      </div>
    </div>
  );
}
