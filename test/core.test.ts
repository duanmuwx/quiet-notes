import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReadingBuffer, ReadingSession, RevealGate } from '../src/core';
import type { Layout, WindowCandidate } from '../src/contracts';

const layout: Layout = { columns: 10, lines: 2, key: 'normal' };
function measure(value: ReadingSession, size = 7): WindowCandidate | undefined {
  let candidate: WindowCandidate | undefined;
  for (let request = value.nextPaginationChunk(); request; request = value.nextPaginationChunk()) {
    const units = [...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(request.text)].map(x => x.segment);
    const pages: { start: number; end: number }[] = [];
    let cursor = 0;
    while (cursor < units.length) {
      while (cursor < units.length && /^\s+$/u.test(units[cursor])) cursor++;
      if (cursor === units.length) break;
      const start = cursor; cursor = Math.min(units.length, cursor + size);
      pages.push({ start: request.start + start, end: request.start + cursor });
    }
    const result = value.acceptPagination({ ...request, pages, cursor: request.end });
    assert.equal(result.accepted, true); candidate ??= result.candidate;
  }
  return candidate;
}
function prepared(text: string, offset: number | 'end' = 0, size = 7) {
  const value = new ReadingSession(text, offset); value.attach('view-1');
  assert.equal(value.reveal(1, layout), undefined);
  const first = measure(value, size); assert.ok(first); return { value, first };
}

test('navigation has one pending actual display and commits only its whole canonical range', () => {
  const { value, first } = prepared('一二三四五六七八九十甲乙丙丁戊己庚辛壬癸');
  assert.deepEqual(value.move(1, 2, layout), {});
  assert.equal(value.accept({ ...first, end: 6 }), false);
  assert.equal(value.accept(first), true);
  const second = value.move(1, 3, layout).candidate!;
  assert.equal(second.start, 7); assert.equal(value.offset, 0);
  assert.deepEqual(value.move(1, 4, layout), {});
  assert.equal(value.accept(second), true); assert.equal(value.offset, 7);
  assert.equal(value.move(1, 5, layout).candidate?.start, 14);
});

test('cover freezes committed location and rejects late display acknowledgements', () => {
  const { value, first } = prepared('汉'.repeat(50)); value.accept(first);
  const next = value.move(1, 2, layout).candidate!; value.cover();
  assert.equal(value.visible, false); assert.equal(value.accept(next), false); assert.equal(value.offset, 0);
  assert.deepEqual(value.move(1, 3, layout), {});
  assert.equal(value.reveal(4, layout)?.start, 0);
});

test('display acceptance validates all authority fields and rejects mutated caller candidates', () => {
  const { value, first } = prepared('汉'.repeat(50));
  for (const wrong of [{ instanceId: 'other' }, { documentId: first.documentId + 1 }, { requestId: 2 },
    { windowId: first.windowId + 1 }, { layoutKey: 'wrong' }, { start: 1 }, { end: 0 }, { end: NaN }, { end: first.end + 1 }])
    assert.equal(value.accept({ ...first, ...wrong }), false);
  const correct = { ...first }; first.end = 100;
  assert.equal(value.accept(first), false); assert.equal(value.accept(correct), true); assert.equal(value.accept(correct), false);
});

test('view, document, reveal and layout generations invalidate earlier windows', () => {
  const { value, first } = prepared('汉'.repeat(30));
  value.attach('view-2'); assert.equal(value.accept(first), false);
  const second = value.reveal(2, layout)!; assert.equal(second.instanceId, 'view-2'); assert.ok(second.windowId > first.windowId);
  const third = value.reveal(3, layout)!; assert.equal(value.accept(second), false);
  const documentId = value.documentId; value.setDocument('新内容', 1); assert.ok(value.documentId > documentId);
  assert.equal(value.accept(third), false); assert.equal(value.offset, 1);
  value.reveal(4, { ...layout, key: 'changed' }); const fresh = measure(value, 1)!;
  assert.ok(fresh.windowId > third.windowId); assert.equal(fresh.text, '内');
});

test('layout changes reflow to a containing canonical page without moving until display acknowledgement', () => {
  const { value, first } = prepared('汉'.repeat(40), 14); value.accept(first); assert.equal(value.offset, 14);
  const resized = { columns: 8, lines: 1, key: 'small' };
  assert.equal(value.reveal(2, resized), undefined); assert.equal(value.offset, 14);
  const page = measure(value, 5)!; assert.equal(page.start, 10); assert.equal(value.offset, 14);
  assert.equal(value.accept(page), true); assert.equal(value.offset, 10);
  const previous = value.move(-1, 3, resized).candidate!; assert.equal(previous.start, 5); assert.equal(previous.end, 10);
});

test('canonical forward and backward pages preserve every visible grapheme across blank separators', () => {
  const text = ('甲👩‍💻e\u0301A\n\n　乙👨‍👩‍👧‍👦xyz\n').repeat(20);
  const { value, first } = prepared(text, 0, 5); let page = first, request = 1;
  const pages: string[] = [];
  while (true) {
    assert.ok(page.text.trim()); pages.push(page.text); assert.equal(value.accept(page), true);
    const next = value.move(1, ++request, layout); if (next.boundary) { assert.equal(next.boundary, 'end'); break; }
    assert.ok(next.candidate); page = next.candidate;
  }
  assert.equal(pages.join('').replace(/\s/gu, ''), text.replace(/\s/gu, ''));
  for (let index = pages.length - 2; index >= 0; index--) {
    const previous = value.move(-1, ++request, layout).candidate!;
    assert.equal(previous.text, pages[index]); assert.equal(value.accept(previous), true);
  }
  assert.deepEqual(value.move(-1, ++request, layout), { boundary: 'start' });
});

test('reverse chapter entry and corrupt saved offsets use canonical measured pages without splitting emoji', () => {
  const { value, first } = prepared('甲\n乙\n丙\n丁\n戊', 'end', 2);
  assert.equal(first.text, '戊'); assert.equal(value.offset, 9); value.accept(first); assert.equal(value.offset, 8);
  assert.equal(value.move(1, 2, layout).boundary, 'end');
  const emoji = prepared('甲👩‍💻e\u0301乙', 1, 1); assert.equal(emoji.first.text, '👩‍💻');
  assert.equal(prepared('甲👩‍💻e\u0301乙', 999, 1).first.text, '乙');
  assert.equal(new ReadingSession('甲乙', NaN).offset, 0);
  assert.equal(new ReadingBuffer('  甲\r\n乙  ').slice(0, 3), '甲\n乙');
});

test('cover rejects late replies and earlier requests during a fresh reveal', () => {
  const gate = new RevealGate(); const first = gate.begin(); assert.equal(gate.accepts(first), true);
  gate.cover(); assert.equal(gate.accepts(first), false);
  const second = gate.begin(); assert.equal(gate.accepts(first), false); assert.equal(gate.accepts(second), true);
  gate.cover(); assert.equal(gate.visible, false);
});
