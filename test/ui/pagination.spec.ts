import { expect, test, type Page } from '@playwright/test';

const stage = '[data-qn="stage"]';
const excerpt = '[data-qn="excerpt"]';
const visibleGlyphs = (text: string): string => text.replace(/[\s\u200b]/gu, '');

async function saveSettings(page: Page): Promise<void> {
  // A dialog's close event applies settings asynchronously after the Save click.
  // Wait for that real config/status exchange before sending reading input.
  const applied = page.evaluate(() => new Promise<void>(resolve => {
    let configured = false;
    const receive = (event: MessageEvent): void => {
      if (event.data?.type === 'config') configured = true;
      else if (configured && event.data?.type === 'status') {
        window.removeEventListener('message', receive);
        resolve();
      }
    };
    window.addEventListener('message', receive);
  }));
  await page.locator('#preview-settings button[value="save"]').click();
  await applied;
}

async function loadFixture(page: Page, text: string, lines: number, style: 'plain' | 'comment'): Promise<void> {
  await page.goto('/');
  await page.locator('[data-qn="menu-toggle"]').click();
  await page.locator('[data-qn="source"]').click();
  await page.locator('#preview-file').setInputFiles({ name: 'paragraph-regression.txt', mimeType: 'text/plain', buffer: Buffer.from(text) });
  await expect(page.locator('#preview-source')).not.toBeVisible();
  await page.locator('[data-qn="menu-toggle"]').click();
  await page.locator('[data-qn="settings"]').click();
  await page.locator('#preview-mode').selectOption('toggle');
  await page.locator('#preview-mouse-input').selectOption('none');
  await page.locator('#preview-text-style').selectOption(style);
  await page.locator('#preview-line-count').selectOption(String(lines));
  await page.locator('#preview-auto-hide').fill('30');
  await saveSettings(page);
  await page.keyboard.press('Alt+q');
  await expect(page.locator(stage)).toBeFocused();
  await page.keyboard.press('Space');
}

async function currentGlyphs(page: Page): Promise<string> {
  await expect(page.locator(excerpt)).toBeVisible();
  const text = await page.locator(excerpt).textContent() ?? '';
  const glyphs = visibleGlyphs(text);
  expect(glyphs, `A displayed page must contain a visible glyph, not ${JSON.stringify(text)}`).not.toBe('');
  return glyphs;
}

async function checkBothDirections(page: Page): Promise<void> {
  let forward = '';
  let current = '';
  for (let count = 0; count < 30; count++) {
    current = await currentGlyphs(page);
    forward += current;
    if (current.endsWith('B')) break;
    await page.keyboard.press('ArrowRight');
  }
  expect(forward).toBe('AB');
  let backward = current;
  for (let count = 0; !backward.startsWith('A') && count < 30; count++) {
    await page.keyboard.press('ArrowLeft');
    backward = await currentGlyphs(page) + backward;
  }
  expect(backward).toBe('AB');
}

for (const style of ['plain', 'comment'] as const) {
  test(`${style}, 1 line: a long zero-width-space gap never becomes a visually blank page`, async ({ page }) => {
    await loadFixture(page, 'A' + '\u200b'.repeat(10000) + 'B', 1, style);
    await checkBothDirections(page);
  });
  for (const lines of [1, 2]) {
    test(`${style}, ${lines} line: paragraph separators never become blank forward or backward pages`, async ({ page }) => {
      await loadFixture(page, lines === 1 ? 'A\n\nB' : 'A\n\n\n\nB', lines, style);
      await checkBothDirections(page);
    });
    test(`${style}, ${lines} line: a long ideographic-space gap never becomes a blank page`, async ({ page }) => {
      await loadFixture(page, 'A' + '\u3000'.repeat(2000) + 'B', lines, style);
      await checkBothDirections(page);
    });
  }
}

const progress = '[data-qn="progress"]';
async function completeProgress(page: Page): Promise<{ current: number; total: number }> {
  let value: { current: number; total: number } | undefined;
  await expect.poll(async () => {
    const match = (await page.locator(progress).innerText()).match(/^(\d+) \/ (\d+)$/);
    if (match) value = { current: Number(match[1]), total: Number(match[2]) };
    return value !== undefined;
  }).toBe(true);
  return value!;
}
async function expectPage(page: Page, current: number, total: number, glyphs?: string): Promise<string> {
  await expect(page.locator(progress)).toHaveText(`${current} / ${total}`);
  await expect(page.locator(excerpt)).toBeVisible();
  if (glyphs !== undefined) await expect.poll(async () => visibleGlyphs(await page.locator(excerpt).textContent() ?? '')).toBe(glyphs);
  return await page.locator(excerpt).textContent() ?? '';
}
async function applySettings(page: Page, changes: { fontSize?: string; lines?: string; style?: 'plain' | 'comment' }): Promise<void> {
  await page.locator('[data-qn="menu-toggle"]').click();
  await page.locator('[data-qn="settings"]').click();
  if (changes.fontSize !== undefined) await page.locator('#preview-font-size').fill(changes.fontSize);
  if (changes.lines !== undefined) await page.locator('#preview-line-count').selectOption(changes.lines);
  if (changes.style !== undefined) await page.locator('#preview-text-style').selectOption(changes.style);
  await saveSettings(page);
  await expect(page.locator(excerpt)).toBeHidden();
  await page.keyboard.press('Alt+q');
  await page.keyboard.press('Space');
}

for (const style of ['plain', 'comment'] as const) {
  test(`${style}: exact file page numbers, reversible pages and covered/session position`, async ({ page }) => {
    await loadFixture(page, 'Alpha\nBravo\nCharlie\nDelta\nEcho\nFoxtrot\nGolf\nHotel', 1, style);
    const first = await expectPage(page, 1, 8, 'Alpha');
    await page.keyboard.press('ArrowRight');
    const second = await expectPage(page, 2, 8, 'Bravo');
    await page.keyboard.press('ArrowRight');
    await expectPage(page, 3, 8, 'Charlie');
    await page.keyboard.press('ArrowLeft');
    expect(await expectPage(page, 2, 8, 'Bravo')).toBe(second);
    await page.keyboard.press('ArrowLeft');
    expect(await expectPage(page, 1, 8, 'Alpha')).toBe(first);
    await page.keyboard.press('ArrowRight');
    expect(await expectPage(page, 2, 8, 'Bravo')).toBe(second);

    await page.keyboard.press('Space');
    await expect(page.locator(excerpt)).toBeHidden();
    await expect(page.locator(progress)).toHaveText('2 / 8');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator(progress)).toHaveText('2 / 8');
    await page.keyboard.press('Space');
    expect(await expectPage(page, 2, 8, 'Bravo')).toBe(second);

    await page.keyboard.press('Escape');
    await expect(page.locator('#preview-reader-host')).toBeHidden();
    await page.keyboard.press('Alt+q');
    await expect(page.locator(excerpt)).toBeHidden();
    await expect(page.locator(progress)).toHaveText('2 / 8');
    await page.keyboard.press('Space');
    expect(await expectPage(page, 2, 8, 'Bravo')).toBe(second);
  });
}

async function verifyAllPages(page: Page, source: string): Promise<number> {
  let { current, total } = await completeProgress(page);
  expect(current).toBeGreaterThan(0);
  expect(current).toBeLessThanOrEqual(total);
  for (; current > 1; current--) {
    await page.keyboard.press('ArrowLeft');
    await expectPage(page, current - 1, total);
  }
  let rebuilt = '';
  const pages: string[] = [];
  for (let number = 1; number <= total; number++) {
    const text = await expectPage(page, number, total);
    const glyphs = visibleGlyphs(text);
    expect(glyphs).not.toBe('');
    pages.push(text); rebuilt += glyphs;
    if (number < total) await page.keyboard.press('ArrowRight');
  }
  expect(pages).toHaveLength(total);
  expect(rebuilt).toBe(visibleGlyphs(source));
  return total;
}

function expectContainsOldAnchor(source: string, oldText: string, newText: string): void {
  const oldOffset = source.indexOf(visibleGlyphs(oldText)[0]);
  const newOffset = source.indexOf(visibleGlyphs(newText)[0]);
  expect(oldOffset).toBeGreaterThanOrEqual(0);
  expect(newOffset).toBeLessThanOrEqual(oldOffset);
  expect(newOffset + visibleGlyphs(newText).length).toBeGreaterThan(oldOffset);
}

test('font, width, line count and comment changes rebuild exact totals around the saved text without skipping glyphs', async ({ page }) => {
  test.setTimeout(45000);
  // Unique visible glyphs make the previously displayed position unambiguous.
  const source = Array.from({ length: 420 }, (_, index) => String.fromCharCode(0x4e00 + index)).join('');
  await loadFixture(page, source, 1, 'plain');
  let value = await completeProgress(page);
  expect(value.total).toBeGreaterThan(3);
  await page.keyboard.press('ArrowRight'); await expectPage(page, 2, value.total);
  await page.keyboard.press('ArrowRight');
  let oldText = await expectPage(page, 3, value.total);
  let previousTotal = value.total;

  await applySettings(page, { fontSize: '20' });
  value = await completeProgress(page);
  let newText = await expectPage(page, value.current, value.total);
  expectContainsOldAnchor(source, oldText, newText);
  expect(value.total).toBeGreaterThan(previousTotal);
  previousTotal = await verifyAllPages(page, source);
  oldText = await page.locator(excerpt).textContent() ?? '';

  await page.setViewportSize({ width: 720, height: 900 });
  await expect(page.locator(excerpt)).toBeHidden();
  await page.keyboard.press('Alt+q'); await page.keyboard.press('Space');
  value = await completeProgress(page);
  newText = await expectPage(page, value.current, value.total);
  expectContainsOldAnchor(source, oldText, newText);
  expect(value.total).toBeGreaterThan(previousTotal);
  previousTotal = await verifyAllPages(page, source);
  oldText = await page.locator(excerpt).textContent() ?? '';

  await applySettings(page, { lines: '2' });
  value = await completeProgress(page);
  newText = await expectPage(page, value.current, value.total);
  expectContainsOldAnchor(source, oldText, newText);
  expect(value.total).toBeLessThan(previousTotal);
  previousTotal = await verifyAllPages(page, source);
  oldText = await page.locator(excerpt).textContent() ?? '';

  await applySettings(page, { style: 'comment' });
  value = await completeProgress(page);
  newText = await expectPage(page, value.current, value.total);
  expectContainsOldAnchor(source, oldText, newText);
  expect(value.total).toBeGreaterThanOrEqual(previousTotal);
  await expect(page.locator('#quiet-notes-reader')).toHaveAttribute('data-text-style', 'comment');
  await verifyAllPages(page, source);
});

