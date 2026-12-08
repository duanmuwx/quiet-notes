import { CookieJar, type SerializedCookieJar } from 'tough-cookie';
import { randomUUID } from 'node:crypto';
import { contentParams, decodeShards, encodeId, extractReaderState, htmlToPlainText } from './protocol';

const WEB = 'https://weread.qq.com', API = 'https://i.weread.qq.com';
const SKILLS = `${WEB}/r/weread-skills`;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36';

function parseChapterWordCount(value: unknown): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value.trim()))) return undefined;
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

export interface Credentials { version: 1; jar: SerializedCookieJar; apiKey?: string; userVid: string; accountName: string; }
export interface RemoteBook { bookId: string; title: string; author: string; }
export interface Chapter { uid: string; title: string; index: number; wordCount?: number; }
export interface LoginChallenge { uid: string; confirmationUrl: string; }

export class WeReadClient {
  private jar: CookieJar;
  private apiKey?: string;
  private userVid = '';
  private accountName = '';
  constructor(credentials?: Credentials, private fetcher: typeof fetch = fetch) {
    this.jar = credentials ? CookieJar.deserializeSync(credentials.jar) : new CookieJar();
    this.apiKey = credentials?.apiKey;
    this.userVid = credentials?.userVid ?? '';
    this.accountName = credentials?.accountName ?? '';
  }
  get loggedIn(): boolean { return Boolean(this.userVid); }
  get hasApiKey(): boolean { return Boolean(this.apiKey); }
  async credentials(): Promise<Credentials> {
    return { version: 1, jar: await this.jar.serialize(), apiKey: this.apiKey, userVid: this.userVid, accountName: this.accountName };
  }
  setApiKey(key: string): void {
    if (!/^wrk-[A-Za-z0-9_-]{8,}$/.test(key)) throw new Error('API Key 格式应为 wrk- 开头的密钥。');
    this.apiKey = key;
  }
  private async request(url: string, options: { body?: object; api?: boolean; signal?: AbortSignal; authHeaders?: boolean; referer?: string } = {}): Promise<string> {
    const parsed = new URL(url);
    if (parsed.username || parsed.password || parsed.protocol !== 'https:' ||
      (options.api ? parsed.origin !== API || parsed.pathname !== '/api/agent/gateway' : parsed.origin !== WEB)) {
      throw new Error('拒绝向非微信读书官方地址发送请求。');
    }
    const headers: Record<string, string> = { 'User-Agent': USER_AGENT, Accept: 'application/json, text/plain, */*', Referer: options.referer ?? SKILLS };
    if (options.api) {
      if (!this.apiKey) throw new Error('请先启用微信读书 Skill，并配置官方 API Key。');
      headers.Authorization = `Bearer ${this.apiKey}`;
    } else {
      const cookie = await this.jar.getCookieString(url);
      if (cookie) headers.Cookie = cookie;
      if (options.authHeaders) {
        const cookies = await this.jar.getCookies(url);
        const skey = cookies.find(cookie => cookie.key === 'wr_skey')?.value;
        if (this.userVid && skey) { headers['X-Vid'] = this.userVid; headers['X-Skey'] = skey; }
      }
    }
    if (options.body) { headers['Content-Type'] = 'application/json;charset=UTF-8'; headers.Origin = WEB; }
    let response: Response;
    try {
      const timeout = AbortSignal.timeout(15000);
      response = await this.fetcher(url, {
        method: options.body ? 'POST' : 'GET', headers, body: options.body ? JSON.stringify(options.body) : undefined,
        redirect: 'error', signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
      });
    } catch {
      if (options.signal?.aborted) throw new Error('操作已取消。');
      throw new Error('无法连接微信读书，请检查网络后重试。');
    }
    if (!options.api) for (const cookie of response.headers.getSetCookie()) await this.jar.setCookie(cookie, url, { ignoreError: true });
    if (!response.ok) {
      await response.body?.cancel();
      if ([401, 403].includes(response.status)) throw new Error('登录已失效或访问受限，请重新扫码并确认官方网页可阅读。');
      if (response.status === 429) throw new Error('请求过于频繁，请稍后再试。');
      throw new Error(`微信读书服务暂时不可用（HTTP ${response.status}）。`);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('微信读书返回了空响应。');
    const chunks: Uint8Array[] = []; let size = 0;
    while (true) {
      const result = await reader.read(); if (result.done) break;
      size += result.value.byteLength;
      if (size > 8 * 1024 * 1024) { await reader.cancel(); throw new Error('响应超过大小限制。'); }
      chunks.push(result.value);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  private async json(url: string, options: Parameters<WeReadClient['request']>[1] = {}): Promise<Record<string, any>> {
    const text = await this.request(url, options);
    let data: Record<string, any>;
    try { data = JSON.parse(text); } catch { throw new Error('微信读书返回格式无法识别，请在官方网页检查登录状态。'); }
    if (!data || typeof data !== 'object') throw new Error('微信读书返回格式无法识别。');
    const code = data.errcode ?? data.errCode;
    if (code !== undefined && Number(code) !== 0) {
      if (Number(code) === -2012) throw new Error('登录已过期，请重新扫码。');
      throw new Error(`微信读书拒绝了请求（错误码 ${Number.isFinite(Number(code)) ? Number(code) : '未知'}），请在官方网页确认阅读权限。`);
    }
    return data;
  }
  async beginLogin(signal?: AbortSignal): Promise<LoginChallenge> {
    this.jar = new CookieJar(); this.apiKey = undefined; this.userVid = ''; this.accountName = '';
    await this.jar.setCookie(`wr_fp=${randomUUID()}; Path=/; Secure`, WEB);
    await this.request(SKILLS, { signal });
    const data = await this.json(`${WEB}/api/auth/getLoginUid`, { signal });
    if (typeof data.uid !== 'string' || !data.uid) throw new Error('未能取得扫码登录二维码，请检查网络。');
    return { uid: data.uid, confirmationUrl: `${WEB}/web/confirm?uid=${encodeURIComponent(data.uid)}` };
  }
  async pollLogin(uid: string, otp = '', signal?: AbortSignal): Promise<{ state: 'waiting' | 'otp' | 'done'; hasApiKey?: boolean }> {
    const data = await this.json(`${WEB}/api/auth/getLoginInfo?uid=${encodeURIComponent(uid)}&otp=${encodeURIComponent(otp)}`, { signal });
    if (data.succeed === true || data.succeed === 1) {
      if (!data.webLoginVid || !data.accessToken) throw new Error('扫码结果缺少登录信息，请重新扫码。');
      this.userVid = String(data.webLoginVid);
      for (const [name, value] of Object.entries({
        wr_vid: this.userVid, wr_skey: String(data.accessToken), wr_ql: '0',
        ...(data.refreshToken ? { wr_rt: encodeURIComponent(String(data.refreshToken)) } : {})
      })) await this.jar.setCookie(`${name}=${value}; Path=/; Secure; HttpOnly`, WEB);
      const user = await this.json(`${WEB}/api/userInfo?userVid=${encodeURIComponent(this.userVid)}`, { signal, authHeaders: true });
      this.accountName = typeof user.name === 'string' ? user.name : '';
      const key = await this.json(`${WEB}/api/skills/apikeyGet?only_show=1`, { signal, authHeaders: true });
      if (typeof key.apikey === 'string' && key.apikey) this.apiKey = key.apikey;
      return { state: 'done', hasApiKey: this.hasApiKey };
    }
    if (['NEED_OTP', 'OTP_NOT_MATCH'].includes(String(data.logicCode))) return { state: 'otp' };
    if (/EXPIRED|INVALID|DENIED|CANCEL/.test(String(data.logicCode ?? ''))) throw new Error('二维码已失效或登录已取消，请重新扫码。');
    return { state: 'waiting' };
  }
  async gateway(apiName: string, params: object = {}): Promise<Record<string, any>> {
    return this.json(`${API}/api/agent/gateway`, { api: true, body: { api_name: apiName, ...params, skill_version: '1.0.6' } });
  }
  async books(): Promise<RemoteBook[]> {
    const data = await this.gateway('/shelf/sync');
    const books = Array.isArray(data.books) ? data.books : Array.isArray(data.data?.books) ? data.data.books : [];
    return books.filter((book: any) => book.bookId && !String(book.bookId).startsWith('MP_WXS_')).map((book: any) => ({
      bookId: String(book.bookId), title: String(book.title ?? '未命名书籍'), author: String(book.author ?? '')
    }));
  }
  async bookFromLink(link: string): Promise<RemoteBook> {
    let url: URL;
    try { url = new URL(link); } catch { throw new Error('请输入微信读书官方网页的阅读链接。'); }
    if (url.origin !== WEB || url.username || url.password || !/^\/web\/reader\/[A-Za-z0-9]+$/.test(url.pathname)) throw new Error('只接受 https://weread.qq.com/web/reader/ 开头的官方阅读链接。');
    const state = extractReaderState(await this.request(url.href));
    if (!state.bookId) throw new Error('无法识别这本书，请在官方网页打开正文后复制阅读链接。');
    return { bookId: state.bookId, title: state.title ?? '未命名书籍', author: state.author ?? '' };
  }
  async chapters(bookId: string): Promise<Chapter[]> {
    const data = this.hasApiKey ? await this.gateway('/book/chapterinfo', { bookId })
      : await this.json(`${WEB}/web/book/chapterInfos`, { body: { bookIds: [bookId] } });
    let raw = data.chapters ?? data.data?.chapters;
    if (!raw && Array.isArray(data.data)) raw = data.data.find((item: any) => String(item.bookId) === bookId)?.chapters;
    if (!raw && Array.isArray(data)) raw = data.find((item: any) => String(item.bookId) === bookId)?.chapters;
    if (!raw && !Array.isArray(data)) raw = data[bookId]?.chapters;
    if (!Array.isArray(raw)) throw new Error('暂时无法取得章节目录。');
    return raw.map((chapter: any) => ({ chapter, wordCount: parseChapterWordCount(chapter.wordCount) }))
      .filter(({ chapter, wordCount }) => chapter.chapterUid !== undefined && wordCount !== 0 && chapter.title !== '封面')
      .map(({ chapter, wordCount }, index: number) => {
        return { uid: String(chapter.chapterUid), title: String(chapter.title ?? `章节 ${index + 1}`), index: Number(chapter.chapterIdx ?? index),
          ...(wordCount !== undefined ? { wordCount } : {}) };
      });
  }
  async chapterText(bookId: string, chapter: Chapter): Promise<string> {
    if (!this.loggedIn) throw new Error('请先扫码登录微信读书，再读取正文。');
    const readerUrl = `${WEB}/web/reader/${encodeId(bookId)}k${encodeId(chapter.uid)}`;
    const state = extractReaderState(await this.request(readerUrl, { referer: readerUrl }));
    if (!state.psvts) throw new Error('未取得阅读会话，请先在官方网页确认能打开这本书。');
    const shard = async (name: string): Promise<string> => {
      const value = await this.request(`${WEB}/web/book/chapter/${name}`, { body: contentParams(bookId, chapter.uid, state.psvts!), referer: readerUrl });
      if (value.trim().startsWith('{')) {
        let data: Record<string, any>;
        try { data = JSON.parse(value); } catch { throw new Error('章节返回格式不正确。'); }
        if (name === 'e_0' && data.bookId) return value;
        throw new Error('当前章节未返回可读正文，请检查登录、会员或单本购买权限。');
      }
      return value;
    };
    const first = await shard('e_0');
    const txt = first.trim().startsWith('{');
    const results = await Promise.allSettled(txt ? [shard('t_0'), shard('t_1')] : [shard('e_1'), shard('e_3')]);
    const failed = results.find(result => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
    const parts = results.map(result => (result as PromiseFulfilledResult<string>).value);
    const decoded = decodeShards(txt ? parts : [first, ...parts]);
    const text = txt ? decoded : htmlToPlainText(decoded);
    if (!text.trim()) throw new Error('该章节没有可显示的纯文本正文。');
    return text.trim();
  }
}
