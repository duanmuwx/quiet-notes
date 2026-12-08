import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';

async function harness(seed: [string, any][] = [], config: Record<string, unknown> = {}) {
  const Module = require('node:module'), originalLoad = Module._load;
  const handlers = new Map<string, () => Promise<unknown>>();
  const messages: any[] = [], executed: string[] = [], notices: string[] = [], picks: unknown[] = [];
  const state = new Map(seed), secrets = new Map();
  const files = new Map([['audit://local.txt', '甲乙丙丁戊己庚辛壬癸'.repeat(20)]]);
  const disposable = { dispose() {} };
  let registered: any;
  const uri = (value: string): any => ({ fsPath: value, toString: () => value });
  const editor = { document: { uri: uri('audit://worker.ts'), languageId: 'typescript', lineCount: 3, lineAt: (n: number) => ({ text: ['const value = 1;', 'return value;', '// done'][n] }) }, selection: { active: { line: 0 } } };
  const vscode = {
    Uri: { joinPath: (base: any, ...parts: string[]) => uri(path.join(base.fsPath, ...parts)), parse: uri },
    commands: { registerCommand(id: string, fn: () => Promise<unknown>) { handlers.set(id, fn); return disposable; }, async executeCommand(id: string) { executed.push(id); } },
    window: {
      activeTextEditor: editor, state: { focused: true },
      registerWebviewViewProvider(_id: string, value: any) { registered = value; return disposable; },
      onDidChangeWindowState() { return disposable; }, onDidChangeActiveTextEditor() { return disposable; }, onDidChangeTextEditorSelection() { return disposable; },
      async showErrorMessage(message: string) { notices.push(message); }, async showInformationMessage(message: string) { notices.push(message); },
      async showQuickPick(options: any) { picks.push(options); return undefined; },
      async withProgress(_options: any, task: () => unknown) { return task(); }
    },
    workspace: {
      getConfiguration() { return { get: (key: string, fallback: unknown) => key in config ? config[key] : fallback }; }, onDidChangeConfiguration() { return disposable; },
      fs: { async readFile(file: any) { return files.has(file.fsPath) ? Buffer.from(files.get(file.fsPath)!) : readFile(file.fsPath); }, async stat() { return { size: 1000 }; } }
    },
    ProgressLocation: { Window: 10 }
  };
  const context: any = {
    extensionUri: uri(process.cwd()), subscriptions: [],
    globalState: { get: (key: string) => state.get(key), async update(key: string, value: unknown) { value === undefined ? state.delete(key) : state.set(key, value); } },
    secrets: { async get(key: string) { return secrets.get(key); }, async store(key: string, value: string) { secrets.set(key, value); }, async delete(key: string) { secrets.delete(key); } }
  };
  Module._load = function(name: string, ...args: any[]) { return name === 'vscode' ? vscode : originalLoad.call(this, name, ...args); };
  let extension: any;
  try { delete require.cache[require.resolve('../src/extension.ts')]; extension = require('../src/extension.ts'); } finally { Module._load = originalLoad; }
  await extension.activate(context);
  const view: any = {
    visible: true,
    webview: { cspSource: 'vscode-webview://audit', asWebviewUri: (v: any) => v.toString(), async postMessage(m: any) { messages.push(m); return true; }, onDidReceiveMessage() { return disposable; } },
    onDidChangeVisibility() { return disposable; }, onDidDispose() { return disposable; }
  };
  await registered.resolveWebviewView(view);
  const measuredChunks = new Set<number>();
  const measurePending = async () => {
    for (let step = 0; step < 1000; step++) {
      const chunk = messages.find(m => m.type === 'pagination-chunk' && !measuredChunks.has(m.chunkId));
      if (!chunk) return;
      measuredChunks.add(chunk.chunkId);
      const units = [...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(chunk.text)].map(x => x.segment);
      const pages = []; let cursor = 0;
      while (cursor < units.length) {
        while (cursor < units.length && /^\s+$/u.test(units[cursor])) cursor++;
        if (cursor === units.length || (chunk.end < chunk.total && units.length - cursor < 8)) break;
        const start = cursor; cursor = Math.min(units.length, cursor + 8);
        pages.push({ start: chunk.start + start, end: chunk.start + cursor });
      }
      await registered.onMessage({ ...chunk, type: 'pagination-result', cursor: chunk.start + cursor, pages });
    }
    assert.fail('renderer fixture did not finish its bounded index');
  };
  const message = async (type: string, data: object = {}) => {
    await registered.onMessage({ layoutKey: 'audit-layout', ...data, type, instanceId: 'view-a' });
    if (type === 'reveal' || type === 'move') await measurePending();
  };
  await message('ready', { columns: 8, lines: 2 });
  return { provider: registered, extension, handlers, messages, executed, notices, picks, state, files, view, vscode, message, measurePending };
}

function deferFirstFocus(h: Awaited<ReturnType<typeof harness>>) {
  let release!: () => void, entered!: () => void, first = true;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const execute = h.vscode.commands.executeCommand;
  h.vscode.commands.executeCommand = async id => {
    await execute(id);
    if (id === 'quietNotes.reader.focus' && first) { first = false; entered(); await waiting; }
  };
  return { release, started };
}

async function revealNewDemo(h: Awaited<ReturnType<typeof harness>>): Promise<number> {
  await h.provider.demo();
  await h.message('reveal', { requestId: 77 });
  assert.equal(h.provider.session.visible, true);
  return h.provider.session.documentId;
}

test('canonical pagination measurements do not persist until an exact displayed page is accepted', async () => {
  const h = await harness();
  await h.provider.onMessage({ type: 'reveal', instanceId: 'view-a', requestId: 800, columns: 8, layoutKey: 'audit-layout' });
  const chunk = h.messages.filter(m => m.type === 'pagination-chunk').at(-1);
  assert.ok(chunk, 'host must request canonical measurements through the independent channel');
  assert.equal(chunk.layoutKey, 'audit-layout');
  await h.provider.onMessage({ ...chunk, type: 'pagination-result', cursor: 8, pages: [{ start: 0, end: 8 }] });
  assert.equal(h.state.has('quietNotes.lastDemoDocument.v2'), false);
  assert.equal(h.provider.session.offset, 0);
  const page = h.messages.filter(m => m.type === 'excerpt').at(-1);
  assert.equal(page.start, 0); assert.equal(page.end, 8);
  await h.provider.onMessage({ ...page, type: 'accepted', end: 7 });
  assert.equal(h.state.has('quietNotes.lastDemoDocument.v2'), false);
  await h.provider.onMessage({ ...page, type: 'accepted' });
  assert.equal(h.state.get('quietNotes.lastDemoDocument.v2').offset, 0);
  assert.equal(h.messages.filter(m => m.type === 'progress').at(-1).current, 1);
  await h.extension.deactivate();
});

test('recreated views receive cached page digits after the document status handshake', async () => {
  const h = await harness();
  await h.message('reveal', { requestId: 801 });
  const page = h.messages.filter(m => m.type === 'excerpt').at(-1);
  await h.provider.onMessage({ ...page, type: 'accepted' });
  h.messages.length = 0;
  await h.provider.onMessage({ type: 'ready', instanceId: 'view-b', layoutKey: 'audit-layout', columns: 8 });
  let documentId: number | undefined, usableProgress: any;
  for (const message of h.messages) {
    if (message.type === 'status') documentId = message.documentId;
    if (message.type === 'progress' && message.instanceId === 'view-b' && message.documentId === documentId) usableProgress = message;
  }
  assert.equal(usableProgress?.current, 1);
  assert.ok(usableProgress?.total > 1);
  await h.extension.deactivate();
});

test('recreated views keep nondefault-layout digits through the temporary default ready handshake', async () => {
  const h = await harness([], { lines: 1, fontSize: 18, textStyle: 'comment' });
  const layoutKey = 'configured-comment-18px-1line';
  await h.message('capacity', { layoutKey, columns: 8 });
  await h.message('reveal', { requestId: 810, layoutKey });
  const first = h.messages.filter(m => m.type === 'excerpt').at(-1);
  await h.provider.onMessage({ ...first, type: 'accepted' });
  await h.message('move', { direction: 1, requestId: 811, layoutKey });
  const second = h.messages.filter(m => m.type === 'excerpt').at(-1);
  await h.provider.onMessage({ ...second, type: 'accepted' });
  const cached = h.provider.session.getProgress();
  assert.equal(cached.current, 2);
  assert.ok(cached.total > 2);

  h.messages.length = 0;
  // Fresh renderer JavaScript announces its plain / 2-line / 14px defaults
  // before it receives and applies the host's real persisted configuration.
  await h.provider.onMessage({ type: 'ready', instanceId: 'view-b', layoutKey: 'temporary-plain-14px-2lines', columns: 40 });
  assert.deepEqual(h.messages.find(m => m.type === 'config').config, h.provider.config);
  assert.equal(h.provider.session.layoutKey, layoutKey);
  assert.equal(h.provider.session.getProgress().current, 2);
  assert.equal(h.provider.session.getProgress().total, cached.total);
  const finalStatus = h.messages.map(m => m.type).lastIndexOf('status');
  assert.ok(h.messages.slice(finalStatus + 1).some(m => m.type === 'progress' && m.instanceId === 'view-b' && m.layoutKey === layoutKey && m.current === 2 && m.total === cached.total));

  await h.provider.onMessage({ type: 'capacity', instanceId: 'view-b', layoutKey, columns: 8 });
  assert.equal(h.provider.session.getProgress().current, 2);
  assert.equal(h.provider.session.getProgress().total, cached.total);
  assert.ok(!h.messages.some(m => m.type === 'pagination-chunk' || m.type === 'excerpt'));
  await h.provider.onMessage({ type: 'reveal', instanceId: 'view-b', requestId: 1, layoutKey, columns: 8 });
  assert.equal(h.messages.filter(m => m.type === 'excerpt').at(-1).text, second.text);
  assert.ok(!h.messages.some(m => m.type === 'pagination-chunk'));
  await h.extension.deactivate();
});

test('chapter metadata weights neutral book progress and local sources remove it', async () => {
  const h = await harness();
  const chapters = [{ uid: 'a', title: 'Hidden A', index: 0, wordCount: 100 }, { uid: 'b', title: 'Hidden B', index: 1, wordCount: 300 }];
  h.provider.client = { async credentials() { return { userVid: 'audit' }; }, async chapterText() { return '甲乙丙丁戊己庚辛壬癸一二三四五六'; } };
  await h.provider.loadChapter({ bookId: 'book', title: 'Private Book', author: 'Private Author' }, chapters, 1);
  await h.message('reveal', { requestId: 802 });
  const page = h.messages.filter(m => m.type === 'excerpt').at(-1);
  await h.provider.onMessage({ ...page, type: 'accepted' });
  const progress = h.messages.filter(m => m.type === 'progress').at(-1);
  assert.equal(progress.current, 1); assert.equal(progress.total, 2); assert.equal(progress.bookPercent, 62);
  assert.ok(!/Private|Hidden|微信读书/.test(JSON.stringify(progress)));
  await h.message('cover');
  assert.equal(h.provider.session.visible, false);
  assert.equal(h.state.get('quietNotes.lastRealDocument.v2').offset, 0);
  await h.provider.local({ fsPath: 'audit://local.txt', toString: () => 'audit://local.txt' });
  await h.message('reveal', { requestId: 803 });
  const localPage = h.messages.filter(m => m.type === 'excerpt').at(-1);
  await h.provider.onMessage({ ...localPage, type: 'accepted' });
  assert.equal(h.messages.filter(m => m.type === 'progress').at(-1).bookPercent, undefined);
  await h.extension.deactivate();
});

test('a fresh session resumes the last actually displayed local page', async () => {
  const first = await harness();
  await first.provider.local({ fsPath: 'audit://local.txt', toString: () => 'audit://local.txt' });
  await first.message('reveal', { requestId: 804 });
  await first.provider.onMessage({ ...first.messages.filter(m => m.type === 'excerpt').at(-1), type: 'accepted' });
  await first.message('move', { requestId: 805, direction: 1 });
  const secondPage = first.messages.filter(m => m.type === 'excerpt').at(-1);
  await first.provider.onMessage({ ...secondPage, type: 'accepted' });
  const seed = [...first.state] as [string, any][];
  await first.extension.deactivate();
  const resumed = await harness(seed);
  assert.equal(resumed.provider.session.offset, 8);
  assert.ok(!resumed.messages.some(m => m.type === 'excerpt'));
  await resumed.message('reveal', { requestId: 806 });
  const restoredPage = resumed.messages.filter(m => m.type === 'excerpt').at(-1);
  assert.equal(restoredPage.text, secondPage.text);
  await resumed.provider.onMessage({ ...restoredPage, type: 'accepted' });
  assert.equal(resumed.messages.filter(m => m.type === 'progress').at(-1).current, 2);
  await resumed.extension.deactivate();
});

test('stale local focus completion neither reads nor replaces or covers a newer demo', async () => {
  const h = await harness(), focus = deferFirstFocus(h);
  let stats = 0;
  h.vscode.workspace.fs.stat = async () => { stats++; return { size: 100 }; };
  const loading = h.provider.local({ fsPath: 'audit://local.txt', toString: () => 'audit://local.txt' });
  await focus.started;
  const documentId = await revealNewDemo(h), focuses = h.messages.filter(m => m.type === 'focus').length;
  focus.release(); await loading;
  assert.equal(stats, 0, 'an obsolete source intent must stop before file I/O');
  assert.equal(h.provider.descriptor.source, 'demo');
  assert.equal(h.provider.session.documentId, documentId);
  assert.equal(h.provider.session.visible, true);
  assert.equal(h.messages.filter(m => m.type === 'focus').length, focuses);
  await h.extension.deactivate();
});

test('stale chapter selection focus completion cannot fetch over a newer revealed demo', async () => {
  const h = await harness(), focus = deferFirstFocus(h);
  let reads = 0;
  h.provider.client = { loggedIn: true, async chapters() { return [{ uid: 'a', title: 'A' }]; },
    async credentials() { return { userVid: 'audit' }; }, async chapterText() { reads++; return '旧章节'; } };
  (h.vscode.window as any).showQuickPick = async () => ({ position: 0 });
  const loading = h.provider.chooseChapter({ bookId: 'audit', title: 'Private', author: '' });
  await focus.started;
  const documentId = await revealNewDemo(h);
  focus.release(); await loading;
  assert.equal(reads, 0);
  assert.equal(h.provider.descriptor.source, 'demo');
  assert.equal(h.provider.session.documentId, documentId);
  assert.equal(h.provider.session.visible, true);
  await h.extension.deactivate();
});

test('stale resume focus completion cannot restore over a newer revealed demo', async () => {
  const h = await harness([['quietNotes.lastDocument.v1', { source: 'local', uri: 'audit://local.txt', offset: 4 }]]);
  const focus = deferFirstFocus(h);
  (h.vscode.window as any).showQuickPick = async () => ({ action: 'resume' });
  const loading = h.provider.chooseSource();
  await focus.started;
  const documentId = await revealNewDemo(h);
  focus.release(); await loading;
  assert.equal(h.provider.descriptor.source, 'demo');
  assert.equal(h.provider.session.documentId, documentId);
  assert.equal(h.provider.session.visible, true);
  await h.extension.deactivate();
});

test('a stale chapter directory continuation cannot open a picker or source focus', async () => {
  const h = await harness();
  let release!: (chapters: object[]) => void;
  const waiting = new Promise<object[]>(resolve => { release = resolve; });
  h.provider.client = { loggedIn: true, async chapters() { return waiting; } };
  const loading = h.provider.chooseChapter({ bookId: 'audit', title: 'Private', author: '' });
  await revealNewDemo(h);
  const focuses = h.executed.length;
  release([{ uid: 'a', title: 'A' }]); await loading;
  assert.equal(h.picks.length, 0);
  assert.equal(h.executed.length, focuses);
  assert.equal(h.provider.session.visible, true);
  await h.extension.deactivate();
});

for (const stage of ['shelf', 'chapters', 'link'] as const) {
  test(`a stale ${stage} lookup failure cannot cover the newer selected source`, async () => {
    const h = await harness();
    let reject!: (error: Error) => void, entered!: () => void;
    const waiting = new Promise<never>((_resolve, fail) => { reject = fail; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const book = { bookId: 'audit', title: 'Private', author: '' };
    const obsolete = () => { entered(); return waiting; };
    h.provider.client = {
      loggedIn: true, books: stage === 'shelf' ? obsolete : async () => [book],
      chapters: obsolete, bookFromLink: obsolete
    };
    (h.vscode.window as any).showQuickPick = async () => stage === 'link' ? { action: 'link' } : { book };
    (h.vscode.window as any).showInputBox = async () => 'https://weread.qq.com/web/reader/audit';
    const loading = h.handlers.get(stage === 'link' ? 'quietNotes.source' : 'quietNotes.shelf')!();
    await started;
    const documentId = await revealNewDemo(h);
    reject(new Error('obsolete connection failed')); await loading;
    assert.equal(h.provider.descriptor.source, 'demo');
    assert.equal(h.provider.session.documentId, documentId);
    assert.equal(h.provider.session.visible, true);
    assert.equal(h.provider.retryAction, undefined);
    assert.equal(h.messages.filter(m => m.type === 'status').at(-1).message, '就绪');
    await h.extension.deactivate();
  });
}

test('opening restores a legacy local position covered with editor context and DOM focus', async () => {
  const h = await harness([['quietNotes.lastDocument.v1', { source: 'local', uri: 'audit://local.txt', offset: 4 }]]);
  await h.handlers.get('quietNotes.open')!();
  assert.equal(h.provider.session.offset, 4);
  assert.equal(h.provider.session.loaded, true);
  assert.ok(h.messages.some(m => m.type === 'focus'));
  assert.ok(h.messages.some(m => m.type === 'context' && /worker\.ts/.test(m.context.label) && m.context.lines[0] === 'const value = 1;'));
  assert.ok(!h.messages.some(m => m.type === 'excerpt'));
  assert.equal(h.picks.length, 0);
  await h.extension.deactivate();
});

test('only accepted visible windows advance; hidden and stale messages do nothing', async () => {
  const h = await harness();
  await h.message('reveal', { requestId: 10, columns: 8 });
  const first = h.messages.filter(m => m.type === 'excerpt').at(-1);
  assert.equal(first.instanceId, 'view-a');
  await h.provider.onMessage({ ...first, type: 'accepted', start: first.start, end: first.start + 8 });
  await h.message('move', { direction: 1, requestId: 11, columns: 8 });
  const second = h.messages.filter(m => m.type === 'excerpt').at(-1);
  assert.equal(h.provider.session.offset, 0);
  await h.message('cover');
  await h.provider.onMessage({ ...second, type: 'accepted', start: second.start, end: second.start + 8 });
  await h.message('move', { direction: 1, requestId: 12, columns: 8 });
  assert.equal(h.provider.session.offset, 0);
  assert.equal(h.state.get('quietNotes.lastRealDocument.v2'), undefined);
  await h.extension.deactivate();
});

test('failed chapter transition preserves content and cursor with only neutral feedback', async () => {
  const h = await harness();
  const chapters = [{ uid: 'a', title: 'A', index: 0 }, { uid: 'b', title: 'B', index: 1 }];
  h.provider.client = { loggedIn: true, async credentials() { return { version: 1, jar: { cookies: [] }, userVid: 'audit', accountName: '' }; }, async chapterText(_book: string, chapter: any) { if (chapter.uid === 'b') throw new Error('微信读书 token=private'); return '上章'; } };
  await h.provider.loadChapter({ bookId: 'audit', title: 'Private Book', author: '' }, chapters, 0);
  await h.message('reveal', { requestId: 1 });
  const first = h.messages.filter(m => m.type === 'excerpt').at(-1);
  await h.provider.onMessage({ ...first, type: 'accepted', start: first.start, end: first.end });
  await h.message('move', { direction: 1, requestId: 2 });
  assert.equal(h.provider.session.loaded, true);
  assert.equal(h.provider.session.offset, 0);
  assert.equal(h.notices.length, 0);
  const status = h.messages.filter(m => m.type === 'status').at(-1);
  assert.ok(!/微信|private|Private Book/.test(status.message));
  assert.equal(status.retry, true);
  await h.extension.deactivate();
});

test('missing local restoration stays covered without a picker or source notification', async () => {
  const h = await harness([['quietNotes.lastDocument.v1', { source: 'local', uri: 'audit://missing.txt', offset: 4 }]]);
  await h.handlers.get('quietNotes.open')!();
  assert.equal(h.picks.length, 0);
  assert.equal(h.notices.length, 0);
  assert.ok(!h.messages.some(m => m.type === 'excerpt'));
  assert.equal(h.provider.session.loaded, false);
  await h.extension.deactivate();
});

test('logout clears legacy and new positions', async () => {
  const h = await harness([['quietNotes.lastDocument.v1', { source: 'local', uri: 'audit://local.txt', offset: 4 }]]);
  await h.handlers.get('quietNotes.logout')!();
  assert.equal(h.state.has('quietNotes.lastDocument.v1'), false);
  assert.equal(h.state.has('quietNotes.lastRealDocument.v2'), false);
  assert.equal(h.provider.session.loaded, false);
  await h.extension.deactivate();
});

test('a local load completing after hide never reopens or refocuses the panel', async () => {
  const h = await harness();
  const read = h.vscode.workspace.fs.readFile;
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  h.vscode.workspace.fs.readFile = async value => { if (value.fsPath === 'audit://local.txt') await waiting; return read(value); };
  const loading = h.provider.local({ fsPath: 'audit://local.txt', toString: () => 'audit://local.txt' });
  await setImmediate();
  await h.provider.hide();
  const commandsAfterHide = h.executed.length;
  release(); await loading;
  assert.equal(h.executed.length, commandsAfterHide);
  assert.equal(h.provider.session.loaded, true);
  assert.ok(!h.messages.some(m => m.type === 'excerpt'));
  await h.extension.deactivate();
});

test('late remote restore cannot replace a newer manually selected source', async () => {
  const h = await harness();
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  h.provider.client = {
    loggedIn: true, async credentials() { return { userVid: 'audit' }; },
    async chapters() { await waiting; return [{ uid: 'a', title: 'A' }]; },
    async chapterText() { throw new Error('stale restore must not reach chapterText'); }
  };
  const loading = h.provider.restore({ source: 'weread', offset: 0, account: 'audit', chapterUid: 'a', book: { bookId: 'audit', title: 'Private', author: '' } });
  await setImmediate();
  await h.provider.local({ fsPath: 'audit://local.txt', toString: () => 'audit://local.txt' });
  release(); await loading;
  assert.equal(h.provider.descriptor.source, 'local');
  assert.equal(h.notices.length, 0);
  await h.extension.deactivate();
});

test('missing restored chapter never opens interactive directory selection', async () => {
  const h = await harness();
  h.provider.client = { loggedIn: true, async credentials() { return { userVid: 'audit' }; }, async chapters() { return []; } };
  await h.provider.restore({ source: 'weread', offset: 0, account: 'audit', chapterUid: 'missing', book: { bookId: 'audit', title: 'Private', author: '' } });
  assert.equal(h.picks.length, 0);
  assert.equal(h.notices.length, 0);
  assert.ok(!h.messages.some(m => m.type === 'excerpt'));
  assert.equal(h.messages.filter(m => m.type === 'status').at(-1).retry, true);
  await h.extension.deactivate();
});

test('late remote restore failure cannot cover or attach retry to a newer source', async () => {
  const h = await harness();
  let reject!: (error: Error) => void;
  const waiting = new Promise<never>((_resolve, rejectPromise) => { reject = rejectPromise; });
  h.provider.client = { loggedIn: true, async credentials() { return { userVid: 'audit' }; }, async chapters() { return waiting; } };
  const loading = h.provider.restore({ source: 'weread', offset: 0, account: 'audit', chapterUid: 'a', book: { bookId: 'audit', title: 'Private', author: '' } });
  await setImmediate();
  await h.provider.local({ fsPath: 'audit://local.txt', toString: () => 'audit://local.txt' });
  await h.message('reveal', { requestId: 44 });
  assert.equal(h.provider.session.visible, true);
  reject(new Error('old request failed')); await loading;
  assert.equal(h.provider.session.visible, true);
  assert.equal(h.provider.retryAction, undefined);
  assert.equal(h.messages.filter(m => m.type === 'status').at(-1).message, '就绪');
  await h.extension.deactivate();
});

test('late account check cannot replace newer source status', async () => {
  const h = await harness();
  let resolve!: (value: object) => void;
  const waiting = new Promise<object>(done => { resolve = done; });
  h.provider.client = { loggedIn: true, async credentials() { return waiting; } };
  const loading = h.provider.restore({ source: 'weread', offset: 0, account: 'audit', chapterUid: 'a', book: { bookId: 'audit', title: 'Private', author: '' } });
  await setImmediate();
  await h.provider.local({ fsPath: 'audit://local.txt', toString: () => 'audit://local.txt' });
  resolve({ userVid: 'other' }); await loading;
  assert.equal(h.provider.retryAction, undefined);
  assert.equal(h.messages.filter(m => m.type === 'status').at(-1).message, '就绪');
  await h.extension.deactivate();
});
