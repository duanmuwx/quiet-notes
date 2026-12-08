import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as pagination from '../src/pagination';
import { ReadingBuffer, ReadingSession } from '../src/core';
import type { PaginationChunk, PaginationResult, WindowCandidate } from '../src/contracts';

const layout = { columns: 10, lines: 1, key: 'width-120-font14-plain' };
const ranges = [{ start: 0, end: 2 }, { start: 5, end: 7 }, { start: 8, end: 9 }];
function setup(offset: number | 'end' = 0, text = 'A\n\n　 B\n\nC') {
  const value = new ReadingSession(text, offset); value.attach('view');
  assert.equal(typeof value.nextPaginationChunk, 'function', 'session needs a separate canonical indexing channel');
  return value;
}
function chunk(value: ReadingSession): PaginationChunk { const result = value.nextPaginationChunk(); assert.ok(result); return result; }
function measured(value: PaginationChunk, pages = ranges, cursor = value.end): PaginationResult { return { ...value, pages, cursor }; }
function accept(value: ReadingSession, candidate?: WindowCandidate) { assert.ok(candidate); assert.equal(value.accept(candidate), true); }

test('canonical index skips blank separators and both directions use the same measured pages', () => {
  const value = setup();
  assert.equal(value.reveal(1, layout), undefined);
  const first = value.acceptPagination(measured(chunk(value)));
  assert.equal(first.accepted, true); assert.equal(first.candidate?.text, 'A\n');
  assert.equal(value.offset, 0); assert.deepEqual(value.getProgress(), { instanceId: 'view', documentId: value.documentId, layoutKey: layout.key, total: 3 });
  accept(value, first.candidate); assert.equal(value.getProgress().current, 1);
  const second = value.move(1, 2, layout).candidate; assert.equal(second?.text, 'B\n'); accept(value, second);
  assert.equal(value.offset, 5); assert.equal(value.getProgress().current, 2);
  const previous = value.move(-1, 3, layout).candidate; assert.equal(previous?.text, 'A\n'); accept(value, previous);
  assert.equal(value.move(1, 4, layout).candidate?.text, second?.text);
});

test('resume locates containing canonical page and old blank positions select the next content page', () => {
  for (const [offset, expected] of [[1, 0], [2, 5], [3, 5], [5, 5], [8, 8]] as const) {
    const value = setup(offset); value.reveal(1, layout);
    const result = value.acceptPagination(measured(chunk(value)));
    assert.equal(value.offset, offset, 'measurement cannot commit a reading position');
    assert.equal(result.candidate?.start, expected); accept(value, result.candidate); assert.equal(value.offset, expected);
  }
  const end = setup('end'); end.reveal(1, layout);
  const last = end.acceptPagination(measured(chunk(end))); assert.equal(last.candidate?.start, 8); accept(end, last.candidate);
  assert.equal(end.move(1, 2, layout).boundary, 'end');
});

test('full pagination tokens, ordering, whitespace gaps and nonempty visible pages are validated atomically', () => {
  const value = setup(); value.reveal(1, layout); const request = chunk(value), valid = measured(request);
  for (const invalid of [
    { ...valid, instanceId: 'other' }, { ...valid, documentId: valid.documentId + 1 },
    { ...valid, revealId: valid.revealId + 1 },
    { ...valid, layoutKey: 'other' }, { ...valid, jobId: valid.jobId + 1 }, { ...valid, chunkId: valid.chunkId + 1 },
    { ...valid, start: 1 }, { ...valid, cursor: 0 }, { ...valid, cursor: 10 },
    { ...valid, pages: [{ start: 0, end: 2 }, { start: 2, end: 3 }] },
    { ...valid, pages: [{ start: 0, end: 2 }, { start: 8, end: 9 }] },
    { ...valid, pages: [{ start: 5, end: 7 }, { start: 0, end: 2 }] },
    { ...valid, pages: [{ start: 0, end: 0 }] }, { ...valid, cursor: 8.5 }
  ]) assert.equal(value.acceptPagination(invalid).accepted, false);
  assert.equal(value.getProgress().total, undefined); assert.equal(value.offset, 0);
  assert.equal(value.acceptPagination(valid).accepted, true);
});

test('cover rejects late jobs and acknowledgements while retaining numeric index and accepted progress', () => {
  const value = setup(); value.reveal(1, layout); const old = chunk(value); value.cover();
  assert.equal(value.acceptPagination(measured(old)).accepted, false); assert.equal(value.nextPaginationChunk(), undefined);
  value.reveal(2, layout); const fresh = chunk(value); assert.ok(fresh.jobId > old.jobId);
  const first = value.acceptPagination(measured(fresh)).candidate; accept(value, first);
  const next = value.move(1, 3, layout).candidate; value.cover(); assert.ok(next); assert.equal(value.accept(next), false);
  assert.equal(value.getProgress().current, 1); assert.equal(value.getProgress().total, 3);
  assert.deepEqual(value.move(1, 4, layout), {}); assert.equal(value.reveal(5, layout)?.start, 0);
  assert.equal(value.nextPaginationChunk(), undefined);
});

test('partial measured batches refetch 4096 graphemes from the first unprocessed position', () => {
  const value = setup(5000, '汉'.repeat(10000)); value.reveal(1, layout); const first = chunk(value);
  assert.equal(first.end - first.start, 4096); assert.equal(value.nextPaginationChunk(), undefined);
  assert.equal(value.acceptPagination(measured(first, [{ start: 0, end: 3 }, { start: 3, end: 7 }], 7)).accepted, true);
  const second = chunk(value); assert.equal(second.start, 7); assert.equal(second.end, 4103);
  assert.equal(value.offset, 5000); assert.equal(value.getProgress().current, undefined);
});

test('exact canonical acceptance rejects truncation, wrong layout and pure whitespace', () => {
  const value = setup(); value.reveal(1, layout); const page = value.acceptPagination(measured(chunk(value))).candidate!;
  assert.equal(value.accept({ ...page, end: 1 }), false);
  assert.equal(value.accept({ ...page, layoutKey: 'other' }), false);
  assert.equal(value.accept(page), true); assert.equal(value.confirmedEnd, 2);
  value.reveal(2, { ...layout, key: 'resized' });
  assert.equal(value.getProgress().current, undefined); assert.equal(value.getProgress().total, undefined);
  assert.equal(value.accept(page), false);
});

test('pure index stores immutable numeric ranges and never accepts a skipped visible letter', () => {
  assert.equal(typeof pagination.PageIndex, 'function', 'pure canonical page index is exported');
  const value = new pagination.PageIndex(new ReadingBuffer('A\n\n　 B\n\nC'));
  assert.equal(value.append(0, 9, [{ start: 0, end: 2 }, { start: 8, end: 9 }]), false);
  assert.equal(value.append(0, 9, ranges), true);
  const saved = value.ranges; saved[0].start = 8;
  assert.equal(value.ranges[0].start, 0); assert.equal(value.locate(3), 1); assert.equal(value.complete, true);
});

test('a combining mark attached to a space is visible content rather than a blank separator', () => {
  const value = new pagination.PageIndex(new ReadingBuffer('A\n \u0301B'));
  assert.equal(value.append(0, 4, [{ start: 0, end: 2 }, { start: 2, end: 4 }]), true);
  assert.equal(value.locate(2), 1);
});

test('standalone invisible Unicode separators cannot form a page or hide skipped visible content', () => {
  const source = new ReadingBuffer('A\u200b\u200c\u200d\u2060\ufe0fB');
  const index = new pagination.PageIndex(source);
  const units = [...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment('A\u200b\u200c\u200d\u2060\ufe0fB')];
  const last = units.length - 1;
  assert.equal(index.append(0, source.length, [{ start: 0, end: 1 }, { start: 1, end: last }, { start: last, end: source.length }]), false);
  assert.equal(index.append(0, source.length, [{ start: 0, end: 1 }, { start: last, end: source.length }]), true);
  assert.equal(index.count, 2);
  const visible = new pagination.PageIndex(new ReadingBuffer('A👩‍💻e\u0301B'));
  assert.equal(visible.append(0, 4, [{ start: 0, end: 1 }, { start: 3, end: 4 }]), false);
  assert.equal(visible.append(0, 4, [{ start: 0, end: 2 }, { start: 2, end: 4 }]), true);
});

test('a document containing only invisible separators has no readable page or pending measurement', () => {
  const value = new ReadingSession('\u200b\u200c\u200d\u2060\ufe0f');
  value.attach('view');
  assert.equal(value.loaded, false);
  assert.equal(value.reveal(1, layout), undefined);
  assert.equal(value.nextPaginationChunk(), undefined);
  assert.equal(value.visible, false);
});

test('controller only pumps active jobs, preserves accepted numbers on cover, and resumes from cached metadata', async () => {
  const value = new ReadingSession('A\n\n　 B\n\nC');
  const emitted: any[] = [];
  const controller = new pagination.PaginationController(value, message => emitted.push(message));
  controller.attach('view', layout);
  assert.ok(!emitted.some(message => message.type === 'pagination-chunk'));
  controller.reveal(10, layout);
  const first = emitted.filter(message => message.type === 'pagination-chunk').at(-1);
  assert.equal(first.revealId, 10);
  controller.cover(); const count = emitted.length; controller.measure(measured(first));
  assert.equal(emitted.length, count); assert.equal(value.offset, 0);
  controller.reveal(11, layout);
  const fresh = emitted.filter(message => message.type === 'pagination-chunk').at(-1);
  controller.measure(measured(fresh));
  const page = emitted.filter(message => message.type === 'excerpt').at(-1);
  assert.equal(value.getProgress().current, undefined);
  assert.equal(controller.accept(page), true);
  controller.cover(); controller.progress();
  const progress = emitted.at(-1); assert.equal(progress.current, 1); assert.equal(progress.total, 3);
  const chunks = emitted.filter(message => message.type === 'pagination-chunk').length;
  controller.reveal(12, layout);
  assert.equal(emitted.filter(message => message.type === 'pagination-chunk').length, chunks);
  assert.equal(emitted.filter(message => message.type === 'excerpt').at(-1).text, 'A\n');
});

test('waiting navigation resolves one newly indexed page without queuing or moving saved position', () => {
  const value = setup(0, 'ABC'); value.reveal(1, layout);
  const first = chunk(value);
  const page = value.acceptPagination(measured(first, [{ start: 0, end: 2 }], 2)).candidate!;
  accept(value, page); assert.deepEqual(value.move(1, 2, layout), {});
  assert.deepEqual(value.move(1, 3, layout), {});
  const next = chunk(value);
  const result = value.acceptPagination(measured(next, [{ start: 2, end: 3 }], 3));
  assert.equal(result.candidate?.text, 'C'); assert.equal(value.offset, 0);
  accept(value, result.candidate); assert.equal(value.move(1, 4, layout).boundary, 'end');
});
