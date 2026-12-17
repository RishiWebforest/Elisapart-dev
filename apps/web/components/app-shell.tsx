'use client';
// COM-05, the frame around every signed-in page (slice 2a): the menu in sections, the hotel chip, "New",
// the count of due tasks and the account menu; on the phone a bottom bar with "More". What the menu
// holds is worked out on the server from the one list of pages (rule N-1, core platform/navigation):
// this file only draws it. Search (2f), the Info Board (2b) and My Approvals (2e) sit in the top bar.
import type { SessionOverview } from '@elisapart/core';
import {
  Archive,
  Bell,
  Building2,
  Cable,
  CalendarCog,
  CalendarDays,
  Check,
  Clock,
  Contact,
  DoorOpen,
  Ellipsis,
  Eye,
  FileLock2,
  FileText,
  History,
  House,
  Inbox,
  Languages,
  ListTree,
  LogOut,
  MessageSquareWarning,
  Monitor,
  Moon,
  Plus,
  Scale,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Stamp,
  Sun,
  UserRound,
  Users,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useEndView } from '@/components/admin/use-end-view';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Button, buttonVariants } from '@/components/ui/button';
import type { OfferedLanguage } from '@/i18n/locales';
import { openProblemReport, ProblemReportDialog, REPORT_EVENT, type ReportContext } from '@/components/problem-report';
import { api, setShownView } from '@/lib/api';
import { useDismiss } from '@/lib/use-dismiss';
import { cn } from '@/lib/cn';
import { Alert } from '@/components/ui/alert';
import { AppRuntime, OfflineBand } from '@/components/app/app-runtime';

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

type Section = 'areas' | 'administration' | 'system' | 'group';
const SECTIONS: readonly Section[] = ['areas', 'administration', 'system', 'group'];

/**
 * How each page of the list (core `PAGES`) is drawn: its section, its text in the `nav` group and its
 * icon. `also`: addresses on which the entry stays marked. A key the server sends that is not here is
 * not drawn, so a page is added in both places.
 */
const ENTRIES: Record<string, { href: string; section: Section; label: string; Icon: LucideIcon; also?: readonly string[] }> = {
  home: { href: '/', section: 'areas', label: 'home', Icon: House },
  tasks: { href: '/tasks', section: 'areas', label: 'tasks', Icon: Check },
  // EMP-02 (step 5, part 2): the person's roster; its tabs EMP-04 and EMP-08 (step 6, part 2) keep it marked.
  'roster-time': { href: '/roster', section: 'areas', label: 'roster-time', Icon: CalendarDays, also: ['/time'] },
  // DH-01 (step 5, part 3): the department head's overview and draft.
  department: { href: '/department', section: 'areas', label: 'department', Icon: UsersRound, also: ['/department/roster-draft'] },
  // COM-24 (slice 2f): closed records.
  archive: { href: '/archive', section: 'areas', label: 'archive', Icon: Archive },
  // EMP-21 (step 3, part 2): my documents.
  documents: { href: '/documents', section: 'areas', label: 'documents', Icon: FileText },
  // COM-13 (slice 2e): what waits for the person's decision.
  approvals: { href: '/approvals', section: 'areas', label: 'approvals', Icon: Stamp },
  employees: { href: '/admin/employees', section: 'administration', label: 'employees', Icon: Contact },
  // ADM-59 (step 4): apartments and areas of the hotel.
  apartments: { href: '/admin/apartments', section: 'administration', label: 'apartments', Icon: DoorOpen },
  // ADM-02, ADM-05 (step 5): the roster of the hotel and its shift models.
  'roster-admin': { href: '/admin/roster', section: 'administration', label: 'roster-admin', Icon: CalendarCog },
  // "Zeit & Abwesenheiten" (step 6): the live board ADM-07 (part 2) and the time settings ADM-18 (part 1: reception
  // phones, clock-in PINs). It opens the first of its tabs the reader may open.
  'time-admin': { href: '/admin/time', section: 'administration', label: 'time-absences', Icon: Clock },
  'hotel-settings': {
    href: '/admin/master-data',
    section: 'administration',
    label: 'hotel-settings',
    Icon: SlidersHorizontal,
    also: ['/admin/templates', '/admin/import'],
  },
  hotels: { href: '/settings/hotels', section: 'system', label: 'hotels-central', Icon: Building2, also: ['/settings/rollout'] },
  users: {
    href: '/settings/users',
    section: 'system',
    label: 'users-rights',
    Icon: Users,
    also: ['/settings/roles', '/settings/group', '/settings/support'],
  },
  'master-data': {
    href: '/settings/master-data',
    section: 'system',
    label: 'master-data',
    Icon: ListTree,
    also: ['/settings/templates', '/settings/languages'],
  },
  rules: { href: '/settings/notifications', section: 'system', label: 'rules', Icon: Scale, also: ['/settings/retention'] },
  // SA-12 and SA-28 (slice 2h): the interfaces and the processor register.
  interfaces: { href: '/settings/interfaces', section: 'system', label: 'interfaces', Icon: Cable, also: ['/settings/processors'] },
  audit: {
    href: '/settings/audit',
    section: 'system',
    label: 'audit-support',
    Icon: History,
    also: ['/settings/view-as', '/settings/system'],
  },
};
/** What "New" can start (core `CREATE_TYPES`), with its text in the `shell` group. */
const CREATE: Record<string, { href: string; label: string }> = { task: { href: '/tasks/new', label: 'task' } };
/** The phone's bottom bar holds these; everything else is in the "More" sheet. */
const BAR: readonly string[] = ['home', 'tasks'];

/**
 * "Open" that ends by itself when the page changes: the state remembers the address it was opened on,
 * so no effect has to close it.
 */
function useOpenHere(pathname: string): [boolean, (next: boolean | ((was: boolean) => boolean)) => void] {
  const [at, setAt] = useState<string | null>(null);
  const set = (next: boolean | ((was: boolean) => boolean)) =>
    setAt((before) => ((typeof next === 'function' ? next(before === pathname) : next) ? pathname : null));
  return [at === pathname, set];
}

export function AppShell({
  overview,
  languages,
  children,
}: {
  overview: SessionOverview;
  /** LG-1 (slice 2g): the languages on offer (switched on, with a text file). */
  languages: OfferedLanguage[];
  children: ReactNode;
}) {
  const t = useTranslations('shell');
  const tNav = useTranslations('nav');
  const tAuth = useTranslations('auth');
  const tSystem = useTranslations('system');
  const tCommon = useTranslations('common');
  const tUsers = useTranslations('users');
  const tAudit = useTranslations('audit');
  const tAccount = useTranslations('account');
  const tPrivacy = useTranslations('privacy');
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const [activeUnit, setActiveUnit] = useState(overview.session.activeUnitId ?? '');
  // A page change closes whatever was open.
  const [menuOpen, setMenuOpen] = useOpenHere(pathname);
  const [createOpen, setCreateOpen] = useOpenHere(pathname);
  const [moreOpen, setMoreOpen] = useOpenHere(pathname);
  const [switchProblem, setSwitchProblem] = useState(false);
  const [languageProblem, setLanguageProblem] = useState(false);
  const [themeProblem, setThemeProblem] = useState(false);
  const [filterProblem, setFilterProblem] = useState(false);
  const [filter, setFilter] = useState(overview.user.displayFilter ?? 'ADMIN');
  const [theme, setTheme] = useState(overview.user.theme ?? 'SYSTEM');
  const { endView, busy: endingView } = useEndView();
  const units = overview.units ?? [];
  const logo = overview.logo ?? null;
  // While the person views as someone else (SA-14), hotels, rights and so the menu are that person's.
  const view = overview.viewAs;
  // A session that must still add a passkey can open the security page only (known issue of 25 Nov:
  // language and appearance answered "not allowed" there).
  const restricted = overview.session.restricted === true;
  // Every call from this page names the view it shows (V-11).
  useEffect(() => {
    setShownView(view?.id ?? null);
    return () => setShownView(null);
  }, [view?.id]);

  // N-1: the server says which pages this person may open; this file knows how each one looks.
  const allowed = restricted
    ? []
    : (overview.menu ?? []).flatMap((key) => {
        const entry = ENTRIES[key];
        return entry ? [{ key, ...entry }] : [];
      });
  // N-3, the display filter: someone who works in the hotel and also administers it can put the
  // administration sections away. It changes what the menu and Home show, never a right: a page opened
  // by its address still opens. Offered only to people who have such sections, and not in a view.
  const mayFilter = !view && allowed.some((entry) => entry.section !== 'areas');
  const personal = mayFilter && filter === 'PERSONAL';
  const entries = personal ? allowed.filter((entry) => entry.section === 'areas') : allowed;
  const sections = SECTIONS.map((section) => ({ section, items: entries.filter((entry) => entry.section === section) })).filter(
    (group) => group.items.length > 0,
  );
  const inBar = entries.filter((entry) => BAR.includes(entry.key));
  const inMore = sections
    .map((group) => ({ ...group, items: group.items.filter((entry) => !BAR.includes(entry.key)) }))
    .filter((group) => group.items.length > 0);
  const create = restricted ? [] : (overview.create ?? []).flatMap((key) => (CREATE[key] ? [{ key, ...CREATE[key] }] : []));
  const due = overview.taskCount ?? 0;
  const waiting = overview.approvalCount ?? 0;
  const unread = overview.unreadCount ?? 0;

  // An entry stays marked on its sub-pages and on the addresses that belong to it.
  const isActive = (entry: { href: string; also?: readonly string[] }) =>
    entry.href === '/'
      ? pathname === '/'
      : [entry.href, ...(entry.also ?? [])].some((href) => pathname === href || pathname.startsWith(`${href}/`));
  const moreActive = inMore.some((group) => group.items.some(isActive));

  // COM-22 (slice 2g): "Report a problem", for who holds the right in a hotel or centrally.
  const permissions = overview.permissions ?? {};
  const mayReport = !restricted && Object.values(permissions).some((keys) => keys.includes('platform.report_problem'));
  const [report, setReport] = useState<(ReportContext & { key: number }) | null>(null);
  useEffect(() => {
    if (!mayReport) return;
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ errorReference: string | null }>).detail;
      const here = allowed.find(isActive);
      setReport({
        key: Date.now(),
        area: here ? tNav(here.label as never) : 'Portal',
        page: window.location.pathname,
        errorReference: detail?.errorReference ?? null,
        activeUnitId: activeUnit || null,
      });
    };
    window.addEventListener(REPORT_EVENT, open);
    return () => window.removeEventListener(REPORT_EVENT, open);
  });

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

  const accountMenu = useRef<HTMLDivElement>(null);
  useDismiss(accountMenu, menuOpen, () => setMenuOpen(false));
  const createMenu = useRef<HTMLDivElement>(null);
  useDismiss(createMenu, createOpen, () => setCreateOpen(false));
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

  /** N-3: shown at once and saved with the account; Home is asked again, because it follows the filter. */
  async function switchFilter(next: 'PERSONAL' | 'ADMIN') {
    const before = filter;
    setFilter(next);
    setFilterProblem(false);
    try {
      await api('/account/preferences', { method: 'PATCH', body: { displayFilter: next } });
      router.refresh();
    } catch {
      setFilter(before);
      setMenuOpen(false);
      setFilterProblem(true);
    }
  }

  /** The person's own language (X-9): saved with the account, so it also applies on the next device. */
  async function switchLanguage(next: string) {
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

  const activeName = units.find((unit) => unit.id === activeUnit);
  const place = units.length === 1 ? units[0]?.shortName : (activeName?.shortName ?? (units.length > 1 ? tSystem('all-hotels') : ''));
  const count = (
    <span className="ms-auto rounded-full bg-black/40 px-2 py-0.5 text-xs font-medium text-fg-on-sidebar" aria-hidden>
      {due}
    </span>
  );

  return (
    <div className="flex min-h-dvh">
      <aside className="hidden w-64 shrink-0 flex-col overflow-y-auto bg-sidebar px-3 py-4 text-fg-on-sidebar md:sticky md:top-0 md:flex md:h-dvh">
        {/* LG-2: the hotel's own logo for dark backgrounds, else the group's. */}
        {/* eslint-disable-next-line @next/next/no-img-element -- the group's SVG, or the hotel's logo made into a picture by the portal */}
        <img
          src={logo?.dark ? `/api/v1/units/${logo.unitId}/logo?variant=dark&v=${logo.dark}` : '/brand/elisapart-logo-on-dark.svg'}
          alt="elisapart"
          width={140}
          height={42}
          data-logo-shown={logo?.dark ? 'hotel' : 'group'}
          className="mb-4 ms-2 h-10 w-auto max-w-52 self-start object-contain object-left"
        />
        <nav aria-label={t('main-navigation')} className="flex flex-1 flex-col gap-4">
          {sections.map(({ section, items }) => (
            <div key={section} className="flex flex-col gap-0.5">
              <p className="px-3 pb-1 text-xs tracking-wide text-fg-on-sidebar-muted">{tNav(section)}</p>
              {items.map((entry) => (
                <Link
                  key={entry.key}
                  href={entry.href}
                  aria-current={isActive(entry) ? 'page' : undefined}
                  className={cn(
                    'flex items-center gap-3 rounded-md px-3 py-2 text-sm hover:bg-white/10',
                    isActive(entry) && 'bg-primary font-medium text-fg-on-action hover:bg-primary',
                  )}
                >
                  <entry.Icon aria-hidden className="size-5 shrink-0" />
                  {tNav(entry.label as never)}
                  {entry.key === 'tasks' && due > 0 ? (
                    <>
                      {count}
                      <span className="sr-only">{t('tasks-due', { count: due })}</span>
                    </>
                  ) : null}
                  {entry.key === 'approvals' && waiting > 0 ? (
                    <>
                      <span className="ms-auto rounded-full bg-black/40 px-2 py-0.5 text-xs font-medium text-fg-on-sidebar" aria-hidden>
                        {waiting}
                      </span>
                      <span className="sr-only">{t('approvals-waiting', { count: waiting })}</span>
                    </>
                  ) : null}
                </Link>
              ))}
            </div>
          ))}
        </nav>
        {/* The person, and the way out. */}
        <div className="mt-4 flex items-center gap-3 rounded-md border border-white/15 px-3 py-2">
          <span
            aria-hidden
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary-subtle text-xs font-medium text-fg-brand"
          >
            {initials(overview.user.displayName)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm">{overview.user.displayName}</span>
            {place ? <span className="block truncate text-xs text-fg-on-sidebar-muted">{place}</span> : null}
          </span>
          <button type="button" onClick={signOut} title={tCommon('sign-out')} className="rounded-sm p-1.5 hover:bg-white/10">
            <LogOut aria-hidden className="size-4" />
            <span className="sr-only">{tCommon('sign-out')}</span>
          </button>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        {/* U-3: the view banner and the top bar stay in place while the page scrolls. */}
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
          <header className="flex h-16 items-center gap-2 border-b border-border bg-surface px-4 md:gap-3 md:px-8">
            {/* eslint-disable-next-line @next/next/no-img-element -- the phone has no sidebar to carry the logo; the hotel's own (LG-2) or the group's */}
            <img
              src={logo?.light ? `/api/v1/units/${logo.unitId}/logo?variant=light&v=${logo.light}` : '/brand/elisapart-logo.svg'}
              alt="elisapart"
              width={96}
              height={29}
              className="h-7 w-auto max-w-32 object-contain md:hidden"
            />
            {/* The hotel chip: only for people with several hotels (the page names the hotel otherwise). The
                browser's own dropdown in the shape of the design's chip, tinted for "all hotels". */}
            {units.length > 1 ? (
              <label className="min-w-0">
                <span className="sr-only">{t('switch-hotel')}</span>
                <select
                  value={activeUnit}
                  disabled={Boolean(view)}
                  onChange={(e) => switchUnit(e.target.value)}
                  className={cn(
                    'h-9 max-w-[11rem] truncate rounded-full border-0 py-0 ps-3 text-sm font-medium md:max-w-none',
                    activeUnit ? 'bg-muted text-fg' : 'bg-primary-subtle text-fg-brand',
                  )}
                >
                  <option value="">{tSystem('all-hotels')}</option>
                  {units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.shortName} · {unit.code}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {/* "New": only what the person may create. With one type the button starts it directly. */}
            {create.length === 1 && create[0] ? (
              <Link href={create[0].href} className={cn(buttonVariants({ size: 'small' }), 'md:h-10 md:px-4')}>
                <Plus aria-hidden />
                {tCommon('new')}
                <span className="sr-only">: {t(create[0].label as never)}</span>
              </Link>
            ) : create.length > 1 ? (
              <div className="relative" ref={createMenu}>
                <Button
                  size="small"
                  className="md:h-10 md:px-4"
                  aria-expanded={createOpen}
                  aria-controls="create-menu"
                  onClick={() => setCreateOpen((open) => !open)}
                >
                  <Plus aria-hidden />
                  {tCommon('new')}
                </Button>
                {createOpen ? (
                  <div
                    id="create-menu"
                    className="absolute start-0 z-10 mt-2 flex w-64 flex-col rounded-md border border-border bg-raised p-2 shadow-lg"
                  >
                    {create.map((type) => (
                      <Link key={type.key} href={type.href} className="rounded-sm px-3 py-2 text-sm hover:bg-muted">
                        {t(type.label as never)}
                      </Link>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
            <div className="ms-auto flex items-center gap-1 md:gap-2">
              {/* COM-06 (slice 2f, D-12): the search, always in reach (MGMT-20): a box on desktop, an icon on the phone.
                  U-3 exception: this search is not above a list; it sits in the top bar, which never scrolls away. */}
              {overview.search && !restricted ? (
                <>
                  <form
                    role="search"
                    className="hidden md:block"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const words = new FormData(event.currentTarget).get('q');
                      router.push(typeof words === 'string' && words.trim() ? `/search?q=${encodeURIComponent(words.trim())}` : '/search');
                    }}
                  >
                    <label className="relative block">
                      <span className="sr-only">{t('search-all')}</span>
                      <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" />
                      <input
                        name="q"
                        type="text"
                        inputMode="search"
                        enterKeyHint="search"
                        maxLength={200}
                        placeholder={t('search-placeholder')}
                        className="h-10 w-56 rounded-full border border-border-control bg-surface ps-9 pe-3 text-sm lg:w-72"
                      />
                    </label>
                  </form>
                  <Link
                    href="/search"
                    title={t('search')}
                    aria-current={pathname === '/search' ? 'page' : undefined}
                    className="flex size-10 items-center justify-center rounded-full text-fg hover:bg-muted md:hidden"
                  >
                    <Search aria-hidden className="size-5" />
                    <span className="sr-only">{t('search')}</span>
                  </Link>
                </>
              ) : null}
              {/* COM-07: the Info Board, always in reach (MGMT-20), on the phone too. */}
              {restricted ? null : (
                <Link
                  href="/inbox"
                  title={t('info-board')}
                  aria-current={pathname === '/inbox' ? 'page' : undefined}
                  className="relative flex size-10 items-center justify-center rounded-full text-fg hover:bg-muted"
                >
                  <Inbox aria-hidden className="size-5" />
                  <span className="sr-only">{unread > 0 ? t('info-board-unread', { count: unread }) : t('info-board')}</span>
                  {unread > 0 ? (
                    <span
                      aria-hidden
                      data-unread
                      className="absolute -end-0.5 -top-0.5 min-w-5 rounded-full bg-secondary px-1 text-center text-xs font-medium text-fg-on-brand"
                    >
                      {unread > 99 ? '99+' : unread}
                    </span>
                  ) : null}
                </Link>
              )}
              {/* My Tasks, always in reach (MGMT-20); on the phone the bottom bar carries it. */}
              {entries.some((entry) => entry.key === 'tasks') ? (
                <Link
                  href="/tasks"
                  title={tNav('tasks')}
                  className="relative hidden size-10 items-center justify-center rounded-full text-fg hover:bg-muted md:flex"
                >
                  <Check aria-hidden className="size-5" />
                  <span className="sr-only">{due > 0 ? t('tasks-due', { count: due }) : tNav('tasks')}</span>
                  {due > 0 ? (
                    <span
                      aria-hidden
                      className="absolute -end-0.5 -top-0.5 min-w-5 rounded-full bg-secondary px-1 text-center text-xs font-medium text-fg-on-brand"
                    >
                      {due}
                    </span>
                  ) : null}
                </Link>
              ) : null}
              {/* My Approvals, with what waits (AP-2); on the phone it is under "More". */}
              {entries.some((entry) => entry.key === 'approvals') ? (
                <Link
                  href="/approvals"
                  title={tNav('approvals')}
                  data-approvals-count={waiting}
                  className="relative hidden size-10 items-center justify-center rounded-full text-fg hover:bg-muted md:flex"
                >
                  <Stamp aria-hidden className="size-5" />
                  <span className="sr-only">{waiting > 0 ? t('approvals-waiting', { count: waiting }) : tNav('approvals')}</span>
                  {waiting > 0 ? (
                    <span
                      aria-hidden
                      className="absolute -end-0.5 -top-0.5 min-w-5 rounded-full bg-secondary px-1 text-center text-xs font-medium text-fg-on-brand"
                    >
                      {waiting > 99 ? '99+' : waiting}
                    </span>
                  ) : null}
                </Link>
              ) : null}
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
                    {view || restricted ? null : (
                      <Link
                        href="/account"
                        onClick={() => setMenuOpen(false)}
                        className="flex items-center gap-2 rounded-sm px-3 py-2 text-sm hover:bg-muted"
                      >
                        <UserRound aria-hidden className="size-4" />
                        <span className="flex flex-col">
                          {tAccount('my-profile')}
                          <span className="text-xs text-fg-muted">{t('my-profile-note')}</span>
                        </span>
                      </Link>
                    )}
                    {view || restricted ? null : (
                      <Link
                        href="/account/privacy"
                        onClick={() => setMenuOpen(false)}
                        className="flex items-center gap-2 rounded-sm px-3 py-2 text-sm hover:bg-muted"
                      >
                        <FileLock2 aria-hidden className="size-4" />
                        <span className="flex flex-col">
                          {tPrivacy('my-data-privacy')}
                          <span className="text-xs text-fg-muted">{t('my-data-note')}</span>
                        </span>
                      </Link>
                    )}
                    {view ? null : (
                      <Link
                        href="/account/security"
                        onClick={() => setMenuOpen(false)}
                        className="flex items-center gap-2 rounded-sm px-3 py-2 text-sm hover:bg-muted"
                      >
                        <ShieldCheck aria-hidden className="size-4" />
                        <span className="flex flex-col">
                          {tAuth('security')}
                          <span className="text-xs text-fg-muted">{t('passkeys-password-sessions')}</span>
                        </span>
                      </Link>
                    )}
                    {view || restricted ? null : (
                      <Link
                        href="/account/notifications"
                        onClick={() => setMenuOpen(false)}
                        className="flex items-center gap-2 rounded-sm px-3 py-2 text-sm hover:bg-muted"
                      >
                        <Bell aria-hidden className="size-4" />
                        <span className="flex flex-col">
                          {t('notifications')}
                          <span className="text-xs text-fg-muted">{t('notifications-note')}</span>
                        </span>
                      </Link>
                    )}
                    {mayFilter ? (
                      <MenuChoice label={t('display-filter')} Icon={Eye} note={t('display-filter-note')}>
                        {(['PERSONAL', 'ADMIN'] as const).map((value) => (
                          <button
                            key={value}
                            type="button"
                            aria-pressed={filter === value}
                            onClick={() => void switchFilter(value)}
                            className={segmentClass(filter === value)}
                          >
                            <span className="truncate">{t(value === 'PERSONAL' ? 'filter-personal' : 'filter-admin')}</span>
                          </button>
                        ))}
                      </MenuChoice>
                    ) : null}
                    {/* Each language under its own name. Not in a view: the language belongs to the person's own
                        account. Not for a session that must still add a passkey: it may change nothing yet. */}
                    {view || restricted ? null : (
                      <MenuChoice label={tAccount('language')} Icon={Languages}>
                        {languages.map(({ code }) => (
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
                    {view || restricted ? null : (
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
                    {mayReport && !view ? (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          openProblemReport();
                        }}
                        className="flex items-center gap-2 rounded-sm px-3 py-2 text-start text-sm hover:bg-muted"
                      >
                        <MessageSquareWarning aria-hidden className="size-4" />
                        {t('report-problem')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={signOut}
                      className="flex items-center gap-2 rounded-sm px-3 py-2 text-start text-sm text-status-danger-fg hover:bg-muted"
                    >
                      <LogOut aria-hidden className="size-4" />
                      {tCommon('sign-out')}
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          </header>
        </div>
        <OfflineBand />
        <AppRuntime />
        {/* The phone's bottom bar is fixed, so the page ends above it. */}
        <main className="flex-1 p-4 pb-24 md:p-8">
          {switchProblem ? <Alert tone="danger" title={t('hotel-switch-failed')} className="mb-4" /> : null}
          {languageProblem ? <Alert tone="danger" title={t('language-switch-failed')} className="mb-4" /> : null}
          {themeProblem ? <Alert tone="danger" title={t('theme-switch-failed')} className="mb-4" /> : null}
          {filterProblem ? <Alert tone="danger" title={t('filter-switch-failed')} className="mb-4" /> : null}
          {children}
        </main>
        {/* The phone's menu: the entries everyone uses most, and "More" for the rest. */}
        {entries.length > 0 ? (
          <nav
            aria-label={t('main-navigation')}
            className="fixed inset-x-0 bottom-0 z-20 flex bg-sidebar pb-[env(safe-area-inset-bottom)] text-fg-on-sidebar md:hidden"
          >
            {inBar.map((entry) => (
              <Link
                key={entry.key}
                href={entry.href}
                aria-current={isActive(entry) ? 'page' : undefined}
                className={cn(
                  'relative flex h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs',
                  isActive(entry) && 'bg-primary font-medium text-fg-on-action',
                )}
              >
                <entry.Icon aria-hidden className="size-5" />
                {tNav(entry.label as never)}
                {entry.key === 'tasks' && due > 0 ? (
                  <>
                    <span
                      aria-hidden
                      className="absolute end-[calc(50%-1.5rem)] top-1.5 min-w-4 rounded-full bg-secondary px-1 text-center text-[0.65rem] font-medium text-fg-on-brand"
                    >
                      {due}
                    </span>
                    <span className="sr-only">{t('tasks-due', { count: due })}</span>
                  </>
                ) : null}
              </Link>
            ))}
            {inMore.length > 0 ? (
              <button
                type="button"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen(true)}
                className={cn(
                  'flex h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs',
                  moreActive && 'bg-primary font-medium text-fg-on-action',
                )}
              >
                <Ellipsis aria-hidden className="size-5" />
                {tCommon('more')}
              </button>
            ) : null}
          </nav>
        ) : null}
        <BottomSheet
          open={moreOpen}
          onClose={() => setMoreOpen(false)}
          title={tCommon('more')}
          subtitle={[overview.user.displayName, place].filter(Boolean).join(' · ')}
          closeLabel={tCommon('close')}
        >
          {inMore.map(({ section, items }) => (
            <div key={section} className="flex flex-col gap-2">
              <p className="text-xs tracking-wide text-fg-muted">{tNav(section)}</p>
              {items.map((entry) => (
                <Link
                  key={entry.key}
                  href={entry.href}
                  aria-current={isActive(entry) ? 'page' : undefined}
                  className={cn(
                    'flex items-center gap-3 rounded-md border border-border px-4 py-3 text-sm hover:bg-muted',
                    isActive(entry) && 'border-primary font-medium',
                  )}
                >
                  <entry.Icon aria-hidden className="size-5 shrink-0 text-fg-muted" />
                  {tNav(entry.label as never)}
                  {entry.key === 'approvals' && waiting > 0 ? (
                    <>
                      <span aria-hidden className="ms-auto rounded-full bg-secondary px-2 py-0.5 text-xs font-medium text-fg-on-brand">
                        {waiting}
                      </span>
                      <span className="sr-only">{t('approvals-waiting', { count: waiting })}</span>
                    </>
                  ) : null}
                </Link>
              ))}
            </div>
          ))}
        </BottomSheet>
      </div>
      {report ? <ProblemReportDialog key={report.key} context={report} onClose={() => setReport(null)} /> : null}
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
function MenuChoice({ label, Icon, note, children }: { label: string; Icon: LucideIcon; note?: string; children: ReactNode[] }) {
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
      {note ? <p className="text-xs text-fg-muted">{note}</p> : null}
    </div>
  );
}
