import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decoder, encode } from './mapper/proxy.mjs';

test('the test mapper frames JSON-RPC like internal/contentmapper', () => {
  const messages = [];
  const push = decoder((m) => messages.push(m));
  const frame = Buffer.concat([encode({ id: 1, method: 'transform', params: { content: 'é |> f(%)' } }), encode({ id: 2, result: null })]);
  // Split mid-header and mid-body, including inside a multibyte character.
  const cuts = [0, 5, 30, 45, frame.length];
  for (let i = 1; i < cuts.length; i++) push(frame.subarray(cuts[i - 1], cuts[i]));
  assert.deepEqual(messages, [{ id: 1, method: 'transform', params: { content: 'é |> f(%)' } }, { id: 2, result: null }]);
  assert.match(encode({}).toString(), /^Content-Length: 2\r\n\r\n\{\}$/);
});

test('a frame without Content-Length is rejected', () => {
  assert.throws(() => decoder(() => {})(Buffer.from('X: 1\r\n\r\n{}')), /bad frame header/);
});
