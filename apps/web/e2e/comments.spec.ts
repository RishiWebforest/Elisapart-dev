// Slice 2d part 2 in a real browser (phone viewport): comments on a task (COM-15). The admin mentions
// the employee with a photo and corrects the text within the window; the employee gets the message,
// opens the task's comments from it, answers and withdraws the answer.
import { expect, test, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { v7 } from 'uuid';
import { dayFromToday, fixtures, shot, signIn } from './helpers';

const origin = (page: Page) => ({ origin: new URL(page.url()).origin });
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(2048)]);

test('a comment with a mention and a photo, edited in its window; the person mentioned answers and withdraws', async ({
  page,
  browser,
}) => {
  const { admin, hotel, employee } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const id = v7();
  const title = `Duschköpfe Haus 3 ${Date.now().toString(36).slice(-5)}`;
  const made = await page.request.put(`/api/v1/tasks/${id}`, {
    data: {
      unitId: hotel,
      title,
      description: null,
      assigneeUserId: employee.id,
      dueOn: dayFromToday(3),
      dueTime: null,
      reviewRequired: false,
    },
    headers: origin(page),
  });
  expect(made.status()).toBe(201);

  await page.goto(`/tasks/${id}`);
  await page.getByRole('button', { name: 'Kommentare (0)' }).click();
  const panel = page.getByRole('dialog', { name: 'Kommentare' });
  await expect(panel.getByText('Noch keine Kommentare')).toBeVisible();
  const first = employee.name.split(' ')[0] ?? employee.name;
  await panel.getByLabel('Kommentar', { exact: true }).fill(`@${first.slice(0, 3)}`);
  await panel.getByRole('button', { name: employee.name }).click();
  await panel.getByLabel('Kommentar', { exact: true }).pressSequentially('bitte die Duschköpfe prüfen');
  await panel.locator('[data-comment-files]').setInputFiles([{ name: 'dusche.jpg', mimeType: 'image/jpeg', buffer: jpeg() }]);
  await panel.getByLabel('Kategorie').last().selectOption({ label: 'Frage' });
  await shot(page, 'com15-mention');
  await panel.getByRole('button', { name: 'Senden' }).click();
  const comment = panel.locator('[data-comment]').first();
  await expect(comment).toContainText(`@${employee.name} bitte die Duschköpfe prüfen`);
  await expect(comment).toContainText('Frage');
  await expect(comment.getByRole('button', { name: '1 Anhang' })).toBeVisible();
  // Within the window the author corrects the text.
  await comment.getByRole('button', { name: /Bearbeiten · noch \d+ min/ }).click();
  await comment.getByLabel('Kommentar').fill(`@${employee.name} bitte alle Duschköpfe in Haus 3 prüfen`);
  await comment.getByRole('button', { name: 'Speichern' }).click();
  await expect(panel.locator('[data-comment]').first()).toContainText('bearbeitet');
  await shot(page, 'com15');

  // The employee: the message, the task's comments, an answer, withdrawn again.
  const other = await browser.newContext({ locale: 'de-DE', viewport: page.viewportSize() ?? undefined });
  const mine = await other.newPage();
  await signIn(mine, employee.email);
  await expect(mine.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await mine.goto('/inbox');
  // The worker writes the message.
  const message = mine.locator('[data-message]').filter({ hasText: 'hat dich erwähnt' }).first();
  await expect(async () => {
    await mine.reload();
    await expect(message).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await expect(message).not.toContainText('Duschköpfe in Haus 3');
  await message.click();
  const theirs = mine.getByRole('dialog', { name: 'Kommentare' });
  await expect(theirs).toContainText('bitte alle Duschköpfe in Haus 3 prüfen');
  await theirs.getByLabel('Kommentar', { exact: true }).fill('Mache ich morgen früh.');
  await theirs.getByRole('button', { name: 'Senden' }).click();
  const answer = theirs.locator('[data-comment]').filter({ hasText: 'Mache ich morgen früh.' });
  await expect(answer).toBeVisible();
  await answer.getByRole('button', { name: 'Zurückziehen' }).click();
  await mine.getByRole('dialog', { name: 'Kommentar zurückziehen?' }).getByRole('button', { name: 'Zurückziehen' }).click();
  await expect(theirs.locator('[data-comment="withdrawn"]')).toContainText('Zurückgezogen am');
  await expect(theirs).not.toContainText('Mache ich morgen früh.');
  await shot(mine, 'com15-withdrawn');
  await other.close();
});
