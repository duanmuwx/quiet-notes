export interface ReadingLocation {
  source: 'demo' | 'local' | 'weread';
  offset: number;
  uri?: string;
  book?: { bookId: string; title: string; author: string };
  chapterUid?: string;
  account?: string;
}

export interface StateStorage {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): PromiseLike<void>;
}

export const LEGACY_LOCATION_KEY = 'quietNotes.lastDocument.v1';
export const REAL_LOCATION_KEY = 'quietNotes.lastRealDocument.v2';
export const DEMO_LOCATION_KEY = 'quietNotes.lastDemoDocument.v2';
export const LOCATION_MIGRATION_KEY = 'quietNotes.locationMigration.v2';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Only accept exact, safe offsets; the text owner handles text-length clamping. */
function snapshot(value: unknown): ReadingLocation | undefined {
  if (!record(value) || typeof value.offset !== 'number' || !Number.isSafeInteger(value.offset) || value.offset < 0) return undefined;
  const offset = value.offset;
  if (value.source === 'demo') return { source: 'demo', offset };
  if (value.source === 'local' && nonempty(value.uri)) return { source: 'local', offset, uri: value.uri };
  if (value.source !== 'weread' || !record(value.book) || !nonempty(value.book.bookId)
    || typeof value.book.title !== 'string' || typeof value.book.author !== 'string'
    || !nonempty(value.chapterUid) || !nonempty(value.account)) return undefined;
  return {
    source: 'weread', offset,
    book: { bookId: value.book.bookId, title: value.book.title, author: value.book.author },
    chapterUid: value.chapterUid, account: value.account
  };
}

export class LocationStore {
  private initialized = false;
  private realLocation?: ReadingLocation;
  private demoLocation?: ReadingLocation;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly state: StateStorage) {}

  initialize(): Promise<void> { return this.enqueue(() => this.load()); }

  get real(): ReadingLocation | undefined { return snapshot(this.realLocation); }
  get demo(): ReadingLocation | undefined { return snapshot(this.demoLocation); }

  async save(location: ReadingLocation): Promise<void> {
    // Copy synchronously before this operation waits for any earlier state writes.
    const value = snapshot(location);
    if (!value) throw new Error('Invalid reading location.');
    return this.enqueue(async () => {
      await this.load();
      const key = value.source === 'demo' ? DEMO_LOCATION_KEY : REAL_LOCATION_KEY;
      // Keep the storage adapter from retaining the same object as our memory.
      await this.state.update(key, snapshot(value));
      if (value.source === 'demo') this.demoLocation = value;
      else this.realLocation = value;
    });
  }

  clear(): Promise<void> {
    return this.enqueue(async () => {
      this.realLocation = undefined;
      this.demoLocation = undefined;
      // Persist this first so a failed/partial deletion cannot reimport v1.
      await this.state.update(LOCATION_MIGRATION_KEY, true);
      await this.state.update(LEGACY_LOCATION_KEY, undefined);
      await this.state.update(REAL_LOCATION_KEY, undefined);
      await this.state.update(DEMO_LOCATION_KEY, undefined);
      this.initialized = true;
    });
  }

  async flush(): Promise<void> { await this.queue; }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const result = this.queue.then(operation);
    // The caller receives this operation's failure, while later work can recover.
    this.queue = result.catch(() => {});
    return result;
  }

  private async load(): Promise<void> {
    if (this.initialized) return;
    const storedReal = snapshot(this.state.get<unknown>(REAL_LOCATION_KEY));
    const storedDemo = snapshot(this.state.get<unknown>(DEMO_LOCATION_KEY));
    let real = storedReal?.source !== 'demo' ? storedReal : undefined;
    let demo = storedDemo?.source === 'demo' ? storedDemo : undefined;
    if (this.state.get<unknown>(LOCATION_MIGRATION_KEY) !== true) {
      const legacy = snapshot(this.state.get<unknown>(LEGACY_LOCATION_KEY));
      if (legacy?.source === 'demo' && !demo) {
        await this.state.update(DEMO_LOCATION_KEY, snapshot(legacy));
        demo = legacy;
      } else if (legacy && legacy.source !== 'demo' && !real) {
        await this.state.update(REAL_LOCATION_KEY, snapshot(legacy));
        real = legacy;
      }
      await this.state.update(LOCATION_MIGRATION_KEY, true);
    }
    this.realLocation = real;
    this.demoLocation = demo;
    this.initialized = true;
  }
}
