// The shared screen rules in a real browser (AGENT.md §13): on a laptop the sidebar, the top bar, the
// filter row and the column headings stay in place while a long list scrolls (U-3); the pager changes the rows per page and
// keeps them in the address (U-2); the dropdown text never runs under its arrow (U-1); a row's arrow
// opens it (U-4). On a phone the pager is two full rows (U-2), and a list with no rows shows the shared
// empty block instead of bare column headings (U-6).
import { expect, test } from '@playwright/test';
import { fixtures, signIn } from './helpers';

test.describe('on a laptop', () => {
  test.use({ viewport: { width: 1280, height: 420 }, isMobile: false, hasTouch: false });

  test('sidebar, top bar and filters stay in place; the pager sets the rows per page', async ({ page }) => {
    const { admin } = fixtures();
    await signIn(page, admin.email);
    await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
    await page.goto('/settings/users');
    await expect(page.getByRole('heading', { name: 'Benutzer & Konten' })).toBeVisible();

    // U-2: on a list longer than the screen, the pager is in sight at the bottom before any scrolling.
    const longerThanScreen = await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight + 200);
    if (longerThanScreen) {
      const pagerBottom = await page.locator('[data-pager]').evaluate((e) => Math.round(e.getBoundingClientRect().bottom));
      expect(pagerBottom).toBeLessThanOrEqual(420);
    }

    await page.mouse.wheel(0, 2000);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    const top = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((e) => Math.round(e.getBoundingClientRect().top));
    expect(await top('header')).toBe(0);
    expect(await top('aside')).toBe(0);
    const headerHeight = await page.locator('header').evaluate((e) => Math.round(e.getBoundingClientRect().height));
    expect(await top('[data-list-toolbar]')).toBe(headerHeight);
    // The column headings stop right below the filter row while the table goes on under them.
    const toolbarHeight = await page.locator('[data-list-toolbar]').evaluate((e) => Math.round(e.getBoundingClientRect().height));
    const table = await page
      .locator('table')
      .first()
      .evaluate((e) => {
        const head = e.querySelector('thead')?.getBoundingClientRect();
        return {
          bottom: Math.round(e.getBoundingClientRect().bottom),
          headTop: Math.round(head?.top ?? -1),
          headHeight: Math.round(head?.height ?? 0),
        };
      });
    if (table.bottom > headerHeight + toolbarHeight + 2 * table.headHeight) expect(table.headTop).toBe(headerHeight + toolbarHeight);

    // U-1: the arrow has room of its own on every dropdown.
    const padding = await page
      .locator('[data-list-toolbar] select')
      .first()
      .evaluate((e) => Number.parseFloat(getComputedStyle(e).paddingInlineEnd));
    expect(padding).toBeGreaterThanOrEqual(32);

    // U-2: rows per page goes into the address and back to page 1.
    await page.getByLabel('Zeilen pro Seite').selectOption('10');
    await page.waitForURL(/limit=10/);
    await expect(page.getByLabel('Zeilen pro Seite')).toHaveValue('10');
    await expect(page.getByText(/^1–\d+ von \d+$/)).toBeVisible();

    // U-4: the arrow at the end of a row opens the record, like the name does.
    await page.locator('table tbody tr').first().locator('td').last().click();
    await page.waitForURL(/\/settings\/users\/[0-9a-f-]+\/rights/);
  });

  test('a search with no match shows the empty block with a way back, and no column headings', async ({ page }) => {
    const { admin } = fixtures();
    await signIn(page, admin.email);
    await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
    await page.goto('/settings/users?q=zzzz-niemand');
    const empty = page.locator('[data-list-empty]');
    await expect(empty.getByText('Keine Konten gefunden.')).toBeVisible();
    await expect(page.locator('thead')).toBeHidden();
    await expect(page.locator('[data-pager]')).toHaveCount(0);
    await empty.getByRole('button', { name: 'Filter zurücksetzen' }).click();
    await page.waitForURL((url) => !url.searchParams.has('q'));
    await expect(page.getByRole('searchbox')).toHaveValue('');
    await expect(page.locator('table tbody tr').first()).toBeVisible();
    await expect(empty).toHaveCount(0);
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 700 } });

  test('the pager is two full rows: range and rows per page, then the steps from edge to edge', async ({ page }) => {
    const { admin } = fixtures();
    await signIn(page, admin.email);
    await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
    await page.goto('/settings/users');
    const pager = page.locator('[data-pager]');
    await pager.scrollIntoViewIfNeeded();
    const box = (locator: ReturnType<typeof page.locator>) =>
      locator.evaluate((e) => {
        const r = e.getBoundingClientRect();
        return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top) };
      });
    const inner = await pager.evaluate((e) => {
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return {
        left: Math.round(r.left + Number.parseFloat(s.paddingLeft)),
        right: Math.round(r.right - Number.parseFloat(s.paddingRight)),
      };
    });
    const range = await box(pager.getByText(/^1–\d+ von \d+$/));
    const size = await box(pager.getByLabel('Zeilen pro Seite'));
    const first = await box(pager.getByLabel('Erste Seite'));
    const last = await box(pager.getByLabel('Letzte Seite'));
    // Row one: the range at the start, the rows per page at the end.
    expect(range.left).toBe(inner.left);
    expect(size.right).toBe(inner.right);
    // Row two: the steps run from one edge to the other, below row one.
    expect(first.left).toBe(inner.left);
    expect(last.right).toBe(inner.right);
    expect(first.top).toBeGreaterThan(range.top);
    expect(last.top).toBe(first.top);
    // Nothing runs off the screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
});
