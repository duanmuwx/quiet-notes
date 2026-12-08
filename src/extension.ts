import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import QRCode from 'qrcode';
import { DEMO_TEXT, ReadingSession } from './core';
import { ContextSnapshot, Layout, ReaderConfig } from './contracts';
import { LocationStore, ReadingLocation } from './storage';
import { Chapter, Credentials, RemoteBook, WeReadClient } from './weread';
import { PaginationController } from './pagination';
import { estimatedBookPercent } from './progress';

const SECRET = 'quietNotes.weread.credentials.v1';
const integer = (value: unknown, fallback: number, min: number, max: number): number => typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.floor(value))) : fallback;

class NotesProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  readonly session = new ReadingSession();
  private readonly pagination = new PaginationController(this.session, message => this.send(message), direction => this.chapterBoundary(direction));
  private descriptor: ReadingLocation = { source: 'demo', offset: 0 };
  private readonly locations: LocationStore;
  private columns = 40;
  private layoutKey = '';
  private instanceId?: string;
  private loadSerial = 0;
  private chapters: Chapter[] = [];
  private secretsChain: Promise<void> = Promise.resolve();
  private authEpoch = 0;
  private restoreAttempted = false;
  private restorePromise?: Promise<void>;
  private wantsOpen = false;
  private pendingFocus = false;
  private busy = false;
  private retryAction?: () => Promise<void>;
  private statusMessage = '就绪';
  private lastEditor?: vscode.TextEditor;
  client = new WeReadClient();
  loginAbort?: AbortController;

  constructor(private context: vscode.ExtensionContext) { this.locations = new LocationStore(context.globalState); }
  get config(): ReaderConfig {
    const cfg = vscode.workspace.getConfiguration('quietNotes');
    const mouseInput = cfg.get<string>('mouseInput', 'area'), textStyle = cfg.get<string>('textStyle', 'plain');
    return {
      mode: cfg.get<string>('mode', 'hold') === 'toggle' ? 'toggle' : 'hold',
      mouseInput: mouseInput === 'icon' || mouseInput === 'none' ? mouseInput : 'area',
      textStyle: textStyle === 'comment' ? 'comment' : 'plain',
      lines: integer(cfg.get('lines'), 2, 1, 3), fontSize: integer(cfg.get('fontSize'), 14, 12, 20),
      autoHideSeconds: integer(cfg.get('autoHideSeconds'), 8, 2, 30)
    };
  }
  private get layout(): Layout { return { columns: this.columns, lines: this.config.lines, key: this.layoutKey || undefined }; }
  async initialize(): Promise<void> {
    await this.locations.initialize();
    const secret = await this.context.secrets.get(SECRET);
    if (secret) try { const credentials: Credentials = JSON.parse(secret); if (credentials.version === 1) this.client = new WeReadClient(credentials); } catch { /* Explicit connection is required for an unreadable secret. */ }
    if (!this.locations.real) {
      this.descriptor = this.locations.demo ?? { source: 'demo', offset: 0 };
      this.session.setDocument(DEMO_TEXT, this.descriptor.offset);
    }
    this.lastEditor = vscode.window.activeTextEditor;
  }
  async resolveWebviewView(view: vscode.WebviewView): Promise<void> {
    this.view = view;
    this.instanceId = undefined;
    view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')] };
    const nonce = randomBytes(18).toString('base64');
    const markup = new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'reader.html')));
    const css = view.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'reader.css'));
    const script = view.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'reader.js'));
    view.webview.html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.webview.cspSource}; script-src 'nonce-${nonce}';"><link rel="stylesheet" href="${css}"><title>Notes</title></head><body>${markup}<script nonce="${nonce}" src="${script}"></script></body></html>`;
    this.context.subscriptions.push(
      view.onDidChangeVisibility(() => {
        if (this.view !== view) return;
        this.cover();
        if (!view.visible) { this.wantsOpen = false; this.pendingFocus = false; }
        else void this.ensureRestored();
      }),
      view.onDidDispose(() => { if (this.view === view) { this.session.cover(); this.view = undefined; this.instanceId = undefined; this.pendingFocus = false; this.wantsOpen = false; } }),
      view.webview.onDidReceiveMessage(message => { if (this.view === view) void this.onMessage(message).catch(() => this.fail('操作未完成')); })
    );
  }
  private errorMessage(error: unknown): string { return error instanceof Error ? error.message.slice(0, 240) : '操作未完成，请重试。'; }
  private send(message: object): void {
    if ((message as { type?: string }).type === 'progress' && this.descriptor.source === 'weread' && this.session.length > 0) {
      const bookPercent = estimatedBookPercent(this.chapters, this.descriptor.chapterUid ?? '', (this.session.confirmedEnd ?? this.session.offset) / this.session.length);
      if (bookPercent !== undefined) message = { ...message, bookPercent };
    }
    void this.view?.webview.postMessage(message);
  }
  private editorContext(): ContextSnapshot {
    const editor = this.lastEditor;
    if (!editor || editor.document.isClosed) return { label: 'Notes', lines: [] };
    try {
      const line = Math.max(0, Math.min(editor.document.lineCount - 1, editor.selection.active.line));
      const name = editor.document.uri.fsPath.split(/[\\/]/).pop() || 'Notes';
      const lines: string[] = [];
      for (let n = line; n < Math.min(editor.document.lineCount, line + this.config.lines); n++) lines.push(editor.document.lineAt(n).text.slice(0, 1000));
      return { label: `${name} · ${editor.document.languageId} · Ln ${line + 1}`, lines };
    } catch { return { label: 'Notes', lines: [] }; }
  }
  updateEditor(editor?: vscode.TextEditor, changed = true): void {
    if (editor) this.lastEditor = editor;
    if (editor && changed) this.pendingFocus = false;
    if (changed) this.cover();
    else if (!this.session.visible) this.sendContext();
  }
  private sendContext(): void { this.send({ type: 'context', context: this.editorContext() }); }
  cover(): void { this.session.cover(); this.send({ type: 'cover' }); this.sendContext(); }
  blur(): void { this.pendingFocus = false; this.cover(); }
  operationFailed(): void { this.fail('操作未完成'); }
  refreshConfig(): void { this.cover(); this.send({ type: 'config', config: this.config }); this.sendContext(); this.status(); }
  private status(message = this.statusMessage): void {
    this.statusMessage = message;
    this.send({ type: 'status', loaded: this.session.loaded, busy: this.busy, documentId: this.session.documentId, message, retry: Boolean(this.retryAction) });
    this.pagination.progress();
  }
  private fail(message: string, retry?: () => Promise<void>): void {
    this.busy = false; this.retryAction = retry; this.cover(); this.status(message);
  }
  private async sourceStep<T>(task: () => PromiseLike<T>, current: () => boolean): Promise<T | undefined> {
    if (!current()) return;
    try { const value = await task(); return current() ? value : undefined; }
    catch (error) { if (current()) throw error; return undefined; }
  }
  private async save(): Promise<void> { await this.locations.save({ ...this.descriptor, offset: this.session.offset }); }
  async flush(): Promise<void> { await this.locations.flush(); await this.secretsChain; }
  private setDocument(text: string, descriptor: ReadingLocation, offset: number | 'end' = descriptor.offset): void {
    this.cover(); this.session.setDocument(text, offset, this.layout); this.descriptor = structuredClone(descriptor);
    this.busy = false; this.retryAction = undefined;
    this.pagination.reset();
    this.status(this.session.loaded ? '就绪' : '内容为空');
  }
  async show(restore = true, current: () => boolean = () => true): Promise<void> {
    this.wantsOpen = true; this.pendingFocus = true;
    try { await vscode.commands.executeCommand('quietNotes.reader.focus'); }
    catch (error) { if (current()) throw error; return; }
    if (!current()) return;
    this.cover(); this.focusIfRequested();
    if (restore) await this.ensureRestored();
  }
  private focusIfRequested(): void {
    if (this.pendingFocus && this.wantsOpen && this.instanceId && this.view?.visible && vscode.window.state.focused) {
      this.pendingFocus = false; this.send({ type: 'focus' });
    }
  }
  async hide(): Promise<void> {
    this.wantsOpen = false; this.pendingFocus = false; this.cover();
    if (this.view?.visible) await vscode.commands.executeCommand('workbench.action.closePanel');
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  }
  private async ensureRestored(): Promise<void> {
    if (this.restorePromise) return this.restorePromise;
    if (this.restoreAttempted) return;
    this.restoreAttempted = true;
    const last = this.locations.real;
    if (!last) return;
    this.restorePromise = this.restore(last).finally(() => { this.restorePromise = undefined; });
    return this.restorePromise;
  }
  private async restore(last: ReadingLocation): Promise<void> {
    const client = this.client, epoch = this.authEpoch, serial = ++this.loadSerial;
    const current = (): boolean => serial === this.loadSerial && client === this.client && epoch === this.authEpoch;
    try {
      if (last.source === 'local' && last.uri) await this.local(vscode.Uri.parse(last.uri), last.offset, true);
      else if (last.source === 'weread' && last.book) {
        if (!client.loggedIn) { this.fail('需要连接', () => this.restore(last)); return; }
        const account = (await client.credentials()).userVid;
        if (!current()) return;
        if (last.account !== account) { this.fail('需要连接', () => this.restore(last)); return; }
        this.cover(); this.busy = true; this.status('处理中');
        const chapters = await client.chapters(last.book.bookId);
        if (!current()) return;
        const index = chapters.findIndex(chapter => chapter.uid === last.chapterUid);
        if (index < 0) { this.fail('内容未找到', () => this.restore(last)); return; }
        await this.loadChapter(last.book, chapters, index, last.offset);
      }
    } catch { if (current()) this.fail('连接未完成', () => this.restore(last)); }
  }
  private async onMessage(message: any): Promise<void> {
    if (!message || typeof message.type !== 'string') return;
    if (message.type === 'ready') {
      if (typeof message.instanceId !== 'string' || !message.instanceId || message.instanceId.length > 128) return;
      this.instanceId = message.instanceId;
      // A new renderer reports its temporary defaults before receiving config.
      // Keep the last real layout until configured capacity arrives, so reopening
      // a nondefault style does not discard its verified page numbers.
      this.pagination.attach(message.instanceId, this.layout);
      this.send({ type: 'config', config: this.config }); this.sendContext(); this.status(); this.focusIfRequested();
      await this.ensureRestored(); return;
    }
    if (message.instanceId !== this.instanceId) return;
    this.columns = integer(message.columns, this.columns, 1, 240);
    if (['capacity', 'reveal', 'move'].includes(message.type) && typeof message.layoutKey === 'string') this.layoutKey = message.layoutKey;
    switch (message.type) {
      case 'capacity': this.pagination.capacity(this.layout); break;
      case 'cover': this.session.cover(); this.sendContext(); break;
      case 'reveal': {
        if (this.busy || !this.view?.visible || !vscode.window.state.focused) return;
        this.pagination.reveal(message.requestId, this.layout);
        break;
      }
      case 'move': {
        if (this.busy || !this.view?.visible || !vscode.window.state.focused) return;
        const direction = message.direction === -1 ? -1 : 1;
        await this.pagination.move(direction, message.requestId, this.layout);
        break;
      }
      case 'pagination-result': if (!this.busy && this.view?.visible && vscode.window.state.focused) this.pagination.measure(message); break;
      case 'accepted': if (!this.busy && this.view?.visible && this.pagination.accept(message)) await this.save(); break;
      case 'hide': await this.hide(); break;
      case 'source': this.cover(); await this.chooseSource(); break;
      case 'settings': this.cover(); await this.settings(); break;
      case 'help': this.cover(); await vscode.window.showInformationMessage('Notes：Alt+Q 打开，空格按住或切换显示，方向键或滚轮翻页，Esc 收起。数字为当前章节或文件的页码，隐藏后保留；~ 为按目录字数估算的全书进度，… 表示尚在分页。调整字号或宽度会重新分页，续读按正文位置保存。'); break;
      case 'retry': { const retry = this.retryAction; this.cover(); if (retry) await retry(); break; }
    }
  }
  private async chapterBoundary(direction: -1 | 1): Promise<void> {
    if (this.descriptor.source === 'weread' && this.descriptor.book) {
      const index = this.chapters.findIndex(chapter => chapter.uid === this.descriptor.chapterUid), target = index + direction;
      if (index >= 0 && target >= 0 && target < this.chapters.length) {
        await this.loadChapter(this.descriptor.book, this.chapters, target, direction < 0 ? -1 : 0); return;
      }
    }
    this.cover(); this.status(direction < 0 ? '已到起点' : '已到末尾');
  }
  async settings(): Promise<void> { this.cover(); await vscode.commands.executeCommand('workbench.action.openSettings', 'quietNotes'); }
  async demo(): Promise<void> {
    this.restoreAttempted = true; const serial = ++this.loadSerial; this.chapters = [];
    this.setDocument(DEMO_TEXT, { source: 'demo', offset: this.locations.demo?.offset ?? 0 });
    await this.show(false, () => serial === this.loadSerial);
  }
  async local(uri?: vscode.Uri, offset = 0, silent = false): Promise<void> {
    const selectionSerial = this.loadSerial;
    if (!uri) {
      const files = await this.sourceStep(() => vscode.window.showOpenDialog({ canSelectMany: false, filters: { '文本文件': ['txt', 'md', 'markdown'] }, title: '选择个人阅读文本' }), () => selectionSerial === this.loadSerial);
      if (selectionSerial !== this.loadSerial) return;
      uri = files?.[0];
    }
    if (!uri) return;
    this.restoreAttempted = true;
    const serial = ++this.loadSerial;
    const current = (): boolean => serial === this.loadSerial;
    if (!silent) await this.show(false, current);
    if (!current()) return;
    this.cover(); this.busy = true; this.status('处理中');
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (!current()) return;
      if (stat.size > 5 * 1024 * 1024) throw new Error('初版支持最大 5 MB 的文本文件。');
      const data = await vscode.workspace.fs.readFile(uri);
      if (!current()) return;
      let text: string;
      if (data[0] === 0xff && data[1] === 0xfe) text = new TextDecoder('utf-16le').decode(data);
      else { try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { text = new TextDecoder('gb18030').decode(data); } }
      if (serial !== this.loadSerial) return;
      this.chapters = []; this.setDocument(text, { source: 'local', uri: uri.toString(), offset }); await this.save();
    } catch { if (serial === this.loadSerial) this.fail('载入未完成', () => this.local(uri, offset, true)); }
  }
  private async loadChapter(book: RemoteBook, chapters: Chapter[], index: number, offset = 0): Promise<void> {
    const serial = ++this.loadSerial, client = this.client, epoch = this.authEpoch;
    const current = (): boolean => serial === this.loadSerial && client === this.client && epoch === this.authEpoch;
    this.cover(); this.busy = true; this.status('处理中');
    try {
      const text = await client.chapterText(book.bookId, chapters[index]);
      if (!current()) return;
      const account = (await client.credentials()).userVid;
      if (!current()) return;
      this.chapters = chapters;
      this.setDocument(text, { source: 'weread', book, chapterUid: chapters[index].uid, account, offset: Math.max(0, offset) }, offset === -1 ? 'end' : offset);
      await this.persistCredentials();
      if (offset !== -1) await this.save();
    } catch { if (current()) this.fail('连接未完成', () => this.loadChapter(book, chapters, index, offset)); }
  }
  async shelf(): Promise<void> {
    this.cover();
    if (!this.client.loggedIn) { await this.login(); return; }
    const serial = this.loadSerial, client = this.client, epoch = this.authEpoch;
    const current = (): boolean => serial === this.loadSerial && client === this.client && epoch === this.authEpoch;
    const books = await this.sourceStep(() => vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: '获取内容列表' }, () => client.books()), current);
    if (!current() || !books) return;
    if (!books.length) { await vscode.window.showInformationMessage('当前未返回可阅读的电子书。'); return; }
    const selected = await this.sourceStep(() => vscode.window.showQuickPick(books.map(book => ({ label: book.title, description: book.author, book })), { title: '选择微信读书电子书', matchOnDescription: true }), current);
    if (current() && selected) await this.chooseChapter(selected.book);
  }
  private async chooseChapter(book: RemoteBook, resume?: ReadingLocation): Promise<void> {
    let serial = this.loadSerial;
    const client = this.client, epoch = this.authEpoch;
    const current = (): boolean => serial === this.loadSerial && client === this.client && epoch === this.authEpoch;
    const chapters = await this.sourceStep(() => client.chapters(book.bookId), current);
    if (!current() || !chapters) return;
    if (!chapters.length) throw new Error('没有找到可阅读章节。');
    let target = resume ? chapters.findIndex(chapter => chapter.uid === resume.chapterUid) : -1;
    if (target < 0) { const selected = await this.sourceStep(() => vscode.window.showQuickPick(chapters.map((chapter, position) => ({ label: chapter.title, position })), { title: '选择章节' }), current); if (!current() || !selected) return; target = selected.position; }
    this.restoreAttempted = true;
    serial = ++this.loadSerial;
    await this.show(false, current);
    if (!current()) return;
    await this.loadChapter(book, chapters, target, resume?.offset ?? 0);
  }
  async chooseSource(): Promise<void> {
    this.cover();
    const selectionSerial = this.loadSerial;
    const last = this.locations.real;
    const options = [
      ...(last ? [{ label: '继续上次', action: 'resume' }] : []),
      { label: '示例文字', action: 'demo' }, { label: '本地 TXT / Markdown', action: 'local' },
      { label: '微信读书书架', action: 'shelf' }, { label: '粘贴微信读书阅读链接', action: 'link' },
      { label: '微信读书扫码登录', action: 'login' }, { label: '配置官方 API Key', action: 'key' },
      { label: '清除登录与阅读记录', action: 'logout' }
    ];
    const selected = await this.sourceStep(() => vscode.window.showQuickPick(options, { title: 'Notes · 内容' }), () => selectionSerial === this.loadSerial);
    if (selectionSerial !== this.loadSerial || !selected) return;
    if (selected.action === 'demo') await this.demo();
    else if (selected.action === 'local') await this.local();
    else if (selected.action === 'shelf') await this.shelf();
    else if (selected.action === 'login') await this.login();
    else if (selected.action === 'key') await this.configureApiKey();
    else if (selected.action === 'logout') await this.logout();
    else if (selected.action === 'resume' && last) {
      const serial = ++this.loadSerial;
      const current = (): boolean => serial === this.loadSerial;
      await this.show(false, current);
      if (current()) await this.restore(last);
    }
    else if (selected.action === 'link') {
      if (!this.client.loggedIn) { await this.login(); return; }
      const client = this.client, epoch = this.authEpoch;
      const current = (): boolean => selectionSerial === this.loadSerial && client === this.client && epoch === this.authEpoch;
      const link = await this.sourceStep(() => vscode.window.showInputBox({ title: '官方阅读链接', prompt: '在微信读书网页版打开书籍正文，复制地址栏链接。', ignoreFocusOut: false }), current);
      if (!current() || !link) return;
      const book = await this.sourceStep(() => client.bookFromLink(link.trim()), current);
      if (current() && book) await this.chooseChapter(book);
    }
  }
  private async persistCredentials(): Promise<void> {
    const epoch = this.authEpoch, value = JSON.stringify(await this.client.credentials());
    this.secretsChain = this.secretsChain.catch(() => {}).then(async () => { if (epoch === this.authEpoch) await this.context.secrets.store(SECRET, value); });
    await this.secretsChain;
  }
  async configureApiKey(): Promise<void> {
    this.cover();
    const key = await vscode.window.showInputBox({ title: '微信读书 API Key', prompt: '从微信读书官方 Skill 页面获取；正文仍需扫码登录。', password: true, ignoreFocusOut: false });
    if (!key) return;
    this.client.setApiKey(key.trim()); await this.persistCredentials();
    await vscode.window.showInformationMessage('API Key 已保存到 VS Code SecretStorage。');
  }
  async logout(): Promise<void> {
    this.cover(); this.loadSerial++; this.authEpoch++; this.loginAbort?.abort();
    await this.flush(); await this.context.secrets.delete(SECRET); await this.locations.clear();
    this.client = new WeReadClient(); this.chapters = []; this.session.setDocument(''); this.restoreAttempted = true;
    this.descriptor = { source: 'demo', offset: 0 }; this.pagination.reset(); this.busy = false; this.retryAction = undefined; this.status('未选择内容');
    await vscode.window.showInformationMessage('本扩展的登录和阅读记录已清除。');
  }
  async login(): Promise<void> {
    this.cover(); this.loginAbort?.abort();
    const authEpoch = ++this.authEpoch;
    const abort = new AbortController(); this.loginAbort = abort;
    const client = new WeReadClient();
    let panel: vscode.WebviewPanel | undefined;
    let disposed = false, pendingOtp = '';
    try {
      const challenge = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: '准备微信读书登录' }, () => client.beginLogin(abort.signal));
      if (abort.signal.aborted) return;
      const image = await QRCode.toDataURL(challenge.confirmationUrl, { margin: 3, width: 260 });
      panel = vscode.window.createWebviewPanel('quietNotes.login', '连接微信读书', vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [] });
      const nonce = randomBytes(18).toString('base64');
      panel.webview.html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';"><style nonce="${nonce}">body{font:14px/1.7 var(--vscode-font-family);color:var(--vscode-editor-foreground);background:var(--vscode-editor-background);padding:32px;max-width:580px;margin:auto}h1{font-size:21px;font-weight:500}img{display:block;margin:22px 0;width:260px;max-width:100%}button,input{font:inherit;padding:6px 10px}p{margin:12px 0}form[hidden]{display:none}</style></head><body><h1>连接微信读书</h1><p>使用微信扫描二维码，并在手机上确认登录。二维码五分钟内有效。</p><img src="${image}" alt="微信读书官方登录确认二维码"><p id="status" role="status">等待扫码</p><form id="otp" hidden><label>手机上显示的四位验证码 <input id="code" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="one-time-code" required></label> <button>验证</button></form><p>需要在微信读书官方 Skill 页面启用 API Key，才能通过书架选书。凭据只存入 VS Code SecretStorage。</p><button id="retry">重新扫码</button> <button id="cancel">关闭</button><script nonce="${nonce}">const api=acquireVsCodeApi();document.getElementById('otp').addEventListener('submit',e=>{e.preventDefault();api.postMessage({type:'otp',code:document.getElementById('code').value});document.getElementById('code').value='';});document.getElementById('cancel').onclick=()=>api.postMessage({type:'cancel'});document.getElementById('retry').onclick=()=>api.postMessage({type:'retry'});window.addEventListener('message',e=>{if(e.data.type==='status'){document.getElementById('status').textContent=e.data.message;document.getElementById('otp').hidden=!e.data.otp;}});</script></body></html>`;
      const currentPanel = panel;
      this.context.subscriptions.push(panel,
        panel.onDidDispose(() => { disposed = true; abort.abort(); }),
        panel.webview.onDidReceiveMessage(message => {
          if (message?.type === 'otp' && /^\d{4}$/.test(message.code)) pendingOtp = message.code;
          else if (message?.type === 'cancel') currentPanel.dispose();
          else if (message?.type === 'retry') { currentPanel.dispose(); void this.login(); }
        }));
      const deadline = Date.now() + 300000;
      while (!disposed && !abort.signal.aborted && Date.now() < deadline) {
        const otp = pendingOtp; pendingOtp = '';
        const result = await client.pollLogin(challenge.uid, otp, abort.signal);
        if (disposed || abort.signal.aborted || authEpoch !== this.authEpoch) return;
        if (result.state === 'done') {
          this.client = client;
          await this.persistCredentials();
          this.loadSerial++; this.session.setDocument(''); this.chapters = []; this.restoreAttempted = true;
          this.pagination.reset();
          this.status('就绪');
          await panel.webview.postMessage({ type: 'status', message: result.hasApiKey ? '登录成功。可以关闭本页，从 Notes 的“内容”进入书架。' : '登录成功。请先在官方 Skill 页面启用 API Key，或粘贴官方阅读链接。' });
          return;
        }
        await panel.webview.postMessage({ type: 'status', message: result.state === 'otp' ? '请输入手机上显示的四位验证码。' : '等待扫码或手机确认', otp: result.state === 'otp' });
        await delay(1500, undefined, { signal: abort.signal });
      }
      if (!disposed) await panel.webview.postMessage({ type: 'status', message: '二维码已过期，请重新扫码。' });
    } catch (error) {
      if (disposed || abort.signal.aborted) return;
      if (panel) await panel.webview.postMessage({ type: 'status', message: this.errorMessage(error) });
      else void vscode.window.showErrorMessage(this.errorMessage(error));
    }
  }
}

let provider: NotesProvider | undefined;
export async function activate(context: vscode.ExtensionContext): Promise<void> {
  provider = new NotesProvider(context); await provider.initialize();
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('quietNotes.reader', provider, { webviewOptions: { retainContextWhenHidden: false } }));
  const commands: Record<string, () => Promise<unknown>> = {
    open: () => provider!.show(), hide: () => provider!.hide(), source: () => provider!.chooseSource(),
    demo: () => provider!.demo(), local: () => provider!.local(), shelf: () => provider!.shelf(), login: () => provider!.login(),
    logout: () => provider!.logout(), apiKey: () => provider!.configureApiKey(), settings: () => provider!.settings()
  };
  for (const [command, handler] of Object.entries(commands)) context.subscriptions.push(vscode.commands.registerCommand(`quietNotes.${command}`, async () => {
    try { return await handler(); } catch { provider?.operationFailed(); }
  }));
  context.subscriptions.push(
    vscode.window.onDidChangeWindowState(state => { if (!state.focused) provider?.blur(); }),
    vscode.window.onDidChangeActiveTextEditor(editor => provider?.updateEditor(editor)),
    vscode.window.onDidChangeTextEditorSelection(event => provider?.updateEditor(event.textEditor, false)),
    vscode.workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration('quietNotes')) provider?.refreshConfig(); }),
    { dispose: () => provider?.loginAbort?.abort() }
  );
}
export async function deactivate(): Promise<void> { provider?.cover(); provider?.loginAbort?.abort(); await provider?.flush(); }
