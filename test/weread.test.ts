import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CookieJar } from 'tough-cookie';
import { Credentials, WeReadClient } from '../src/weread';
import { estimatedBookPercent } from '../src/progress';

const json = (value: object): Response => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
async function credentials(): Promise<Credentials> {
  const jar = new CookieJar();
  await jar.setCookie('wr_vid=123; Secure; Path=/', 'https://weread.qq.com');
  await jar.setCookie('wr_skey=synthetic-test-session; Secure; Path=/', 'https://weread.qq.com');
  return { version: 1, jar: await jar.serialize(), userVid: '123', accountName: '测试账号', apiKey: 'wrk-synthetic_test_key' };
}
test('official API carries bearer only, without web-session cookies', async () => {
  const client = new WeReadClient(await credentials(), (async (url, options) => {
    assert.equal(String(url), 'https://i.weread.qq.com/api/agent/gateway');
    const headers = new Headers(options?.headers);
    assert.equal(headers.has('cookie'), false); assert.equal(headers.has('authorization'), true);
    const body = JSON.parse(String(options?.body));
    assert.equal(body.api_name, '/shelf/sync'); assert.equal(body.skill_version, '1.0.6');
    assert.equal(options?.redirect, 'error');
    return json({ books: [{ bookId: '1', title: '示例', author: '作者' }], albums: [{}] });
  }) as typeof fetch);
  assert.equal((await client.books())[0].title, '示例');
});

test('catalog preserves reliable chapter word counts for whole-book progress', async () => {
  for (const official of [true, false]) {
    const auth = await credentials();
    if (!official) auth.apiKey = undefined;
    const client = new WeReadClient(auth, (async url => {
      assert.equal(new URL(String(url)).pathname, official ? '/api/agent/gateway' : '/web/book/chapterInfos');
      return json({ chapters: [
        { chapterUid: 1, chapterIdx: 0, title: 'A', wordCount: 100 },
        { chapterUid: 2, chapterIdx: 1, title: 'B', wordCount: '250' },
        { chapterUid: 3, chapterIdx: 2, title: 'C' },
        { chapterUid: 4, chapterIdx: 3, title: 'D', wordCount: 'Infinity' }
      ] });
    }) as typeof fetch);
    const chapters = await client.chapters('1');
    assert.equal(chapters[0].wordCount, 100);
    assert.equal(chapters[1].wordCount, 250);
    assert.equal(chapters[2].wordCount, undefined);
    assert.equal(chapters[3].wordCount, undefined);
  }
});
test('unreliable catalog counts keep chapters and prevent misleading whole-book progress', async () => {
  for (const official of [true, false]) {
    const auth = await credentials();
    if (!official) auth.apiKey = undefined;
    const raw = [
      { chapterUid: 1, title: 'A', wordCount: 100 },
      { chapterUid: 2, title: 'B', wordCount: '250' },
      { chapterUid: 3, title: 'C' },
      { chapterUid: 4, title: 'D', wordCount: 'unavailable' },
      { chapterUid: 5, title: 'E', wordCount: -1 },
      { chapterUid: 6, title: 'F', wordCount: true },
      { chapterUid: 7, title: 'G', wordCount: [100] },
      { chapterUid: 8, title: 'H', wordCount: 'Infinity' },
      { chapterUid: 9, title: 'Empty', wordCount: 0 },
      { chapterUid: 10, title: 'Empty string count', wordCount: '0' },
      { chapterUid: 11, title: '封面', wordCount: 100 }
    ];
    const client = new WeReadClient(auth, (async url => {
      assert.equal(new URL(String(url)).pathname, official ? '/api/agent/gateway' : '/web/book/chapterInfos');
      return json(official ? { chapters: raw } : { data: [{ bookId: '1', chapters: raw }] });
    }) as typeof fetch);
    const chapters = await client.chapters('1');
    assert.deepEqual(chapters.map(chapter => ({ uid: chapter.uid, wordCount: chapter.wordCount })), [
      { uid: '1', wordCount: 100 }, { uid: '2', wordCount: 250 },
      { uid: '3', wordCount: undefined }, { uid: '4', wordCount: undefined },
      { uid: '5', wordCount: undefined }, { uid: '6', wordCount: undefined },
      { uid: '7', wordCount: undefined }, { uid: '8', wordCount: undefined }
    ]);
    assert.equal(estimatedBookPercent(chapters, '1', 1), undefined);
  }
});
test('non-official or credential-bearing URLs are rejected before networking', async () => {
  const client = new WeReadClient(undefined, (async () => { throw new Error('must not call'); }) as typeof fetch);
  await assert.rejects(client.bookFromLink('https://example.com/web/reader/abc'), /只接受/);
  await assert.rejects(client.bookFromLink('https://user:password@weread.qq.com/web/reader/abc'), /只接受/);
});
test('untrusted response text cannot leak through the error message', async () => {
  const client = new WeReadClient(await credentials(), (async () => json({ errcode: -1, message: 'sensitive-response-body' })) as typeof fetch);
  await assert.rejects(client.books(), error => error instanceof Error && !error.message.includes('sensitive-response-body') && error.message.includes('错误码'));
});
test('QR cancellation and network errors use sanitized messages', async () => {
  const client = new WeReadClient(undefined, (async () => { throw new Error('private-key-must-not-escape'); }) as typeof fetch);
  await assert.rejects(client.beginLogin(), error => error instanceof Error && !error.message.includes('private-key'));
});
test('QR flow preserves web cookies, uses OTP and retrieves the existing key', async () => {
  const visited: string[] = [];
  const client = new WeReadClient(undefined, (async (url, options) => {
    const path = new URL(String(url)); visited.push(path.pathname);
    if (path.pathname === '/r/weread-skills') return new Response('<html></html>');
    if (path.pathname.endsWith('getLoginUid')) return json({ uid: 'synthetic-uid' });
    if (path.pathname.endsWith('getLoginInfo')) {
      assert.equal(path.searchParams.get('otp'), '1234');
      return json({ succeed: true, webLoginVid: '123', accessToken: 'synthetic-session' });
    }
    const headers = new Headers(options?.headers);
    assert.ok(headers.get('cookie')?.includes('wr_skey=synthetic-session'));
    assert.equal(headers.get('x-vid'), '123');
    return path.pathname.endsWith('userInfo') ? json({ name: '测试账号' }) : json({ apikey: 'wrk-synthetic_test_key' });
  }) as typeof fetch);
  const challenge = await client.beginLogin();
  assert.ok(challenge.confirmationUrl.startsWith('https://weread.qq.com/web/confirm?'));
  assert.equal((await client.pollLogin(challenge.uid, '1234')).state, 'done');
  assert.ok(client.loggedIn && client.hasApiKey);
  assert.ok(!visited.includes('/api/skills/apikeyCreate'));
});
test('chapter reads use web sessions and the specific reader referer; any missing shard fails', async () => {
  const client = new WeReadClient(await credentials(), (async (url, options) => {
    const path = new URL(String(url));
    const headers = new Headers(options?.headers);
    assert.equal(headers.has('authorization'), false);
    assert.ok(headers.get('cookie')?.includes('wr_skey='));
    assert.ok(headers.get('referer')?.startsWith('https://weread.qq.com/web/reader/'));
    if (path.pathname.startsWith('/web/reader/')) return new Response('window.__INITIAL_STATE__={"reader":{"psvts":"test-session"}};');
    if (path.pathname.endsWith('/e_0')) return new Response('D730FD57564258A21B7E44BE0DE2E3D00JjYW');
    if (path.pathname.endsWith('/e_1')) return new Response('');
    return new Response('failure', { status: 403 });
  }) as typeof fetch);
  await assert.rejects(client.chapterText('1', { uid: '1', title: '章节', index: 0 }), /登录已失效|访问受限/);
});
test('a complete chapter is extracted as text without executing the remote document', async () => {
  const wire = '722E58BC686C4B307AD1D71B5A3D228D0PGh0bWwM5GJqZHk+PHA+5Y6f5Yib56+P6IvZH7ya5a6ugjw05q2j5paH44CCPC9wPjxwPuesrOS6jOauteOAgpWvcD48L2JvC7k+PC9odG1sPg==';
  let shardCount = 0;
  const client = new WeReadClient(await credentials(), (async url => {
    const path = new URL(String(url));
    if (path.pathname.startsWith('/web/reader/')) return new Response('window.__INITIAL_STATE__={"reader":{"psvts":"test-session"}};');
    shardCount++;
    return new Response(path.pathname.endsWith('/e_0') ? wire : '');
  }) as typeof fetch);
  const text = await client.chapterText('1', { uid: '1', title: '章节', index: 0 });
  assert.ok(text.includes('完整正文')); assert.ok(text.includes('第二段'));
  assert.ok(!text.includes('<p>')); assert.equal(shardCount, 3);
});
