// COM-07 Info Board in a real browser (slice 2b part 1): a task given to the employee reaches their
// Info Board through the worker, with the count in the top bar; opening it leads to the task and marks
// it read; "Mark all as read" clears the rest.
import { expect, test, type Page } from '@playwright/test';
import { v7 } from 'uuid';
import { dayFromToday, fixtures, shot, signIn } from './helpers';

async function giveTask(page: Page, hotel: string, assignee: string, title: string): Promise<string> {
  const id = v7();
  const response = await page.request.put(`/api/v1/tasks/${id}`, {
    data: {
      unitId: hotel,
      title,
      description: null,
      assigneeUserId: assignee,
      dueOn: dayFromToday(3),
      dueTime: null,
      reviewRequired: false,
    },
    headers: { origin: new URL(page.url()).origin },
  });
  expect(response.status()).toBe(201);
  return id;
}

test('a task given to the employee appears on their Info Board, opens the task and is read', async ({ page, browser }) => {
  const { admin, employee, hotel } = fixtures();
  const stamp = Date.now().toString(36).slice(-5);
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const first = `Kühlschrank prüfen ${stamp}`;
  const second = `Minibar auffüllen ${stamp}`;
  const id = await giveTask(page, hotel, employee.id, first);
  await giveTask(page, hotel, employee.id, second);
  // The one who gave the tasks gets nothing about them.
  await page.goto('/inbox');
  await expect(page.getByRole('heading', { level: 1, name: 'Info Board' })).toBeVisible();
  await expect(page.getByText(`Neue Aufgabe: ${first}`)).toHaveCount(0);

  const other = await browser.newContext({ locale: 'de-DE', viewport: { width: 390, height: 844 } });
  const mine = await other.newPage();
  await signIn(mine, employee.email);
  await expect(mine.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  // The worker writes the messages a moment after the change: the count shows once it has.
  const icon = mine.getByRole('link', { name: /ungelesene Mitteilung|Info Board/ });
  await expect(async () => {
    await mine.reload();
    await expect(mine.locator('[data-unread]')).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await icon.click();
  await expect(mine.getByRole('heading', { level: 1, name: 'Info Board' })).toBeVisible();
  // Both messages are written by the worker one after the other.
  await expect(async () => {
    await mine.reload();
    await expect(mine.locator('[data-message]').filter({ hasText: second })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  const message = mine.locator('[data-message]').filter({ hasText: `Neue Aufgabe: ${first}` });
  await expect(message).toContainText('Heute');
  await expect(message).toContainText('Aufgaben');
  await expect(mine.locator('[data-message]').filter({ hasText: `Neue Aufgabe: ${second}` })).toBeVisible();
  await shot(mine, 'com07');
  await message.click();
  await expect(mine).toHaveURL(new RegExp(`/tasks/${id}$`));
  await expect(mine.getByRole('heading', { name: first })).toBeVisible();
  // Back on the board: read, the other still unread; then all read.
  await mine.goto('/inbox');
  await expect(mine.locator('[data-message]').filter({ hasText: first }).getByText('ungelesen')).toHaveCount(0);
  await expect(mine.locator('[data-message]').filter({ hasText: second }).getByText('ungelesen')).toHaveCount(1);
  await mine.getByRole('button', { name: 'Alle als gelesen markieren' }).click();
  await expect(mine.getByText('Alles gelesen')).toBeVisible();
  await expect(mine.locator('[data-unread]')).toHaveCount(0);
  await other.close();
});
