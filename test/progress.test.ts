import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimatedBookPercent } from '../src/progress';

test('book progress weights chapter words rather than chapter count', () => {
  const chapters = [{ uid: 'a', wordCount: 100 }, { uid: 'b', wordCount: 300 }];
  assert.equal(estimatedBookPercent(chapters, 'a', 0), 0);
  assert.equal(estimatedBookPercent(chapters, 'a', 1), 25);
  assert.equal(estimatedBookPercent(chapters, 'b', 0.5), 62);
  assert.equal(estimatedBookPercent(chapters, 'b', 1), 100);
});

test('unreliable word counts never produce a fabricated book percentage', () => {
  for (const chapters of [[], [{ uid: 'a' }], [{ uid: 'a', wordCount: NaN }],
    [{ uid: 'a', wordCount: 0 }], [{ uid: 'a', wordCount: -1 }],
    [{ uid: 'a', wordCount: 1 }, { uid: 'b' }],
    [{ uid: 'a', wordCount: 1 }, { uid: 'a', wordCount: 1 }],
    [{ uid: 'a', wordCount: Number.MAX_SAFE_INTEGER }, { uid: 'b', wordCount: 1 }]]) {
    assert.equal(estimatedBookPercent(chapters, 'a', 0.5), undefined);
  }
  assert.equal(estimatedBookPercent([{ uid: 'a', wordCount: 100 }], 'unknown', 0.5), undefined);
  for (const ratio of [NaN, Infinity, -0.1, 1.1]) {
    assert.equal(estimatedBookPercent([{ uid: 'a', wordCount: 100 }], 'a', ratio), undefined);
  }
});
