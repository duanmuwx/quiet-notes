import type { Layout, PageRange, PaginationResult, RenderAcceptance } from './contracts';
import type { ReadingSession } from './core';
import { hasPageContent, isPageSeparator } from './text';

export interface GraphemeSource { readonly length: number; slice(start: number, end: number): string; }

/** Only numeric ranges are retained; visible letters can never disappear into a gap. */
export class PageIndex {
  private pages: PageRange[] = [];
  private scanned = 0;
  constructor(private readonly source: GraphemeSource) {}
  get cursor(): number { return this.scanned; }
  get complete(): boolean { return this.scanned === this.source.length; }
  get count(): number { return this.pages.length; }
  get ranges(): PageRange[] { return this.pages.map(value => ({ ...value })); }
  page(index: number): PageRange | undefined { const value = this.pages[index]; return value && { ...value }; }
  append(start: number, cursor: number, pages: PageRange[]): boolean {
    if (start !== this.scanned || !Number.isSafeInteger(cursor) || cursor <= start || cursor > this.source.length || !Array.isArray(pages)) return false;
    let previous = start;
    for (const page of pages) {
      if (!page || !Number.isSafeInteger(page.start) || !Number.isSafeInteger(page.end) || page.start < previous ||
        page.end <= page.start || page.end > cursor || page.end - page.start > 4096 ||
        hasPageContent(this.source.slice(previous, page.start)) || isPageSeparator(this.source.slice(page.start, page.start + 1)) ||
        !hasPageContent(this.source.slice(page.start, page.end))) return false;
      previous = page.end;
    }
    if (hasPageContent(this.source.slice(previous, cursor))) return false;
    this.pages.push(...pages.map(page => ({ start: page.start, end: page.end })));
    this.scanned = cursor;
    return true;
  }
  locate(offset: number): number | undefined {
    // A blank separator belongs to the next visible page, so a saved blank offset
    // never resumes to an empty page or skips that following content.
    let low = 0, high = this.pages.length;
    while (low < high) { const middle = (low + high) >>> 1; if (this.pages[middle].end > offset) high = middle; else low = middle + 1; }
    if (low < this.pages.length) return low;
    return this.complete && this.pages.length ? this.pages.length - 1 : undefined;
  }
}

/** Shared host/standalone orchestration; measuring a page never saves a position. */
export class PaginationController {
  constructor(private readonly session: ReadingSession, private readonly emit: (message: object) => void,
    private readonly boundary?: (direction: -1 | 1) => void | Promise<void>) {}
  attach(instanceId: string, layout: Layout): void { this.session.attach(instanceId); this.session.selectLayout(layout); this.progress(); }
  reveal(requestId: number, layout: Layout): void {
    const candidate = this.session.reveal(requestId, layout); if (candidate) this.emit({ type: 'excerpt', ...candidate });
    this.progress(); this.pump();
  }
  async move(direction: -1 | 1, requestId: number, layout: Layout): Promise<void> {
    const result = this.session.move(direction, requestId, layout);
    if (result.candidate) this.emit({ type: 'excerpt', ...result.candidate });
    if (result.boundary) await this.atBoundary(direction);
    this.progress(); this.pump();
  }
  cover(): void { this.session.cover(); }
  capacity(layout: Layout): void { this.cover(); this.session.selectLayout(layout); this.progress(); }
  measure(result: PaginationResult): void {
    const accepted = this.session.acceptPagination(result);
    if (!accepted.accepted) return;
    if (accepted.error) { this.cover(); this.emit({ type: 'cover' }); }
    if (accepted.candidate) this.emit({ type: 'excerpt', ...accepted.candidate });
    if (accepted.boundary) void this.atBoundary(accepted.boundary === 'start' ? -1 : 1).catch(() => { this.cover(); this.emit({ type: 'cover' }); });
    this.progress(); this.pump();
  }
  accept(value: RenderAcceptance): boolean { const valid = this.session.accept(value); if (valid) this.progress(); return valid; }
  reset(): void { this.cover(); this.progress(); }
  progress(): void { this.emit({ type: 'progress', ...this.session.getProgress() }); }
  private pump(): void { const chunk = this.session.nextPaginationChunk(); if (chunk) this.emit({ type: 'pagination-chunk', ...chunk }); }
  private async atBoundary(direction: -1 | 1): Promise<void> {
    if (this.boundary) await this.boundary(direction); else { this.cover(); this.emit({ type: 'cover' }); }
  }
}
