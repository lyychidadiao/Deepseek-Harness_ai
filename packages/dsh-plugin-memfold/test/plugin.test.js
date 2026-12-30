import test from 'node:test'
import assert from 'node:assert/strict'
import { createSpan, renderDirectory } from '@memfold/core'
import { handleMemfoldCommand } from '../src/commands.js'
import { normalizeMemfoldOptions } from '../src/options.js'
import { loadManifestsFromSurface } from '../src/session-access.js'

const userEvent = (seq, text) => ({
  seq, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text }] },
})
const assistantEvent = (seq, text) => ({
  seq, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text }] } },
})

function fakeSession(events, nodes) {
  return {
    seq: events.length,
    surface: { nodes },
    async readEvents(from = 0, to = events.length) {
      return events.slice(from, Math.min(to, events.length))
    },
  }
}

function buildFixture() {
  const e0 = userEvent(0, '必须保留审计日志')
  const e1 = assistantEvent(1, '收到，会保留')
  const spans = [createSpan('m1', e0), createSpan('m2', e1)]
  const manifest = { version: 1, pinned: ['m1'], spans }
  const checkpoint = userEvent(3, renderDirectory(manifest))
  const summary = {
    seq: 2, type: 'compaction/summary',
    data: { shadowedSeqs: [0, 1], shadowedTokenCount: 100, compactionId: 'c1' },
  }
  return { events: [e0, e1, summary, checkpoint], checkpoint, manifest }
}

test('normalizeMemfoldOptions fills defaults and validates input', () => {
  const options = normalizeMemfoldOptions(undefined)
  assert.equal(options.recallPageChars, 6000)
  assert.equal(options.searchTopK, 8)
  assert.equal(options.pinLastUserMessages, 1)
  assert.ok(options.pinKeywords.includes('必须'))
  const custom = normalizeMemfoldOptions({ recallPageChars: 1000, searchTopK: 3, pinLastUserMessages: 0, pinKeywords: ['keep'] })
  assert.equal(custom.recallPageChars, 1000)
  assert.deepEqual(custom.pinKeywords, ['keep'])
  assert.throws(() => normalizeMemfoldOptions({ nope: 1 }), /unknown key/)
  assert.throws(() => normalizeMemfoldOptions({ recallPageChars: 50 }), />= 200/)
  assert.throws(() => normalizeMemfoldOptions({ searchTopK: 0 }), /positive integer/)
  assert.throws(() => normalizeMemfoldOptions({ pinKeywords: 'must' }), /array of strings/)
  assert.throws(() => normalizeMemfoldOptions({ pinLastUserMessages: -1 }), /non-negative/)
})

test('loadManifestsFromSurface reads only surface checkpoints', async () => {
  const { events, checkpoint } = buildFixture()
  const session = fakeSession(events, [checkpoint.seq])
  const manifest = await loadManifestsFromSurface(session)
  assert.deepEqual(manifest.spans.map(span => span.id), ['m1', 'm2'])
  assert.deepEqual(manifest.pinned, ['m1'])
})

test('handleMemfoldCommand supports stats, history, verify and usage', async () => {
  const { events, checkpoint } = buildFixture()
  const session = fakeSession(events, [checkpoint.seq])
  const engine = { memfoldOptions: normalizeMemfoldOptions(undefined) }
  const invoke = rawInput => handleMemfoldCommand(engine, { rawInput, agent: { session } })

  const stats = await invoke('stats')
  assert.equal(stats.kind, 'success')
  assert.match(stats.text, /pages=2 pinned=1/)
  assert.match(stats.text, /checkpoints=1 shadowedTokens~100/)

  const history = await invoke('history')
  assert.equal(history.kind, 'success')
  assert.match(history.text, /\* m1 user seq 0/)
  assert.match(history.text, /m2 assistant seq 1/)

  const verify = await invoke('verify')
  assert.equal(verify.kind, 'success')
  assert.match(verify.text, /MemFold verify: OK/)
  assert.match(verify.text, /covered=2\/2/)

  const usage = await invoke('')
  assert.match(usage.text, /Usage: \/memfold/)
  const unknown = await invoke('boom')
  assert.equal(unknown.kind, 'error')
})

test('verify detects tampered raw events', async () => {
  const { events, checkpoint } = buildFixture()
  events[1] = assistantEvent(1, '被篡改的回答')
  const session = fakeSession(events, [checkpoint.seq])
  const engine = { memfoldOptions: normalizeMemfoldOptions(undefined) }
  const result = await handleMemfoldCommand(engine, { rawInput: 'verify', agent: { session } })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /hashMismatches=1/)
  assert.match(result.text, /mismatch m2: hash/)
})
