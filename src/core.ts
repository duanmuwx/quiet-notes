import type { Layout, PaginationChunk, PaginationResult, ReaderProgress, RenderAcceptance, WindowCandidate } from './contracts';
import { PageIndex } from './pagination';
import { hasPageContent } from './text';
export type { ContextSnapshot, Layout, ReaderConfig, RenderAcceptance, WindowCandidate, WindowToken } from './contracts';

const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });

/** Immutable grapheme source. Asking for a slice never changes a reading position. */
export class ReadingBuffer {
  private readonly units: string[];
  readonly hasContent: boolean;
  constructor(text: string) {
    const clean = text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
    this.hasContent = hasPageContent(clean);
    this.units = Array.from(segmenter.segment(clean), item => item.segment);
  }
  get length(): number { return this.units.length; }
  slice(start: number, end: number): string { return this.units.slice(start, end).join(''); }
}

/** Actual accepted windows commit reading; independent measured batches only build the index. */
export class ReadingSession {
  private buffer = new ReadingBuffer('');
  private index = new PageIndex(this.buffer);
  private instanceId = '';
  private generation = 0;
  private windowSerial = 0;
  private jobSerial = 0;
  private chunkSerial = 0;
  private position = 0;
  private shown = false;
  private endEntry = false;
  private key = '';
  private revealId = 0;
  private currentPage?: number;
  private confirmed?: { start: number; end: number; page: number };
  private lastAcceptedEnd?: number;
  private pending?: WindowCandidate;
  private measurement?: PaginationChunk;
  private waiting?: { requestId: number; offset?: number | 'end'; page?: number };

  constructor(text = '', offset: number | 'end' = 0, layout?: Layout) { this.setDocument(text, offset, layout); }
  setDocument(text: string, offset: number | 'end' = 0, layout?: Layout): void {
    this.cover(); this.buffer = new ReadingBuffer(text); this.index = new PageIndex(this.buffer); this.generation++;
    this.confirmed = undefined; this.lastAcceptedEnd = undefined; this.currentPage = undefined;
    this.endEntry = offset === 'end';
    this.position = this.endEntry ? this.length : Math.max(0, Math.min(Number.isFinite(offset) ? Math.floor(offset as number) : 0, Math.max(0, this.length - 1)));
    if (layout) this.selectLayout(layout);
  }
  attach(instanceId: string): void { this.cover(); this.instanceId = instanceId; }
  cover(): void { this.shown = false; this.pending = undefined; this.waiting = undefined; this.measurement = undefined; this.jobSerial++; }
  selectLayout(layout: Layout): void {
    const key = layout.key || `${layout.columns}:${layout.lines}`;
    if (key === this.key) return;
    this.cover(); this.key = key; this.index = new PageIndex(this.buffer); this.currentPage = undefined; this.confirmed = undefined;
  }
  reveal(requestId: number, layout: Layout): WindowCandidate | undefined {
    this.selectLayout(layout); this.cover();
    if (!this.loaded || !this.instanceId || !Number.isSafeInteger(requestId)) return;
    this.shown = true; this.revealId = requestId;
    this.waiting = { requestId, offset: this.endEntry ? 'end' : this.position };
    return this.resolveWaiting().candidate;
  }
  move(direction: -1 | 1, requestId: number, layout: Layout): { candidate?: WindowCandidate; boundary?: 'start' | 'end' } {
    if ((layout.key || `${layout.columns}:${layout.lines}`) !== this.key) { this.selectLayout(layout); return {}; }
    if (!this.shown || !this.confirmed || this.pending || this.waiting || !Number.isSafeInteger(requestId)) return {};
    const target = this.confirmed.page + direction;
    if (target < 0) return { boundary: 'start' };
    this.waiting = { requestId, page: target };
    return this.resolveWaiting();
  }
  accept(value: RenderAcceptance): boolean {
    const pending = this.pending;
    if (!this.shown || !pending || value.instanceId !== pending.instanceId || value.documentId !== pending.documentId ||
      value.requestId !== pending.requestId || value.windowId !== pending.windowId || value.layoutKey !== pending.layoutKey ||
      value.start !== pending.start || value.end !== pending.end || !hasPageContent(this.buffer.slice(value.start, value.end))) return false;
    const page = this.index.locate(value.start);
    if (page === undefined) return false;
    this.position = value.start; this.lastAcceptedEnd = value.end; this.confirmed = { start: value.start, end: value.end, page };
    this.currentPage = page + 1; this.endEntry = false; this.pending = undefined; return true;
  }
  nextPaginationChunk(): PaginationChunk | undefined {
    if (!this.shown || this.measurement || this.index.complete || !this.instanceId) return;
    const start = this.index.cursor, end = Math.min(this.length, start + 4096);
    const result: PaginationChunk = { instanceId: this.instanceId, documentId: this.generation, layoutKey: this.key,
      revealId: this.revealId, jobId: this.jobSerial, chunkId: ++this.chunkSerial, start, end, total: this.length, text: this.buffer.slice(start, end) };
    this.measurement = { ...result }; return result;
  }
  acceptPagination(value: PaginationResult): { accepted: boolean; candidate?: WindowCandidate; boundary?: 'start' | 'end'; error?: 'narrow' } {
    const pending = this.measurement;
    if (!this.shown || !pending || value.instanceId !== pending.instanceId || value.documentId !== pending.documentId ||
      value.layoutKey !== pending.layoutKey || value.revealId !== pending.revealId || value.jobId !== pending.jobId ||
      value.chunkId !== pending.chunkId || value.start !== pending.start || value.cursor > pending.end) return { accepted: false };
    if (value.error === 'narrow') {
      if (value.cursor !== value.start || !Array.isArray(value.pages) || value.pages.length) return { accepted: false };
      this.measurement = undefined; this.cover(); return { accepted: true, error: 'narrow' };
    }
    if (value.error !== undefined || !this.index.append(value.start, value.cursor, value.pages)) return { accepted: false };
    this.measurement = undefined;
    return { accepted: true, ...this.resolveWaiting() };
  }
  getProgress(): ReaderProgress {
    return { instanceId: this.instanceId, documentId: this.generation, layoutKey: this.key,
      ...(this.currentPage === undefined ? {} : { current: this.currentPage }), ...(this.index.complete ? { total: this.index.count } : {}) };
  }
  get loaded(): boolean { return this.buffer.hasContent; }
  get offset(): number { return this.position; }
  get confirmedEnd(): number | undefined { return this.lastAcceptedEnd; }
  get length(): number { return this.buffer.length; }
  get documentId(): number { return this.generation; }
  get visible(): boolean { return this.shown; }
  get layoutKey(): string { return this.key; }
  private resolveWaiting(): { candidate?: WindowCandidate; boundary?: 'start' | 'end' } {
    const waiting = this.waiting;
    if (!waiting) return {};
    const target = waiting.page ?? (waiting.offset === 'end' ? (this.index.complete ? this.index.count - 1 : undefined) : this.index.locate(waiting.offset ?? this.position));
    if (target === undefined) return {};
    const page = this.index.page(target);
    if (!page) { if (this.index.complete) { this.waiting = undefined; return { boundary: target < 0 ? 'start' : 'end' }; } return {}; }
    const result: WindowCandidate = { instanceId: this.instanceId, documentId: this.generation, requestId: waiting.requestId,
      windowId: ++this.windowSerial, layoutKey: this.key, start: page.start, end: page.end, text: this.buffer.slice(page.start, page.end),
      total: this.length, align: 'start', atStart: target === 0, atEnd: this.index.complete && target === this.index.count - 1 };
    this.waiting = undefined; this.pending = { ...result }; return { candidate: result };
  }
}

/** Covering invalidates in-flight requests; a late response must not reveal text. */
export class RevealGate {
  private serial = 0;
  private active: number | undefined;
  begin(): number { this.active = ++this.serial; return this.active; }
  cover(): void { this.active = undefined; this.serial++; }
  accepts(id: unknown): boolean { return this.active !== undefined && id === this.active; }
  get visible(): boolean { return this.active !== undefined; }
}

export const DEMO_TEXT = [
  '雨停的时候，站台上的灯刚刚亮起。林舟收起伞，走到候车室最靠窗的位置。窗外，一列缓慢驶过的货车把远处的山切成了一格一格。',
  '他原本以为，离开一座城市需要一个郑重的决定。直到这时才发现，有些告别只是把车票折好，放进外套的口袋，然后等一个普通的黄昏过去。',
  '广播响起时，邻座的老人抬头看了一眼，又低头继续给信封写地址。那是一封很薄的信，纸角被手掌压得平整。林舟忽然想起，自己已经很久没有给谁写过信了。',
  '检票口前的人慢慢站起来。站台尽头，信号灯变成绿色。他把手机收进口袋，提起背包，跟着人群向前走去。'
].join('\n\n');
