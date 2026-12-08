import { test, expect, Page, Frame } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';

test.use({ launchOptions: { executablePath: process.env.QUIET_NOTES_CHROMIUM } });

const config = { mode: 'hold', lines: 2, fontSize: 14, autoHideSeconds: 8, mouseInput: 'area', textStyle: 'plain' };
const code = () => buildSync({ entryPoints: ['src/webview.ts'], bundle: true, write: false, platform: 'browser', target: 'es2022' }).outputFiles[0].text;
async function mount(page: Page | Frame, overrides = {}) {
  await page.setContent(`<style>body{margin:0;width:320px}${readFileSync('media/reader.css', 'utf8')}</style>${readFileSync('media/reader.html', 'utf8')}<button id="outside">Editor</button>`);
  await page.evaluate(cfg => {
    (window as any).__messages = [];
    (window as any).acquireVsCodeApi = () => ({ postMessage(message: any) {
      (window as any).__messages.push(message);
      if (message.type === 'ready') queueMicrotask(() => {
        for (const data of [{ type: 'config', config: cfg }, { type: 'context', context: { label: 'typescript', lines: ['const count = 2;', 'return count;'] } }, { type: 'status', loaded: true, documentId: 7, message: 'typescript' }]) window.dispatchEvent(new MessageEvent('message', { data }));
      });
    } });
  }, { ...config, ...overrides });
  await page.addScriptTag({ content: code() });
  await page.waitForTimeout(50);
}
async function messages(page: Page | Frame, type: string) { return page.evaluate(type => (window as any).__messages.filter((m: any) => m.type === type), type); }
async function send(page: Page | Frame, data: object) { await page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data); }
async function answer(page: Page | Frame, text = '雨停后，沿着街道慢慢走。', extra = {}) {
  const requests = await page.evaluate(() => (window as any).__messages.filter((m: any) => m.type === 'reveal' || m.type === 'move'));
  const request = requests.at(-1);
  await send(page, { type: 'excerpt', instanceId: request.instanceId, documentId: 7, requestId: request.requestId, layoutKey: request.layoutKey, windowId: request.requestId, start: 10, end: 10 + Array.from(text).length, total: 1000, align: 'start', atStart: false, atEnd: false, text, ...extra });
}
const stage = (page: Page | Frame) => page.locator('[data-qn="stage"]');
const excerpt = (page: Page | Frame) => page.locator('[data-qn="excerpt"]');

test('ordinary surface shows real code and only overflow; area hold erases DOM on release', async ({ page }) => {
  await mount(page);
  await expect(page.locator('[data-qn="context-code"]')).toContainText('const count');
  await expect(page.locator('[data-qn="hold"]')).toBeHidden();
  await stage(page).hover(); await expect(excerpt(page)).toHaveText('');
  await page.mouse.down(); await answer(page); await expect(excerpt(page)).toContainText('雨停');
  await page.mouse.up(); await expect(excerpt(page)).toHaveText('');
  expect(await page.evaluate(() => document.body.textContent?.includes('雨停'))).toBe(false);
  expect((await messages(page, 'ready'))[0].instanceId).toBeTruthy();
  expect((await messages(page, 'accepted'))[0]).toMatchObject({ documentId: 7, start: 10 });
});

test('Space belongs to stage and menu buttons retain native activation', async ({ page }) => {
  await mount(page);
  await stage(page).focus(); await page.keyboard.down('Space'); await answer(page);
  await expect(excerpt(page)).not.toHaveText(''); await page.keyboard.up('Space');
  await page.locator('[data-qn="menu-toggle"]').focus(); await page.keyboard.press('Space');
  await expect(page.locator('[data-qn="source"]')).toBeVisible();
  const count = (await messages(page, 'reveal')).length;
  await page.locator('[data-qn="source"]').focus(); await page.keyboard.press('Space');
  expect(await messages(page, 'source')).toHaveLength(1);
  expect(await messages(page, 'reveal')).toHaveLength(count);
});

test('menu Escape returns stage without hiding Notes; stage Escape requests hide', async ({ page }) => {
  await mount(page);
  await page.locator('[data-qn="menu-toggle"]').click(); await page.keyboard.press('Escape');
  await expect(stage(page)).toBeFocused(); expect(await messages(page, 'hide')).toHaveLength(0);
  await page.keyboard.press('Escape'); expect(await messages(page, 'hide')).toHaveLength(1);
});

test('hidden arrows do nothing, repeat and concurrent navigation are dropped', async ({ page }) => {
  await mount(page); await stage(page).focus(); await page.keyboard.press('ArrowRight');
  expect(await messages(page, 'move')).toHaveLength(0);
  await page.keyboard.down('Space'); await answer(page);
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  expect(await messages(page, 'move')).toHaveLength(1);
  await answer(page, '下一段。');
  await stage(page).dispatchEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', repeat: true });
  expect(await messages(page, 'move')).toHaveLength(1);
  await page.keyboard.up('Space');
});

test('wheel burst moves once until 150ms quiet and never queues an in-flight move', async ({ page }) => {
  await mount(page); await page.clock.install(); await page.clock.pauseAt(new Date(Date.now() + 1000)); await stage(page).focus(); await page.keyboard.down('Space'); await answer(page);
  for (let i = 0; i < 4; i++) await stage(page).dispatchEvent('wheel', { deltaY: 30 });
  expect(await messages(page, 'move')).toHaveLength(1);
  await answer(page, '第二段。'); await stage(page).dispatchEvent('wheel', { deltaY: 30 });
  expect(await messages(page, 'move')).toHaveLength(1);
  await page.clock.fastForward(180); await stage(page).dispatchEvent('wheel', { deltaY: -30 });
  expect(await messages(page, 'move')).toHaveLength(2);
  await page.keyboard.up('Space');
});

test('foreign instance, old document, duplicate and released replies cannot render or commit', async ({ page }) => {
  await mount(page); await stage(page).focus(); await page.keyboard.down('Space');
  await answer(page, 'wrong', { instanceId: 'foreign' }); await answer(page, 'wrong', { documentId: 6 });
  await expect(excerpt(page)).toHaveText(''); expect(await messages(page, 'accepted')).toHaveLength(0);
  await answer(page, '正确。'); await answer(page, '重复。'); await expect(excerpt(page)).toHaveText('正确。');
  expect(await messages(page, 'accepted')).toHaveLength(1);
  await page.keyboard.up('Space'); await answer(page, '迟到。'); await expect(excerpt(page)).toHaveText('');
});

test('loading preserves stage focus and async completion never steals editor focus', async ({ page }) => {
  await mount(page); await stage(page).focus();
  await send(page, { type: 'status', loaded: false, busy: true, documentId: 8, message: 'loading' });
  await expect(stage(page)).toBeFocused(); await expect(stage(page)).toBeEnabled();
  await page.locator('#outside').focus();
  await send(page, { type: 'status', loaded: true, documentId: 8, message: 'ready' });
  await expect(page.locator('#outside')).toBeFocused(); await expect(excerpt(page)).toHaveText('');
  await send(page, { type: 'focus' }); await expect(stage(page)).toBeFocused();
});

test('mouse none still focuses stage, icon mode reveals only from icon', async ({ page }) => {
  await mount(page, { mouseInput: 'none' }); await stage(page).click(); await expect(stage(page)).toBeFocused();
  expect(await messages(page, 'reveal')).toHaveLength(0);
  await send(page, { type: 'config', config: { ...config, mouseInput: 'icon' } });
  await expect(page.locator('[data-qn="hold"]')).toBeVisible();
  await stage(page).click(); expect(await messages(page, 'reveal')).toHaveLength(0);
  await page.locator('[data-qn="hold"]').hover(); await page.mouse.down(); await answer(page);
  await expect(excerpt(page)).not.toHaveText(''); await page.mouse.up(); await expect(excerpt(page)).toHaveText('');
});

test('canonical rendering rejects overflow instead of trimming a page and accepts complete grapheme ranges', async ({ page }) => {
  await mount(page, { lines: 1, fontSize: 20, textStyle: 'comment' });
  await stage(page).focus(); await page.keyboard.down('Space');
  const text = '👨‍👩‍👧‍👦'.repeat(60) + '结束';
  await answer(page, text, { start: 100, end: 162, align: 'end' });
  await expect(excerpt(page)).toHaveText(''); expect(await messages(page, 'accepted')).toHaveLength(0);
  await page.keyboard.up('Space'); await page.keyboard.down('Space');
  await answer(page, '👨‍👩‍👧‍👦结束', { start: 100, end: 103 });
  await expect(excerpt(page)).toHaveText('👨‍👩‍👧‍👦结束');
  expect((await messages(page, 'accepted'))[0]).toMatchObject({ start: 100, end: 103, layoutKey: expect.any(String) });
  expect(await stage(page).evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.keyboard.up('Space');
  expect(await page.evaluate(() => document.body.textContent!.includes('👨'))).toBe(false);
});

test('context updates wait for cover and retry is shown only when status offers it', async ({ page }) => {
  await mount(page); await stage(page).focus(); await page.keyboard.down('Space'); await answer(page);
  await send(page, { type: 'context', context: { label: 'python', lines: ['value = 3'] } });
  await expect(page.locator('[data-qn="context-code"]')).toContainText('const count');
  await page.keyboard.up('Space'); await expect(page.locator('[data-qn="context-code"]')).toHaveText('value = 3');
  await page.locator('[data-qn="menu-toggle"]').click(); await expect(page.locator('[data-qn="retry"]')).toBeHidden();
  await send(page, { type: 'status', loaded: true, documentId: 7, message: 'failed', retry: true });
  await expect(page.locator('[data-qn="retry"]')).toBeVisible();
});

test('toggle timer is not extended by movement and blur synchronously covers', async ({ page }) => {
  await mount(page, { mode: 'toggle', autoHideSeconds: 2 }); await page.clock.install();
  await stage(page).click(); await answer(page); await page.clock.fastForward(1400);
  await page.keyboard.press('ArrowRight'); await answer(page, '移动。'); await page.clock.fastForward(700);
  await expect(excerpt(page)).toHaveText('');
  await stage(page).click(); await answer(page); await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(excerpt(page)).toHaveText('');
});


test('pointer leaving Notes and cancellation erase text before release', async ({ page }) => {
  await mount(page);
  await stage(page).hover(); await page.mouse.down(); await answer(page);
  await page.locator('#outside').hover(); await expect(excerpt(page)).toHaveText('');
  await page.mouse.up();
  await stage(page).hover(); await page.mouse.down(); await answer(page);
  await stage(page).dispatchEvent('pointercancel', { pointerId: 1 });
  await expect(excerpt(page)).toHaveText(''); await page.mouse.up();
});

test('config and resize invalidate pending candidates and clear measurement text', async ({ page }) => {
  await mount(page); await stage(page).focus(); await page.keyboard.down('Space');
  const old = (await messages(page, 'reveal')).at(-1);
  await send(page, { type: 'config', config: { ...config, lines: 3 } });
  await send(page, { ...old, instanceId: old.instanceId, type: 'excerpt', documentId: 7, windowId: 1, start: 0, end: 2, total: 2, align: 'start', text: '旧文' });
  await expect(excerpt(page)).toHaveText(''); expect(await messages(page, 'accepted')).toHaveLength(0);
  await page.keyboard.up('Space'); await page.waitForTimeout(50);
  await page.keyboard.down('Space'); await answer(page);
  await page.evaluate(() => document.body.style.width = '210px');
  await expect(excerpt(page)).toHaveText(''); await expect(page.locator('[data-qn="measure"]')).toHaveText('');
  await page.keyboard.up('Space');
});

test('narrow canonical pages render their full range without clipping unread glyphs', async ({ page }) => {
  await mount(page, { lines: 1, fontSize: 20 });
  await page.evaluate(() => document.body.style.width = '100px'); await page.waitForTimeout(50);
  await stage(page).focus(); await page.keyboard.down('Space'); await answer(page, '甲乙');
  const accepted = (await messages(page, 'accepted'))[0];
  expect(accepted.start).toBe(10); expect(accepted.end).toBe(12);
  expect(await stage(page).evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.keyboard.up('Space');
});


test('Escape closes an open menu even after focus returns to the stage', async ({ page }) => {
  await mount(page); await page.locator('[data-qn="menu-toggle"]').click();
  await stage(page).focus(); await page.keyboard.press('Escape');
  await expect(page.locator('[data-qn="menu"]')).toBeHidden();
  await expect(stage(page)).toBeFocused(); expect(await messages(page, 'hide')).toHaveLength(0);
});

test('top line retains actual context label when ready status arrives afterward', async ({ page }) => {
  await mount(page);
  await send(page, { type: 'context', context: { label: 'worker.ts · TypeScript · Ln 27', lines: ['return item;'] } });
  await send(page, { type: 'status', loaded: true, documentId: 7, message: '就绪' });
  await expect(page.locator('[data-qn="status"]')).toContainText('worker.ts');
  await expect(page.locator('[data-qn="status"]')).toContainText('Ln 27');
  await send(page, { type: 'status', loaded: true, documentId: 7, message: '加载失败', retry: true });
  await expect(page.locator('[data-qn="status"]')).toContainText('worker.ts');
  await expect(page.locator('[data-qn="status"]')).toContainText('加载失败');
});

test('cover resets the wheel gesture so a fresh reveal can move immediately', async ({ page }) => {
  await mount(page); await page.clock.install(); await page.clock.pauseAt(new Date(Date.now() + 1000)); await stage(page).focus(); await page.keyboard.down('Space'); await answer(page);
  await stage(page).dispatchEvent('wheel', { deltaY: 30 }); await answer(page, '移动一。');
  await page.keyboard.up('Space'); await page.keyboard.down('Space'); await answer(page);
  await stage(page).dispatchEvent('wheel', { deltaY: 30 });
  expect(await messages(page, 'move')).toHaveLength(2); await page.keyboard.up('Space');
});

test('pointer focus transition from first menu action to settings preserves native click', async ({ page }) => {
  await mount(page); await page.locator('[data-qn="menu-toggle"]').click();
  await page.locator('[data-qn="settings"]').click();
  expect(await messages(page, 'settings')).toHaveLength(1);
});


test('subthreshold vertical wheel activity keeps the current burst locked until 150ms quiet', async ({ page }) => {
  await mount(page); await page.clock.install(); await page.clock.pauseAt(new Date(Date.now() + 1000));
  await stage(page).focus(); await page.keyboard.down('Space'); await answer(page);
  await stage(page).dispatchEvent('wheel', { deltaY: 30 }); await answer(page, '第二段。');
  for (let i = 0; i < 6; i++) {
    await page.clock.fastForward(50);
    await stage(page).dispatchEvent('wheel', { deltaY: 1 });
  }
  await stage(page).dispatchEvent('wheel', { deltaY: 30 });
  expect(await messages(page, 'move')).toHaveLength(1);
  await page.clock.fastForward(151); await stage(page).dispatchEvent('wheel', { deltaY: 30 });
  expect(await messages(page, 'move')).toHaveLength(2); await page.keyboard.up('Space');
});

test('small vertical wheels never queue navigation and horizontal wheels retain default behavior', async ({ page }) => {
  await mount(page); await page.clock.install(); await page.clock.pauseAt(new Date(Date.now() + 1000));
  await stage(page).focus(); await page.keyboard.down('Space'); await answer(page);
  await stage(page).dispatchEvent('wheel', { deltaY: 1 });
  await page.clock.fastForward(200); expect(await messages(page, 'move')).toHaveLength(0);
  const allowsDefault = await stage(page).evaluate(el => el.dispatchEvent(new WheelEvent('wheel', { deltaX: 30, deltaY: 0, bubbles: true, cancelable: true })));
  expect(allowsDefault).toBe(true); expect(await messages(page, 'move')).toHaveLength(0);
  await page.keyboard.up('Space');
});



test('semantic Space without physical code reveals on stage and keyup synchronously covers in hold mode', async ({ page }) => {
  await mount(page); await stage(page).focus();
  for (const key of [' ', 'Spacebar']) {
    await stage(page).dispatchEvent('keydown', { key, code: '' });
    expect(await messages(page, 'reveal')).toHaveLength(key === ' ' ? 1 : 2);
    await answer(page); await expect(excerpt(page)).not.toHaveText('');
    await stage(page).dispatchEvent('keyup', { key, code: '' });
    await expect(excerpt(page)).toHaveText('');
  }
});

test('semantic Space without physical code toggles once and preserves modifier/composition guards', async ({ page }) => {
  await mount(page, { mode: 'toggle' }); await stage(page).focus();
  for (const guard of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }, { isComposing: true }]) {
    await stage(page).dispatchEvent('keydown', { key: ' ', code: '', ...guard });
  }
  expect(await messages(page, 'reveal')).toHaveLength(0);
  await stage(page).dispatchEvent('keydown', { key: ' ', code: '' });
  expect(await messages(page, 'reveal')).toHaveLength(1);
  await answer(page); await expect(excerpt(page)).not.toHaveText('');
  await stage(page).dispatchEvent('keydown', { key: ' ', code: '', repeat: true });
  await stage(page).dispatchEvent('keyup', { key: ' ', code: '' });
  await expect(excerpt(page)).not.toHaveText('');
  await stage(page).dispatchEvent('keydown', { key: ' ', code: '' });
  await expect(excerpt(page)).toHaveText('');
  await stage(page).dispatchEvent('keyup', { key: ' ', code: '' });
  expect(await messages(page, 'reveal')).toHaveLength(1);
});

test('semantic Space on ordinary menu buttons retains native default and cannot reveal', async ({ page }) => {
  await mount(page);
  for (const selector of ['menu-toggle', 'settings']) {
    const allowsDefault = await page.locator(`[data-qn="${selector}"]`).evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: '', bubbles: true, cancelable: true })));
    expect(allowsDefault).toBe(true);
  }
  expect(await messages(page, 'reveal')).toHaveLength(0);
});


test('explicit host focus reaches an inactive webview frame without asynchronous status stealing focus', async ({ page }) => {
  await page.setContent('<button id="outer-editor">Editor</button><iframe aria-label="Notes frame"></iframe>');
  const notes = page.frames().find(frame => frame.parentFrame())!;
  await mount(notes); await page.locator('#outer-editor').focus();
  expect(await notes.evaluate(() => document.hasFocus())).toBe(false);
  await send(notes, { type: 'focus' });
  await expect(stage(notes)).toBeFocused();
  expect(await notes.evaluate(() => document.hasFocus())).toBe(true);
  await page.locator('#outer-editor').focus();
  await send(notes, { type: 'status', loaded: true, documentId: 8, message: '就绪' });
  await expect(page.locator('#outer-editor')).toBeFocused(); await expect(excerpt(notes)).toHaveText('');
});


async function chunk(page: Page | Frame, text: string, extra = {}) {
  const request = (await messages(page, 'reveal')).at(-1);
  await send(page, { type: 'pagination-chunk', instanceId: request.instanceId, documentId: 7, layoutKey: request.layoutKey, revealId: request.requestId, jobId: 1, chunkId: 1, start: 0, end: [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].length, total: [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].length, text, ...extra });
}

test('pagination skips newline and fullwidth whitespace pages while preserving original offsets', async ({ page }) => {
  await mount(page, { lines: 1 }); await stage(page).focus(); await page.keyboard.down('Space');
  await chunk(page, ' \u3000A\n\n\u3000B');
  await expect.poll(async () => (await messages(page, 'pagination-result')).length).toBe(1);
  const result = (await messages(page, 'pagination-result'))[0];
  expect(result.cursor).toBe(7); expect(result.pages).toHaveLength(2);
  expect(result.pages.map((range: any) => [range.start, range.end])).toEqual([[2, 4], [6, 7]]);
  expect(await messages(page, 'accepted')).toHaveLength(0); await expect(excerpt(page)).toHaveText('');
  await page.keyboard.up('Space');
});

test('pagination returns a non-final fitting tail for refetch instead of committing a short page', async ({ page }) => {
  await mount(page, { lines: 1 }); await stage(page).focus(); await page.keyboard.down('Space');
  await chunk(page, 'A\n\nB', { total: 100 });
  await expect.poll(async () => (await messages(page, 'pagination-result')).length).toBe(1);
  expect((await messages(page, 'pagination-result'))[0]).toMatchObject({ start: 0, cursor: 3, pages: [{ start: 0, end: 2 }] });
  await page.keyboard.up('Space');
});

test('cover cancels scheduled pagination, ignores the canceled job on a new hold, and erases measure', async ({ page }) => {
  await mount(page); await stage(page).focus(); await page.keyboard.down('Space');
  const request = (await messages(page, 'reveal')).at(-1);
  await page.evaluate(request => {
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'pagination-chunk', instanceId: request.instanceId, documentId: 7, layoutKey: request.layoutKey, revealId: request.requestId, jobId: 4, chunkId: 1, start: 0, end: 3, total: 3, text: '秘密文' } }));
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'cover' } }));
  }, request);
  await expect(page.locator('[data-qn="measure"]')).toHaveText(''); await page.waitForTimeout(30);
  expect(await messages(page, 'pagination-result')).toHaveLength(0);
  await page.keyboard.up('Space'); await page.keyboard.down('Space');
  await chunk(page, '旧任务', { revealId: request.requestId, jobId: 4, chunkId: 2 }); await page.waitForTimeout(30);
  expect(await messages(page, 'pagination-result')).toHaveLength(0);
  await chunk(page, '新任务', { jobId: 5, chunkId: 3 });
  await expect.poll(async () => (await messages(page, 'pagination-result')).length).toBe(1);
  await page.keyboard.up('Space');
});

test('an unseen old pagination job arriving after a new reveal is rejected by reveal identity', async ({ page }) => {
  await mount(page); await stage(page).focus(); await page.keyboard.down('Space');
  const oldReveal = (await messages(page, 'reveal')).at(-1).requestId;
  await page.keyboard.up('Space'); await page.keyboard.down('Space');
  await chunk(page, '迟到内容', { revealId: oldReveal, jobId: 90 }); await page.waitForTimeout(30);
  expect(await messages(page, 'pagination-result')).toHaveLength(0);
  await expect(page.locator('[data-qn="measure"]')).toHaveText('');
  await page.keyboard.up('Space');
});

test('progress digits remain on cover but reject old layout/document and reset unloaded state', async ({ page }) => {
  await mount(page); const ready = (await messages(page, 'ready'))[0];
  const capacity = (await messages(page, 'capacity')).at(-1);
  expect(capacity.layoutKey).toEqual(expect.any(String));
  const value = { type: 'progress', instanceId: ready.instanceId, documentId: 7, layoutKey: capacity.layoutKey, current: 12, total: 86, bookPercent: 34 };
  await send(page, value); await expect(page.locator('[data-qn="progress"]')).toHaveText('12 / 86 · ~34%');
  await send(page, { type: 'cover' }); await expect(page.locator('[data-qn="progress"]')).toHaveText('12 / 86 · ~34%');
  await send(page, { ...value, layoutKey: 'old', current: 1 }); await send(page, { ...value, documentId: 6, current: 1 });
  await expect(page.locator('[data-qn="progress"]')).toHaveText('12 / 86 · ~34%');
  await send(page, { type: 'config', config: { ...config, fontSize: 20 } });
  await expect(page.locator('[data-qn="progress"]')).toHaveText('… / …');
  await send(page, { type: 'status', loaded: false, documentId: 8, message: 'empty' });
  await expect(page.locator('[data-qn="progress"]')).toHaveText('');
});

test('pagination ignores stale layout tokens and reports an unrenderable glyph as narrow', async ({ page }) => {
  await mount(page); await stage(page).focus(); await page.keyboard.down('Space');
  await chunk(page, '不应测量', { layoutKey: 'stale-layout' }); await page.waitForTimeout(30);
  expect(await messages(page, 'pagination-result')).toHaveLength(0);
  // Keep a positive reading width: zero dimensions mean a hidden/unlaid-out
  // view and correctly defer pagination rather than reporting a narrow glyph.
  await page.evaluate(() => document.body.style.width = '30px');
  await expect.poll(() => stage(page).evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThan(0);
  await expect.poll(async () => (await messages(page, 'capacity')).at(-1)?.layoutKey).not.toBe((await messages(page, 'reveal'))[0].layoutKey);
  await page.keyboard.up('Space'); await stage(page).focus(); await page.keyboard.down('Space');
  await chunk(page, '👨‍👩‍👧‍👦', { jobId: 2, chunkId: 2 });
  await expect.poll(async () => (await messages(page, 'pagination-result')).length).toBe(1);
  expect((await messages(page, 'pagination-result'))[0]).toMatchObject({ error: 'narrow', pages: [], cursor: 0 });
  await expect(excerpt(page)).toHaveText(''); await page.keyboard.up('Space');
});


test('an all-whitespace chunk advances only the index cursor without inventing a page', async ({ page }) => {
  await mount(page); await stage(page).focus(); await page.keyboard.down('Space');
  await chunk(page, '\n \u3000\t\n');
  await expect.poll(async () => (await messages(page, 'pagination-result')).length).toBe(1);
  expect((await messages(page, 'pagination-result'))[0]).toMatchObject({ cursor: 5, pages: [] });
  expect(await messages(page, 'accepted')).toHaveLength(0); await expect(excerpt(page)).toHaveText('');
  await page.keyboard.up('Space');
});

test('a full 4096-grapheme fitting chunk may commit a capped page before EOF', async ({ page }) => {
  await mount(page); await page.evaluate(() => document.body.style.width = '100000px'); await page.waitForTimeout(50);
  await stage(page).focus(); await page.keyboard.down('Space');
  await chunk(page, 'A'.repeat(4096), { total: 8192 });
  await expect.poll(async () => (await messages(page, 'pagination-result')).length).toBe(1);
  expect((await messages(page, 'pagination-result'))[0]).toMatchObject({ cursor: 4096, pages: [{ start: 0, end: 4096 }] });
  await page.keyboard.up('Space');
});

test('navigation pending state does not cancel an independent pagination batch or commit reading position', async ({ page }) => {
  await mount(page); await stage(page).focus(); await page.keyboard.down('Space'); await answer(page);
  const request = (await messages(page, 'reveal')).at(-1);
  await page.evaluate(request => {
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'pagination-chunk', instanceId: request.instanceId, documentId: 7, layoutKey: request.layoutKey, revealId: request.requestId, jobId: 8, chunkId: 1, start: 0, end: 3, total: 3, text: '分页文' } }));
    document.querySelector('[data-qn="stage"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true }));
  }, request);
  await expect.poll(async () => (await messages(page, 'pagination-result')).length).toBe(1);
  expect(await messages(page, 'move')).toHaveLength(1); expect(await messages(page, 'accepted')).toHaveLength(1);
  await expect(excerpt(page)).toHaveText('雨停后，沿着街道慢慢走。'); await page.keyboard.up('Space');
});

test('narrow glyph after a valid prefix returns the prefix first and retries the same glyph without loss', async ({ page }) => {
  await mount(page, { lines: 1 }); await page.evaluate(() => document.body.style.width = '40px'); await page.waitForTimeout(50);
  await page.clock.install(); await page.clock.pauseAt(new Date(Date.now() + 1000));
  await stage(page).focus(); await page.keyboard.down('Space');
  await chunk(page, ' \u3000i\n👨‍👩‍👧‍👦'); await page.clock.runFor(1);
  await expect.poll(async () => (await messages(page, 'pagination-result')).length).toBe(1);
  const prefix = (await messages(page, 'pagination-result'))[0];
  expect(prefix).toMatchObject({ cursor: 4, pages: [{ start: 2, end: 4 }] }); expect(prefix.error).toBeUndefined();
  await chunk(page, '👨‍👩‍👧‍👦', { chunkId: 2, start: 4, end: 5, total: 5 }); await page.clock.runFor(1);
  await expect.poll(async () => (await messages(page, 'pagination-result')).length).toBe(2);
  expect((await messages(page, 'pagination-result'))[1]).toMatchObject({ start: 4, cursor: 4, pages: [], error: 'narrow' });
  expect(await messages(page, 'accepted')).toHaveLength(0); await page.keyboard.up('Space');
});




test('hiding the panel preserves its last measurable layout and progress instead of publishing zero dimensions', async ({ page }) => {
  await mount(page); const initial = (await messages(page, 'capacity')).at(-1);
  await send(page, { type: 'progress', instanceId: initial.instanceId, documentId: 7, layoutKey: initial.layoutKey, current: 2, total: 8 });
  await expect(page.locator('[data-qn="progress"]')).toHaveText('2 / 8');
  const count = (await messages(page, 'capacity')).length;
  await page.evaluate(() => { document.getElementById('quiet-notes-reader')!.style.display = 'none'; window.dispatchEvent(new Event('resize')); }); await page.waitForTimeout(50);
  await expect(page.locator('[data-qn="progress"]')).toHaveText('2 / 8');
  expect(await messages(page, 'capacity')).toHaveLength(count);
  await page.evaluate(() => document.getElementById('quiet-notes-reader')!.style.display = 'block'); await page.waitForTimeout(50);
  await expect(page.locator('[data-qn="progress"]')).toHaveText('2 / 8');
  expect((await messages(page, 'capacity')).at(-1).layoutKey).toBe(initial.layoutKey);
});

