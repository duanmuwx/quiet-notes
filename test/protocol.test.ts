import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkedShard, contentParams, decodeShards, encodeId, extractReaderState, htmlToPlainText, sign, signQuery } from '../src/protocol';

test('web signature matches the externally traced two-byte vector', () => {
  assert.equal(sign('ab'), '2a0a2b88');
  assert.equal(signQuery({ z: 'a b', s: 'ignored', a: 1 }), sign('a=1&z=a%20b'));
});
test('ID encoding contains numeric chunk boundaries and a stable checksum', () => {
  assert.ok(encodeId('123').startsWith('2023270027b'));
  assert.ok(encodeId('1234567890123456789').includes('g'));
  assert.match(encodeId('abc'), /^[a-f0-9g]+$/);
  assert.notEqual(encodeId('abc'), encodeId('abd'));
});
test('chapter request signature covers all supplied fields', () => {
  const params = contentParams('123', '7', 'session-marker');
  assert.equal(params.s, signQuery(params));
  assert.notEqual(params.pc, params.ps);
});
test('known MD5-protected wire sample decodes and corrupt shards fail closed', () => {
  const wire = 'D730FD57564258A21B7E44BE0DE2E3D00JjYW';
  assert.equal(checkedShard(wire), '0JjYW');
  assert.equal(decodeShards([wire]), 'abc');
  assert.throws(() => decodeShards([wire.slice(0, -1) + 'X']), /校验失败/);
  assert.throws(() => decodeShards(['{"errCode":-2012}']), /格式不正确/);
  const longer = '722E58BC686C4B307AD1D71B5A3D228D0PGh0bWwM5GJqZHk+PHA+5Y6f5Yib56+P6IvZH7ya5a6ugjw05q2j5paH44CCPC9wPjxwPuesrOS6jOauteOAgpWvcD48L2JvC7k+PC9odG1sPg==';
  assert.equal(decodeShards([longer]), '<html><body><p>原创章节：完整正文。</p><p>第二段。</p></body></html>');
});
test('initial state parsing respects braces inside strings and never evaluates scripts', () => {
  const html = '<script>window.__INITIAL_STATE__={"reader":{"bookInfo":{"bookId":"42","title":"章节 } { \\" 标题"},"psvts":"test-session"}};(function(){throw 1})()</script>';
  const state = extractReaderState(html);
  assert.equal(state.bookId, '42'); assert.equal(state.psvts, 'test-session');
  assert.equal(state.title, '章节 } { " 标题');
  assert.equal(extractReaderState('<script>window.__INITIAL_STATE__=evil()</script>').psvts, undefined);
});
test('text extraction includes all XHTML bodies but excludes scripts, style, and head', () => {
  const html = '<html><head><title>metadata</title><style>hidden</style></head><body><h1>章节</h1></body></html><html><body><p>第一段 &amp; 内容</p><script>alert(1)</script><p>第二段</p></body></html>';
  const text = htmlToPlainText(html);
  assert.ok(text.includes('第一段 & 内容')); assert.ok(text.includes('第二段'));
  assert.ok(!text.includes('alert')); assert.ok(!text.includes('metadata')); assert.ok(!text.includes('hidden'));
});
