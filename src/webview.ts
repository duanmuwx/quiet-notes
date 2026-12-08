import type { ContextSnapshot, PageRange, PaginationChunk, ReaderConfig, ReaderProgress, WindowCandidate } from './contracts';
import { hasPageContent, isPageSeparator } from './text';

interface Bridge { postMessage(data: object): void; }
declare const acquireVsCodeApi: () => Bridge;
const root = document.getElementById('quiet-notes-reader')!;
const bridge = acquireVsCodeApi();
const element = <T extends HTMLElement>(name: string): T => root.querySelector(`[data-qn="${name}"]`)!;
const stage = element('stage'), excerpt = element('excerpt'), contextCode = element('context-code');
const measure = element('measure'), status = element('status'), menu = element('menu');
const progress = element('progress');
const hold = element<HTMLButtonElement>('hold'), menuToggle = element<HTMLButtonElement>('menu-toggle');
const instanceId = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
let config: ReaderConfig = { mode: 'hold', lines: 2, fontSize: 14, autoHideSeconds: 8, mouseInput: 'area', textStyle: 'plain' };
let ready = false, revealed = false, documentId: number | undefined;
let requestId = 0, pending: number | undefined;
let activeRevealId: number | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let wheelTimer: ReturnType<typeof setTimeout> | undefined;
let wheelBusy = false, spaceDown = false, pointerDown = false;
let pointerTarget: HTMLElement | undefined;
let deferredContext: ContextSnapshot | undefined;
let context: ContextSnapshot = { label: 'Notes', lines: [] };
let currentStatus = '';
let layoutKey = '';
let paginationTimer: ReturnType<typeof setTimeout> | undefined;
let paginationGeneration = 0, blockedJobId = -1, lastChunkId = -1;
let activeJobId: number | undefined;
let progressValue: ReaderProgress | undefined;
let bridgeReady = false;
function refreshStatus(): void {
  const neutral = ['', '就绪', 'ready', 'Notes', context.label].includes(currentStatus);
  status.textContent = context.label + (neutral ? '' : ' · ' + currentStatus);
}
function post(message: object): void { bridge.postMessage({ ...message, instanceId }); }
function measurableLayout(): boolean {
  const rect = stage.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}
function publishCapacity(): void {
  if (!measurableLayout()) return;
  const type = bridgeReady ? 'capacity' : 'ready';
  bridgeReady = true;
  post({ type, ...capacity() });
}
function actualLayoutKey(): string {
  const rect = stage.getBoundingClientRect(), style = getComputedStyle(excerpt);
  return JSON.stringify([rect.width, rect.height, window.devicePixelRatio, config.lines, config.textStyle,
    style.fontFamily, style.fontSize, style.fontWeight, style.fontStyle, style.fontStretch,
    style.fontVariationSettings, style.fontFeatureSettings, style.lineHeight,
    style.letterSpacing, style.wordSpacing, style.whiteSpace, style.overflowWrap,
    style.wordBreak, style.tabSize, style.paddingLeft, style.paddingRight]);
}
function refreshProgress(): void {
  if (!ready) { progress.replaceChildren(); progress.hidden = true; return; }
  const value = progressValue;
  const validNumber = (number: unknown): number | undefined => Number.isSafeInteger(number) && Number(number) > 0 ? Number(number) : undefined;
  const current = validNumber(value?.current), total = validNumber(value?.total);
  const percent = value?.bookPercent;
  progress.textContent = `${current ?? '…'} / ${total ?? '…'}` +
    (typeof percent === 'number' && Number.isFinite(percent) && percent >= 0 && percent <= 100 ? ` · ~${Math.round(percent)}%` : '');
  progress.hidden = false;
}
function resetProgress(): void { progressValue = undefined; refreshProgress(); }
function syncLayout(notify = true): boolean {
  // A hidden panel has no layout to paginate. Keep its last real key and
  // verified page numbers rather than replacing them with a 0 × 0 layout.
  if (!measurableLayout()) { if (revealed) cover(); return false; }
  const next = actualLayoutKey();
  if (next === layoutKey) return false;
  cover(); layoutKey = next; resetProgress();
  if (notify) publishCapacity();
  return true;
}
function capacity(): { columns: number; lines: number; layoutKey: string } {
  const prefix = config.textStyle === 'comment' ? 3 : 0;
  return { columns: Math.max(1, Math.floor(stage.clientWidth / (config.fontSize * 1.08)) - prefix), lines: config.lines, layoutKey };
}
function applyContext(value: ContextSnapshot): void {
  context = value;
  contextCode.textContent = value.lines.slice(0, config.lines).join('\n');
  refreshStatus();
}
function cover(notify = true): void {
  requestId++; pending = undefined; activeRevealId = undefined; revealed = false;
  paginationGeneration++;
  if (activeJobId !== undefined) blockedJobId = Math.max(blockedJobId, activeJobId);
  activeJobId = undefined;
  if (paginationTimer !== undefined) clearTimeout(paginationTimer);
  paginationTimer = undefined;
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  if (wheelTimer !== undefined) clearTimeout(wheelTimer);
  wheelTimer = undefined; wheelBusy = false;
  // Both visible and measuring DOM must lose the plaintext before any message/async work.
  excerpt.replaceChildren(); measure.replaceChildren();
  excerpt.hidden = true; contextCode.hidden = false;
  hold.setAttribute('aria-pressed', 'false');
  if (deferredContext) { applyContext(deferredContext); deferredContext = undefined; }
  if (notify) post({ type: 'cover' });
}
function closeMenu(focus = false): void {
  menu.hidden = true; menuToggle.setAttribute('aria-expanded', 'false');
  if (focus) stage.focus({ preventScroll: true });
}
function reveal(): void {
  syncLayout();
  if (!ready || revealed || !menu.hidden || !measurableLayout()) return;
  revealed = true; pending = ++requestId; activeRevealId = pending;
  hold.setAttribute('aria-pressed', 'true');
  timer = setTimeout(() => cover(), config.autoHideSeconds * 1000);
  post({ type: 'reveal', requestId: pending, ...capacity() });
}
function activate(): void { if (config.mode === 'toggle' && revealed) cover(); else reveal(); }
function move(direction: number): void {
  if (syncLayout()) return;
  if (!revealed || pending !== undefined) return;
  pending = ++requestId;
  post({ type: 'move', direction, requestId: pending, ...capacity() });
}
function loseFocus(): void {
  spaceDown = false; pointerDown = false; pointerTarget = undefined;
  cover(); closeMenu();
}
function fitsText(text: string): boolean {
  measure.style.width = stage.getBoundingClientRect().width + 'px';
  measure.textContent = text;
  const fits = measure.getBoundingClientRect().height <= stage.getBoundingClientRect().height + .1 &&
    measure.scrollWidth <= stage.clientWidth;
  measure.replaceChildren();
  return fits;
}
function fit(candidate: WindowCandidate): void {
  if (syncLayout()) return;
  if (!revealed || pending === undefined || candidate.instanceId !== instanceId || candidate.documentId !== documentId || candidate.requestId !== pending || candidate.layoutKey !== layoutKey) return;
  if (!Number.isSafeInteger(candidate.windowId) || !Number.isSafeInteger(candidate.start) || !Number.isSafeInteger(candidate.end) || candidate.start < 0 || candidate.end <= candidate.start || typeof candidate.text !== 'string') return;
  const graphemes = [...segmenter.segment(candidate.text)].map(part => part.segment);
  if (candidate.end - candidate.start !== graphemes.length || !graphemes.length) return;
  // Canonical page boundaries belong to the host. A renderer cannot trim a page
  // independently and still preserve reversible page numbers and resume offsets.
  if (!hasPageContent(candidate.text) || !fitsText(candidate.text)) { cover(); return; }
  excerpt.textContent = candidate.text; excerpt.hidden = false; contextCode.hidden = true;
  pending = undefined;
  // A synchronous, nonempty real render is the sole point that advances the host cursor.
  post({ type: 'accepted', documentId: candidate.documentId, requestId: candidate.requestId, windowId: candidate.windowId, layoutKey, start: candidate.start, end: candidate.end });
}
function paginate(chunk: PaginationChunk): void {
  if (syncLayout()) return;
  if (!revealed || chunk.revealId !== activeRevealId || chunk.instanceId !== instanceId || chunk.documentId !== documentId || chunk.layoutKey !== layoutKey) return;
  if (!Number.isSafeInteger(chunk.jobId) || chunk.jobId <= blockedJobId ||
      !Number.isSafeInteger(chunk.chunkId) || chunk.chunkId <= lastChunkId ||
      !Number.isSafeInteger(chunk.start) || !Number.isSafeInteger(chunk.end) || !Number.isSafeInteger(chunk.total) ||
      chunk.start < 0 || chunk.end <= chunk.start || chunk.total < chunk.end || typeof chunk.text !== 'string') return;
  const graphemes = [...segmenter.segment(chunk.text)].map(part => part.segment);
  if (graphemes.length !== chunk.end - chunk.start || graphemes.length > 4096) return;
  if (activeJobId !== undefined && chunk.jobId < activeJobId) return;
  if (paginationTimer !== undefined) {
    if (activeJobId === chunk.jobId) return;
    clearTimeout(paginationTimer); paginationTimer = undefined;
    paginationGeneration++;
  }
  activeJobId = chunk.jobId; lastChunkId = chunk.chunkId;
  const generation = paginationGeneration;
  paginationTimer = setTimeout(() => {
    paginationTimer = undefined;
    if (!revealed || generation !== paginationGeneration || activeJobId !== chunk.jobId || actualLayoutKey() !== chunk.layoutKey) return;
    const pages: PageRange[] = [];
    const started = performance.now();
    let cursor = 0, error: 'narrow' | undefined;
    while (cursor < graphemes.length) {
      while (cursor < graphemes.length && isPageSeparator(graphemes[cursor])) cursor++;
      if (cursor === graphemes.length) break;
      const pageStart = cursor;
      let low = 0, high = graphemes.length - cursor;
      while (low < high) {
        const count = Math.ceil((low + high) / 2);
        if (fitsText(graphemes.slice(cursor, cursor + count).join(''))) low = count;
        else high = count - 1;
      }
      if (!low) {
        // Publish an already validated prefix first. The next chunk starts at
        // this same glyph and can report narrow with an empty prefix.
        if (cursor === 0) error = 'narrow';
        break;
      }
      const pageEnd = cursor + low;
      // A short tail at a non-EOF chunk boundary is not a complete page.
      // Refetch from its first glyph so text on the next chunk can fill it.
      if (pageEnd === graphemes.length && chunk.end < chunk.total && low < 4096) break;
      pages.push({ start: chunk.start + pageStart, end: chunk.start + pageEnd });
      cursor = pageEnd;
      if (performance.now() - started >= 8) break;
    }
    measure.replaceChildren();
    if (!revealed || generation !== paginationGeneration || activeJobId !== chunk.jobId) return;
    if (error) { currentStatus = '区域过窄'; refreshStatus(); }
    post({ type: 'pagination-result', documentId: chunk.documentId, layoutKey: chunk.layoutKey, revealId: chunk.revealId,
      jobId: chunk.jobId, chunkId: chunk.chunkId, start: chunk.start, cursor: chunk.start + cursor, pages, ...(error ? { error } : {}) });
  }, 0);
}
function isSpace(event: KeyboardEvent): boolean {
  return event.code === 'Space' || event.key === ' ' || event.key === 'Spacebar';
}
function keydown(event: KeyboardEvent): void {
  if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
  if (event.key === 'Escape') {
    event.preventDefault(); loseFocus(); post({ type: 'hide' });
  } else if (isSpace(event) || (event.currentTarget === hold && event.key === 'Enter')) {
    event.preventDefault();
    if (spaceDown || event.repeat) return;
    spaceDown = true; activate();
  } else if (event.currentTarget === stage && ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(event.key)) {
    event.preventDefault(); if (!event.repeat) move(event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1);
  }
}
stage.addEventListener('keydown', keydown);
hold.addEventListener('keydown', keydown);
document.addEventListener('keyup', event => {
  if (isSpace(event) || (event.key === 'Enter' && spaceDown)) {
    spaceDown = false; if (config.mode === 'hold' && revealed) cover();
  }
}, true);
function pointerStart(event: PointerEvent, target: HTMLElement): void {
  if (event.button !== 0) return;
  target.focus({ preventScroll: true });
  const allowed = target === stage ? config.mouseInput === 'area' : config.mouseInput === 'icon';
  if (!allowed || config.mode !== 'hold') return;
  event.preventDefault(); pointerDown = true; pointerTarget = target;
  reveal();
}
for (const target of [stage, hold]) {
  target.addEventListener('pointerdown', event => pointerStart(event, target));
  target.addEventListener('click', () => {
    const allowed = target === stage ? config.mouseInput === 'area' : config.mouseInput === 'icon';
    if (allowed && config.mode === 'toggle') activate();
  });
  target.addEventListener('lostpointercapture', () => { if (pointerDown && pointerTarget === target) { pointerDown = false; cover(); } });
}
document.addEventListener('pointerup', () => { if (pointerDown) { pointerDown = false; pointerTarget = undefined; if (config.mode === 'hold') cover(); } }, true);
document.addEventListener('pointercancel', loseFocus, true);
root.addEventListener('pointerleave', () => { if (revealed) loseFocus(); });
stage.addEventListener('wheel', event => {
  if (!revealed || event.deltaY === 0) return;
  event.preventDefault();
  if (wheelTimer !== undefined) clearTimeout(wheelTimer);
  wheelTimer = setTimeout(() => { wheelBusy = false; wheelTimer = undefined; }, 150);
  if (wheelBusy || Math.abs(event.deltaY) < 3) return;
  wheelBusy = true; move(event.deltaY > 0 ? 1 : -1);
}, { passive: false });
root.addEventListener('focusout', event => {
  if (event.relatedTarget instanceof Node) {
    if (!root.contains(event.relatedTarget)) loseFocus();
    return;
  }
  // Native pointer focus dispatches blur/focusout before focusin. A microtask here
  // runs during that transition while activeElement is body and destroys the menu.
  setTimeout(() => { if (!root.contains(document.activeElement)) loseFocus(); }, 0);
});
stage.addEventListener('blur', () => { spaceDown = false; pointerDown = false; if (revealed) cover(); });
hold.addEventListener('blur', () => { spaceDown = false; pointerDown = false; if (revealed) cover(); });
window.addEventListener('blur', loseFocus);
document.addEventListener('visibilitychange', () => { if (document.hidden) loseFocus(); });
menuToggle.addEventListener('click', () => {
  const opening = menu.hidden; cover(); menu.hidden = !opening;
  menuToggle.setAttribute('aria-expanded', String(opening));
  if (opening) element<HTMLButtonElement>('source').focus();
});
root.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !menu.hidden) { event.preventDefault(); event.stopPropagation(); closeMenu(true); }
}, true);
for (const name of ['source', 'settings', 'help', 'retry']) element(name).addEventListener('click', () => {
  cover(); closeMenu(); post({ type: name });
});
new ResizeObserver(() => syncLayout()).observe(stage);
window.addEventListener('resize', () => syncLayout());
document.fonts?.addEventListener('loadingdone', () => syncLayout());
window.addEventListener('message', event => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'config') {
    const supplied = data.config ?? {};
    config = {
      mode: supplied.mode === 'toggle' ? 'toggle' : 'hold',
      lines: Math.max(1, Math.min(3, Math.round(Number(supplied.lines) || 2))),
      fontSize: Math.max(12, Math.min(20, Math.round(Number(supplied.fontSize) || 14))),
      autoHideSeconds: Math.max(2, Math.min(30, Number(supplied.autoHideSeconds) || 8)),
      mouseInput: supplied.mouseInput === 'icon' || supplied.mouseInput === 'none' ? supplied.mouseInput : 'area',
      textStyle: supplied.textStyle === 'comment' ? 'comment' : 'plain'
    };
    cover();
    root.style.setProperty('--qn-size', config.fontSize + 'px'); root.style.setProperty('--qn-lines', String(config.lines));
    root.dataset.textStyle = config.textStyle;
    hold.hidden = config.mouseInput !== 'icon'; hold.setAttribute('aria-label', config.mode === 'hold' ? '按住预览' : '切换预览');
    applyContext(context); syncLayout(false); publishCapacity();
  } else if (data.type === 'context' && data.context && Array.isArray(data.context.lines)) {
    const snapshot = { label: String(data.context.label ?? 'Notes'), lines: data.context.lines.map(String) };
    if (revealed) deferredContext = snapshot; else applyContext(snapshot);
  } else if (data.type === 'status') {
    const nextDocument = Number.isSafeInteger(data.documentId) ? data.documentId : undefined;
    const changed = documentId !== nextDocument;
    cover(); ready = data.loaded === true && data.busy !== true;
    documentId = nextDocument;
    if (changed || !ready) resetProgress(); else refreshProgress();
    currentStatus = typeof data.message === 'string' ? data.message : '';
    refreshStatus();
    element('retry').hidden = data.retry !== true;
  } else if (data.type === 'focus') {
    // The host sends this only for an explicit, currently valid open request.
    // Focusing the region is what activates an otherwise inactive webview frame.
    closeMenu(); stage.focus({ preventScroll: true });
  } else if (data.type === 'cover') loseFocus();
  else if (data.type === 'excerpt') fit(data as WindowCandidate);
  else if (data.type === 'pagination-chunk') paginate(data as PaginationChunk);
  else if (data.type === 'progress' && data.instanceId === instanceId && data.documentId === documentId && data.layoutKey === layoutKey && ready) {
    progressValue = data as ReaderProgress; refreshProgress();
  }
});
if (measurableLayout()) layoutKey = actualLayoutKey();
publishCapacity();







