// Protocol adaptation: see NOTICE.md; compatibility portions use AGPL-3.0.
import { createHash, randomInt } from 'node:crypto';
import { Parser } from 'htmlparser2';

const md5 = (text: string): string => createHash('md5').update(text).digest('hex');

export function encodeId(value: string | number): string {
  const text = String(value), hash = md5(text), numeric = /^\d+$/.test(text);
  const chunks = numeric
    ? (text.match(/.{1,9}/g) ?? []).map(part => Number(part).toString(16))
    : [Array.from(Buffer.from(text)).map(byte => byte.toString(16)).join('')];
  let encoded = hash.slice(0, 3) + (numeric ? '3' : '4') + '2' + hash.slice(-2)
    + chunks.map(part => part.length.toString(16).padStart(2, '0') + part).join('g');
  if (encoded.length < 20) encoded += hash.slice(0, 20 - encoded.length);
  return encoded + md5(encoded).slice(0, 3);
}

export function signQuery(params: Record<string, string | number | boolean>): string {
  const query = Object.keys(params).filter(key => key !== 's').sort()
    .map(key => `${key}=${encodeURIComponent(String(params[key])).replace(/[!'()*]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase())}`)
    .join('&');
  return sign(query);
}

export function sign(query: string): string {
  let a = 0x15051505, b = a;
  const bytes = Buffer.from(query);
  for (let i = bytes.length; i > 1; i -= 2) {
    a = (a ^ (bytes[i - 1] << ((bytes.length - i + 1) % 30))) & 0x7fffffff;
    b = (b ^ (bytes[i - 2] << ((i - 1) % 30))) & 0x7fffffff;
  }
  return (a + b).toString(16);
}

export function contentParams(bookId: string, chapterUid: string, psvts: string): Record<string, string | number | boolean> {
  let timestamp = Math.floor(Date.now() / 1000);
  if (encodeId(timestamp) === psvts) timestamp++;
  const params = {
    b: encodeId(bookId), c: encodeId(chapterUid), r: String(randomInt(0, 10000) ** 2),
    ct: String(timestamp), ps: psvts, pc: encodeId(timestamp),
    sc: 1, prevChapter: false, st: 0
  };
  return { ...params, s: signQuery(params) };
}

export function checkedShard(value: string): string {
  if (!value) return '';
  if (value.length < 32 || !/^[a-fA-F0-9]{32}/.test(value)) throw new Error('章节返回格式不正确，请在官方网页确认可正常阅读。');
  const body = value.slice(32);
  if (md5(body).toUpperCase() !== value.slice(0, 32).toUpperCase()) throw new Error('章节完整性校验失败，请重试当前章节。');
  return body;
}

export function swapPositions(encoded: string): number[] {
  const length = encoded.length;
  if (length < 4) return [];
  if (length < 11) return [0, 2];
  const n = Math.min(4, Math.floor((length + 9) / 10));
  let digits = '';
  for (let i = length - 1; i >= length - n; i--) digits += parseInt(encoded.charCodeAt(i).toString(2), 4).toString();
  const modulus = length - n - 2, step = String(modulus).length, result: number[] = [];
  for (let i = 0; result.length < 10 && i + step < digits.length; i += step) {
    result.push(Number(digits.slice(i, i + step)) % modulus);
    result.push(Number(digits.slice(i + 1, i + step + 1)) % modulus);
  }
  return result;
}

export function decodeShards(shards: string[]): string {
  const body = shards.map(checkedShard).join('');
  if (!body) throw new Error('服务器没有返回章节正文。');
  const chars = [...body.slice(1)], positions = swapPositions(chars.join(''));
  for (let i = positions.length - 1; i > 0; i -= 2) {
    for (let k = 1; k >= 0; k--) {
      const a = positions[i] + k, b = positions[i - 1] + k;
      [chars[a], chars[b]] = [chars[b], chars[a]];
    }
  }
  const restored = chars.join('');
  if (!/^[A-Za-z0-9+/_=-]+$/.test(restored)) throw new Error('章节编码无法识别。');
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(restored, 'base64'));
}

export interface ReaderState { bookId?: string; title?: string; author?: string; psvts?: string; }

export function extractReaderState(html: string): ReaderState {
  const marker = /window\.__INITIAL_STATE__\s*=\s*/.exec(html);
  let reader: Record<string, any> = {};
  if (marker) {
    const start = marker.index + marker[0].length;
    let depth = 0, inString = false, escaped = false;
    if (html[start] === '{') for (let i = start; i < html.length; i++) {
      const char = html[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === '{') depth++;
      else if (char === '}' && --depth === 0) {
        try { reader = JSON.parse(html.slice(start, i + 1)).reader ?? {}; } catch { /* Try JSON scalars below. */ }
        break;
      }
    }
  }
  const scalar = (key: string): string | undefined => {
    const match = new RegExp(`"${key}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*"|\\d+)`).exec(html);
    if (!match) return undefined;
    try { return String(JSON.parse(match[1])); } catch { return undefined; }
  };
  return {
    bookId: reader.bookInfo?.bookId ? String(reader.bookInfo.bookId) : scalar('bookId'),
    title: reader.bookInfo?.title ?? scalar('title'),
    author: reader.bookInfo?.author ?? scalar('author'),
    psvts: reader.psvts ?? scalar('psvts')
  };
}

/** Remote markup is data. No remote HTML, script or CSS enters the webview. */
export function htmlToPlainText(html: string): string {
  const excluded = new Set(['script', 'style', 'head', 'noscript', 'svg']);
  const block = new Set(['p', 'div', 'section', 'article', 'h1', 'h2', 'h3', 'h4', 'li', 'br', 'tr']);
  let ignored = 0;
  const chunks: string[] = [];
  const parser = new Parser({
    onopentag(name) { if (excluded.has(name)) ignored++; if (!ignored && block.has(name)) chunks.push('\n'); },
    ontext(text) { if (!ignored) chunks.push(text); },
    onclosetag(name) { if (excluded.has(name)) ignored = Math.max(0, ignored - 1); if (!ignored && block.has(name)) chunks.push('\n'); }
  }, { decodeEntities: true });
  parser.end(html);
  return chunks.join('').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
