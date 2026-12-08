import markup from '../media/reader.html';
import { DEMO_TEXT, ReadingSession } from './core';
import { PaginationController } from './pagination';
import type { ContextSnapshot, Layout, ReaderConfig, RenderAcceptance } from './contracts';

declare global { interface Window { acquireVsCodeApi?: () => { postMessage(message: any): void }; } }
document.getElementById('preview-reader-host')!.innerHTML = markup;
const reading = new ReadingSession(DEMO_TEXT);
const config: ReaderConfig = { mode: 'hold', lines: 2, fontSize: 14, autoHideSeconds: 8, mouseInput: 'area', textStyle: 'plain' };
const send = (data: object): void => { window.dispatchEvent(new MessageEvent('message', { data })); };
const pagination = new PaginationController(reading, send, () => cover());
const source = document.getElementById('preview-source') as HTMLDialogElement;
const settings = document.getElementById('preview-settings') as HTMLDialogElement;
const mode = document.getElementById('preview-mode') as HTMLSelectElement;
const lineCount = document.getElementById('preview-line-count') as HTMLSelectElement;
const fontSize = document.getElementById('preview-font-size') as HTMLInputElement;
const autoHide = document.getElementById('preview-auto-hide') as HTMLInputElement;
const mouseInput = document.getElementById('preview-mouse-input') as HTMLSelectElement;
const textStyle = document.getElementById('preview-text-style') as HTMLSelectElement;
const fileInput = document.getElementById('preview-file') as HTMLInputElement;
const sourceError = document.getElementById('preview-source-error')!;
const workspace = document.querySelector('.preview-editor') as HTMLElement;
const host = document.getElementById('preview-reader-host')!;
const nativeOutput = document.querySelector<HTMLElement>('.preview-native-output')!;
let instanceId = '', loading = false, retryFile: File | undefined;
let loadSerial = 0;

function context(): ContextSnapshot {
  // Read the same DOM text shown in the sample editor, around its displayed cursor.
  const code = document.querySelector('.preview-code')!.textContent ?? '';
  return { label: 'text-utils.ts · typescript · Ln 7', lines: code.replace(/\r\n?/g, '\n').split('\n').slice(6, 6 + config.lines) };
}
function status(): void {
  send({ type: 'context', context: context() });
  send({ type: 'status', loaded: reading.loaded, busy: loading, documentId: reading.documentId,
    message: loading ? '处理中' : retryFile ? '载入未完成' : '就绪', retry: retryFile !== undefined && !loading });
  pagination.progress();
}
function cover(): void { pagination.cover(); send({ type: 'cover' }); }
function setText(text: string): void {
  cover(); reading.setDocument(text); pagination.reset(); loading = false; retryFile = undefined; sourceError.textContent = ''; status();
}
function show(): void {
  host.hidden = false; nativeOutput.hidden = true;
  cover(); send({ type: 'focus' });
}
function hide(): void {
  cover(); host.hidden = true; nativeOutput.hidden = false; workspace.focus({ preventScroll: true });
}
function layout(message: any): Layout {
  return { columns: Number.isFinite(message.columns) ? message.columns : 45, lines: config.lines,
    key: typeof message.layoutKey === 'string' ? message.layoutKey : undefined };
}
function handle(message: any): void {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'ready') {
    if (typeof message.instanceId !== 'string' || !message.instanceId) return;
    // The initial renderer key precedes the host's configured font/style/lines.
    // Keep a verified layout until config produces its capacity acknowledgement.
    instanceId = message.instanceId;
    pagination.attach(instanceId, { ...layout(message), key: reading.layoutKey || undefined });
    send({ type: 'config', config }); status(); return;
  }
  if (!instanceId || message.instanceId !== instanceId) return;
  switch (message.type) {
    case 'cover': pagination.cover(); break;
    case 'capacity': pagination.capacity(layout(message)); break;
    case 'pagination-result': if (!loading) pagination.measure(message); break;
    case 'reveal':
      if (!loading && Number.isSafeInteger(message.requestId)) pagination.reveal(message.requestId, layout(message));
      break;
    case 'move':
      if (!loading && Number.isSafeInteger(message.requestId) && (message.direction === 1 || message.direction === -1)) {
        void pagination.move(message.direction, message.requestId, layout(message)).catch(() => cover());
      }
      break;
    case 'accepted': pagination.accept(message as RenderAcceptance); break;
    case 'source': cover(); sourceError.textContent = ''; source.showModal(); break;
    case 'settings':
      cover(); mode.value = config.mode; lineCount.value = String(config.lines); fontSize.value = String(config.fontSize);
      autoHide.value = String(config.autoHideSeconds); mouseInput.value = config.mouseInput; textStyle.value = config.textStyle;
      settings.showModal(); break;
    case 'help':
      cover(); window.alert('Quiet Notes 0.2.1 预览\nAlt + Q 打开并聚焦 Notes；空格按住或切换显示；方向键翻页；Esc 收起。\n数字为当前文件的当前页 / 总页，隐藏正文后保留；字号与宽度改变会重新分页，… 表示尚在计算。\n鼠标方式、样式及自动隐藏时间可在阅读设置中调整。\n上方代码为预览示例；本页未连接微信读书，也不会保存正文。'); break;
    case 'retry': if (retryFile) void loadFile(retryFile); break;
    case 'hide': hide(); break;
  }
}
if (!window.acquireVsCodeApi) window.acquireVsCodeApi = () => ({ postMessage: handle });

async function loadFile(file: File): Promise<void> {
  const serial = ++loadSerial;
  cover(); loading = true; retryFile = undefined; sourceError.textContent = ''; status();
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error('请选择不超过 5 MB 的文本文件。');
    const text = await file.text();
    if (serial !== loadSerial) return;
    setText(text);
    if (source.open) source.close();
  } catch {
    if (serial !== loadSerial) return;
    loading = false; retryFile = file;
    sourceError.textContent = file.size > 5 * 1024 * 1024 ? '请选择不超过 5 MB 的文本文件。' : '无法读取文件，请重新选择或重试。';
    status();
  }
}
document.querySelector('[data-preview="demo"]')!.addEventListener('click', () => {
  loadSerial++; setText(DEMO_TEXT); source.close();
});
document.querySelector('[data-preview="file"]')!.addEventListener('click', () => { fileInput.value = ''; fileInput.click(); });
fileInput.addEventListener('change', () => { const file = fileInput.files?.[0]; if (file) void loadFile(file); });
settings.addEventListener('close', () => {
  config.mode = mode.value === 'toggle' ? 'toggle' : 'hold';
  config.lines = Math.max(1, Math.min(3, Number(lineCount.value) || 2));
  config.fontSize = Math.max(12, Math.min(20, Number(fontSize.value) || 14));
  config.autoHideSeconds = Math.max(2, Math.min(30, Number(autoHide.value) || 8));
  config.mouseInput = mouseInput.value === 'icon' || mouseInput.value === 'none' ? mouseInput.value : 'area';
  config.textStyle = textStyle.value === 'comment' ? 'comment' : 'plain';
  cover(); send({ type: 'config', config }); status();
});
document.querySelector('.preview-panel-tabs .active')!.addEventListener('click', show);
workspace.addEventListener('focus', () => cover());
document.addEventListener('keydown', event => {
  if (event.altKey && event.code === 'KeyQ') { event.preventDefault(); show(); }
  else if (event.ctrlKey && event.altKey && event.code === 'KeyH') { event.preventDefault(); hide(); }
});
