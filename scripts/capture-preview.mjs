import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const destination = resolve(process.argv[2] || 'dist');
await mkdir(destination, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: process.env.QUIET_NOTES_CHROMIUM || undefined });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 950 }, colorScheme: 'dark' });
  await page.goto(pathToFileURL(resolve('dist/quiet-notes-preview.html')).href);
  await page.locator('[data-qn="context-code"]').filter({ hasText: 'normalizeEntries' }).waitFor();
  const window = page.locator('.preview-window');
  await page.locator('[data-qn="stage"]').focus();
  await page.keyboard.down('Space');
  await page.locator('[data-qn="excerpt"]').filter({ hasText: '雨停' }).waitFor();
  await page.locator('[data-qn="progress"]').filter({ hasText: /1 \/ \d+/ }).waitFor();
  await window.screenshot({ path: resolve(destination, 'quiet-notes-reading.png') });
  await page.keyboard.up('Space');
  if (await page.locator('[data-qn="excerpt"]').textContent()) throw new Error('Release did not erase plaintext');
  await window.screenshot({ path: resolve(destination, 'quiet-notes-hidden.png') });
  console.log('Captured covered/revealed preview; release erasure verified.');
} finally { await browser.close(); }
