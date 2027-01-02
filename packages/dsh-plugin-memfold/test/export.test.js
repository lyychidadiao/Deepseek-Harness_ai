import assert from 'node:assert/strict';
import { buildExportMarkdown } from '../src/commands.js';

const manifest = {
  pinned: ['m01'],
  spans: [
    { id: 'm01', start: 1, end: 1, kind: 'user', tokens: 5, chars: 20, hash: 'hash-user', label: '必须保留日志' },
    { id: 'm02', start: 2, end: 2, kind: 'assistant', tokens: 5, chars: 20, hash: 'hash-ai', label: 'assistant reply' },
  ],
};
const events = [
  { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '必须保留日志，禁止删除。' }] } },
  { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '好的，我记住了。' }] } } },
];
const md = buildExportMarkdown(manifest, events, { sessionId: 's-test', exportedAt: '2027-01-02T00:00:00.000Z' });
assert.match(md, /^# MemFold 记忆页导出/);
assert.match(md, /会话：s-test/);
assert.match(md, /记忆页：2 页 · 固定：1 页/);
assert.match(md, /## ★ m01 · user · seq 1/);
assert.match(md, /必须保留日志，禁止删除。/);
assert.match(md, /好的，我记住了。/);
assert.match(md, /- 校验：MISMATCH/); // synthetic events don't match the synthetic hash
assert.ok(md.includes('hash-user'));
console.log('memfold export: all assertions passed');
