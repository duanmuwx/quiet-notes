import { expect, test, type Page } from '@playwright/test';

const stage = '[data-qn="stage"]';
const excerpt = '[data-qn="excerpt"]';
async function menu(page: Page, action: 'source' | 'settings' | 'help'): Promise<void> {
  await page.locator('[data-qn="menu-toggle"]').click();
  await page.locator(`[data-qn="${action}"]`).click();
}
async function toggleKeyboardConfig(page: Page): Promise<void> {
  await menu(page, 'settings');
  await page.locator('#preview-mode').selectOption('toggle');
  await page.locator('#preview-mouse-input').selectOption('none');
  await page.locator('#preview-text-style').selectOption('comment');
  await page.locator('#preview-auto-hide').fill('8');
  await page.locator('#preview-settings button[value="save"]').click();
  await expect(page.locator(excerpt)).toBeHidden();
  await page.keyboard.press('Alt+q');
  await expect(page.locator(stage)).toBeFocused();
}

test('actual preview starts covered with displayed code context and explicit focus', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.preview-version')).toContainText('0.2');
  await expect(page.locator(excerpt)).toBeHidden();
  const code = await page.locator('.preview-code').innerText();
  const context = (await page.locator('[data-qn="context-code"]').innerText()).split('\n');
  expect(context.join('\n').trim()).not.toBe('');
  for (const line of context) expect(code).toContain(line);
  await expect(page.locator('[data-qn="status"]')).toContainText('text-utils.ts');
  const contextRow = await page.locator('[data-qn="status"]').innerText();
  expect(contextRow.match(/text-utils\.ts/g)).toHaveLength(1);
  await expect(page.locator('[data-qn="status"]')).toHaveText('text-utils.ts · typescript · Ln 7');
  await expect(page.locator('#quiet-notes-reader')).not.toContainText('按住预览');
  await page.keyboard.press('Alt+q');
  await expect(page.locator(stage)).toBeFocused();
  await expect(page.locator(excerpt)).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.locator('#preview-reader-host')).toBeHidden();
  await expect(page.locator('.preview-editor')).toBeFocused();
  await page.keyboard.press('Alt+q');
  await expect(page.locator(stage)).toBeFocused();
  await expect(page.locator(excerpt)).toBeHidden();
});

test('actual file buffer commits measured windows, freezes while covered, and obeys settings', async ({ page }) => {
  await page.goto('/');
  const text = Array.from({ length: 500 }, (_, index) => `段${String(index).padStart(4, '0')}甲👩‍💻e\u0301\n`).join('');
  await menu(page, 'source');
  await page.locator('#preview-file').setInputFiles({ name: 'private-test.txt', mimeType: 'text/plain', buffer: Buffer.from(text) });
  await expect(page.locator('#preview-source')).not.toBeVisible();
  await expect(page.locator(excerpt)).toBeHidden();
  await toggleKeyboardConfig(page);
  await expect(page.locator('#quiet-notes-reader')).toHaveAttribute('data-text-style', 'comment');
  await expect(page.locator('[data-qn="hold"]')).toBeHidden();
  await page.locator(stage).click();
  await expect(page.locator(excerpt)).toBeHidden();
  await page.keyboard.press('Space');
  await expect(page.locator(excerpt)).toBeVisible();
  const first = await page.locator(excerpt).innerText();
  expect(first.length).toBeGreaterThan(0);
  expect(text.startsWith(first)).toBe(true);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator(excerpt)).not.toHaveText(first);
  const second = await page.locator(excerpt).innerText();
  expect(text.slice(first.length).startsWith(second)).toBe(true);
  await page.keyboard.press('Space');
  await expect(page.locator(excerpt)).toBeHidden();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  await expect(page.locator(excerpt)).toHaveText(second);
  await page.keyboard.press('ArrowLeft');
  const backwards = await page.locator(excerpt).innerText();
  expect(first.endsWith(backwards)).toBe(true);
  await menu(page, 'settings');
  await expect(page.locator(excerpt)).toBeHidden();
  await page.locator('#preview-line-count').selectOption('1');
  await page.locator('#preview-font-size').fill('18');
  await page.locator('#preview-auto-hide').fill('2');
  await page.locator('#preview-settings button[value="save"]').click();
  await expect(page.locator(excerpt)).toBeHidden();
  await page.keyboard.press('Alt+q');
  await page.keyboard.press('Space');
  await expect(page.locator(excerpt)).toBeVisible();
  await expect(page.locator(excerpt)).toBeHidden({ timeout: 3500 });
});

test('explicit help covers content and source loading never reopens a closed panel', async ({ page }) => {
  await page.goto('/');
  await toggleKeyboardConfig(page);
  await page.keyboard.press('Space');
  await expect(page.locator(excerpt)).toBeVisible();
  page.once('dialog', async dialog => { expect(dialog.message()).toContain('Alt + Q'); await dialog.accept(); });
  await menu(page, 'help');
  await expect(page.locator(excerpt)).toBeHidden();
  await menu(page, 'source');
  await page.evaluate(() => {
    const original = File.prototype.text;
    File.prototype.text = function () {
      return new Promise<string>(resolve => {
        (window as any).finishPreviewFile = () => { void original.call(this).then(resolve); };
      });
    };
  });
  await page.locator('#preview-file').setInputFiles({ name: 'delayed.txt', mimeType: 'text/plain', buffer: Buffer.from('延迟载入的正文。') });
  await page.locator('#preview-source button[value="cancel"]').click();
  await page.keyboard.press('Alt+q');
  await page.keyboard.press('Escape');
  await page.evaluate(() => (window as any).finishPreviewFile());
  await expect(page.locator('#preview-reader-host')).toBeHidden();
  await expect(page.locator('.preview-editor')).toBeFocused();
  await page.keyboard.press('Alt+q');
  await expect(page.locator(excerpt)).toBeHidden();
  await page.keyboard.press('Space');
  await expect(page.locator(excerpt)).toHaveText('延迟载入的正文。');
});
