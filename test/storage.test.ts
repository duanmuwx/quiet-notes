import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocationStore, ReadingLocation, StateStorage } from '../src/storage';

const LEGACY = 'quietNotes.lastDocument.v1';
const REAL = 'quietNotes.lastRealDocument.v2';
const DEMO = 'quietNotes.lastDemoDocument.v2';
const MIGRATED = 'quietNotes.locationMigration.v2';
const local: ReadingLocation = { source: 'local', uri: 'file:///reading.md', offset: 12 };
const remote: ReadingLocation = { source: 'weread', offset: 8, book: { bookId: 'book-1', title: 'Title', author: 'Author' }, chapterUid: 'chapter-2', account: 'reader-3' };

class MemoryState implements StateStorage {
  values = new Map<string, unknown>();
  beforeUpdate?: (key: string, value: unknown) => Promise<void>;
  constructor(values: Record<string, unknown> = {}) { for (const [key, value] of Object.entries(values)) this.values.set(key, value); }
  get<T>(key: string): T | undefined { return this.values.get(key) as T | undefined; }
  async update(key: string, value: unknown): Promise<void> {
    await this.beforeUpdate?.(key, value);
    if (value === undefined) this.values.delete(key);
    else this.values.set(key, structuredClone(value));
  }
}

test('legacy real location migrates once and never replaces a newer v2 location', async () => {
  const state = new MemoryState({ [LEGACY]: local });
  const first = new LocationStore(state);
  await first.initialize();
  assert.deepEqual(first.real, { source: 'local', uri: 'file:///reading.md', offset: 12 });
  assert.equal(first.demo, undefined);
  assert.equal(state.get(MIGRATED), true);
  await first.save({ source: 'local', uri: 'file:///new.txt', offset: 29 });
  const second = new LocationStore(state);
  await second.initialize();
  assert.deepEqual(second.real, { source: 'local', uri: 'file:///new.txt', offset: 29 });
});

test('legacy demo migrates independently and demo saves preserve the real location', async () => {
  const state = new MemoryState({ [LEGACY]: { source: 'demo', offset: 5 }, [REAL]: local });
  const store = new LocationStore(state);
  await store.initialize();
  assert.deepEqual(store.demo, { source: 'demo', offset: 5 });
  await store.save({ source: 'demo', offset: 27 });
  assert.deepEqual(store.real, local);
  const reopened = new LocationStore(state);
  await reopened.initialize();
  assert.deepEqual(reopened.real, local);
  assert.deepEqual(reopened.demo, { source: 'demo', offset: 27 });
});

test('clear removes legacy and both v2 locations and persists a no-reimport marker', async () => {
  const state = new MemoryState({ [LEGACY]: local, [REAL]: local, [DEMO]: { source: 'demo', offset: 2 } });
  const store = new LocationStore(state);
  await store.initialize();
  await store.clear();
  assert.equal(store.real, undefined);
  assert.equal(store.demo, undefined);
  for (const key of [LEGACY, REAL, DEMO]) assert.equal(state.get(key), undefined);
  assert.equal(state.get(MIGRATED), true);
  // Even a legacy value left by another old version cannot be imported again.
  await state.update(LEGACY, local);
  const reopened = new LocationStore(state);
  await reopened.initialize();
  assert.equal(reopened.real, undefined);
  assert.equal(reopened.demo, undefined);
});

test('slow saves finish in order before clear and flush waits for the clear', async () => {
  const state = new MemoryState();
  const store = new LocationStore(state);
  await store.initialize();
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  state.beforeUpdate = async (key, value) => {
    if (key === REAL && (value as ReadingLocation | undefined)?.offset === 1) { entered(); await blocked; }
  };
  const first = store.save({ ...local, offset: 1 });
  await started;
  const second = store.save({ ...local, offset: 2 });
  const clear = store.clear();
  let flushed = false;
  const flush = store.flush().then(() => { flushed = true; });
  await Promise.resolve();
  assert.equal(flushed, false);
  release();
  await Promise.all([first, second, clear, flush]);
  assert.equal(state.get(REAL), undefined);
  assert.equal(store.real, undefined);
  const reopened = new LocationStore(state);
  await reopened.initialize();
  assert.equal(reopened.real, undefined);
});

test('malformed persisted locations are ignored without guessing a source', async () => {
  const malformed: unknown[] = [null, [], {}, { source: 'other', offset: 0 },
    { source: 'demo', offset: -1 }, { source: 'demo', offset: 1.5 },
    { source: 'demo', offset: NaN }, { source: 'demo', offset: Infinity },
    { source: 'demo', offset: Number.MAX_SAFE_INTEGER + 1 },
    { source: 'local', offset: 0 }, { source: 'local', offset: 0, uri: '' },
    { ...remote, book: { title: 'T', author: 'A' } }, { ...remote, chapterUid: '' },
    { ...remote, account: '' }, { ...remote, book: { bookId: 'id', title: 7, author: '' } }];
  for (const value of malformed) {
    const store = new LocationStore(new MemoryState({ [LEGACY]: value, [REAL]: value, [DEMO]: value }));
    await store.initialize();
    assert.equal(store.real, undefined);
    assert.equal(store.demo, undefined);
  }
  const misplaced = new LocationStore(new MemoryState({ [REAL]: { source: 'demo', offset: 0 }, [DEMO]: local }));
  await misplaced.initialize();
  assert.equal(misplaced.real, undefined);
  assert.equal(misplaced.demo, undefined);
});

test('invalid saves reject without replacing valid progress', async () => {
  const state = new MemoryState();
  const store = new LocationStore(state);
  await store.initialize();
  await store.save(local);
  for (const offset of [-1, 1.2, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(store.save({ ...local, offset }), /location/i);
  }
  assert.deepEqual(store.real, local);
  await store.save({ source: 'demo', offset: Number.MAX_SAFE_INTEGER });
  assert.equal(store.demo?.offset, Number.MAX_SAFE_INTEGER);
});

test('queued saves and exposed values use independent snapshots and omit text', async () => {
  const state = new MemoryState();
  const store = new LocationStore(state);
  await store.initialize();
  const input = structuredClone(remote) as ReadingLocation & { text: string };
  input.text = 'private body';
  const save = store.save(input);
  input.offset = 99;
  input.book!.title = 'mutated input';
  await save;
  assert.deepEqual(store.real, remote);
  const exposed = store.real!;
  exposed.book!.title = 'mutated output';
  exposed.offset = 100;
  assert.deepEqual(store.real, remote);
  assert.deepEqual(state.get(REAL), remote);
  const persisted = state.get<ReadingLocation>(REAL)!;
  persisted.book!.author = 'mutated storage';
  assert.deepEqual(store.real, remote);
  const restored = new LocationStore(new MemoryState({ [REAL]: { ...remote, text: 'private body' }, [MIGRATED]: true }));
  await restored.initialize();
  assert.deepEqual(restored.real, remote);
});

test('a rejected state write propagates but later save and clear still complete', async () => {
  const state = new MemoryState();
  const store = new LocationStore(state);
  await store.initialize();
  let fail = true;
  state.beforeUpdate = async key => { if (key === REAL && fail) { fail = false; throw new Error('disk unavailable'); } };
  await assert.rejects(store.save(local), /disk unavailable/);
  assert.equal(store.real, undefined);
  await store.save(remote);
  assert.deepEqual(store.real, remote);
  await store.clear();
  await store.flush();
  assert.equal(state.get(REAL), undefined);
});
