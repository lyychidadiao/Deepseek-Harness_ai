import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canonicalEventText, createSpan, decodeManifest, encodeManifest, eventPlainText,
  extractManifestsFromEvent, extractManifestsFromText, formatSearchHits, formatVerifyReport,
  mergeManifests, paginateText, renderDirectory, renderSpanRecord, searchEntries,
  sha256Hex, spanContentHash, truncateCodePoints, verifyCoverage, verifySpanHashes, matchesPinKeywords,
} from '../src/index.js'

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

test('manifest encode/decode roundtrip keeps unicode labels and hashes', () => {
  const span = createSpan('m1', userEvent(0, '必须保留审计日志 ✅'))
  const manifest = { version: 1, pinned: ['m1'], spans: [span] }
  const encoded = encodeManifest(manifest)
  assert.match(encoded, /^<memfold-manifest>/)
  const decoded = decodeManifest(encoded.replace(/^<memfold-manifest>\n/, '').replace(/\n<\/memfold-manifest>$/, ''))
  assert.deepEqual(decoded, manifest)
  assert.equal(decoded.spans[0].hash.length, 64)
})

test('extractManifestsFromText ignores malformed blocks and parses valid ones', () => {
  const manifest = { version: 1, pinned: [], spans: [createSpan('m1', userEvent(0, 'hi'))] }
  const text = `before ${encodeManifest(manifest)} <memfold-manifest>{not json}</memfold-manifest> after`
  const found = extractManifestsFromText(text)
  assert.equal(found.length, 1)
  assert.equal(found[0].spans[0].id, 'm1')
})

test('extractManifestsFromEvent reads only user text blocks', () => {
  const manifest = { version: 1, pinned: ['m1'], spans: [createSpan('m1', userEvent(0, 'x'))] }
  const event = userEvent(1, `prefix\n${renderDirectory(manifest)}`)
  const found = extractManifestsFromEvent(event)
  assert.equal(found.length, 1)
  assert.equal(found[0].spans[0].id, 'm1')
})

test('mergeManifests unions pinned ids and keeps first span per id', () => {
  const a = { version: 1, pinned: ['m1'], spans: [createSpan('m1', userEvent(0, 'first'))] }
  const b = { version: 1, pinned: ['m2'], spans: [{ ...createSpan('m2', assistantEvent(1, 'x')) }, { id: 'm1', start: 0, end: 0, kind: 'user', tokens: 1, chars: 1, hash: 'other', label: 'other' }] }
  const merged = mergeManifests([a, b])
  assert.deepEqual(merged.pinned.sort(), ['m1', 'm2'])
  assert.equal(merged.spans.length, 2)
  assert.equal(merged.spans.find(span => span.id === 'm1').label, a.spans[0].label)
})

test('createSpan is deterministic and detects checkpoint pages', () => {
  const event = userEvent(7, '   must   keep   audit log   ')
  const a = createSpan('m1', event)
  const b = createSpan('m1', event)
  assert.deepEqual(a, b)
  assert.equal(a.kind, 'user')
  assert.equal(a.tokens, Math.ceil(a.chars / 4))
  assert.equal(a.label, 'must keep audit log')
  const manifest = { version: 1, pinned: [], spans: [a] }
  const checkpoint = userEvent(8, renderDirectory(manifest))
  assert.equal(createSpan('m2', checkpoint).kind, 'checkpoint')
  assert.equal(sha256Hex(canonicalEventText(event)), a.hash)
})

test('labels truncate by code point and keep surrogate pairs', () => {
  const label = truncateCodePoints('😀'.repeat(10), 3)
  assert.equal(label, '😀😀😀…')
})

test('renderDirectory embeds a parseable manifest and pinned section', () => {
  const span = createSpan('m1', userEvent(2, '不要删除生产数据'))
  const manifest = { version: 1, pinned: ['m1'], spans: [span] }
  const dir = renderDirectory(manifest)
  assert.match(dir, /Pinned pages:/)
  assert.match(dir, /\* m1 user seq 2/)
  const parsed = extractManifestsFromText(dir)
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].spans[0].hash, span.hash)
  assert.deepEqual(parsed[0].pinned, ['m1'])
})

test('renderSpanRecord returns exact payload and verifies hash', () => {
  const event = userEvent(3, '原始内容')
  const span = createSpan('m1', event)
  const good = renderSpanRecord(span, [event])
  assert.equal(good.verified, true)
  assert.match(good.text, /sha256=OK/)
  assert.equal(good.content, canonicalEventText(event))
  const bad = renderSpanRecord({ ...span, hash: '0'.repeat(64) }, [event])
  assert.equal(bad.verified, false)
  assert.match(bad.text, /sha256=MISMATCH/)
})

test('paginateText splits by code points and reassembles exactly', () => {
  const text = '😀中文abc'.repeat(40)
  let cursor
  let joined = ''
  let pages = 0
  do {
    const page = paginateText(text, cursor, 200)
    joined += page.text
    cursor = page.nextCursor
    pages++
    if (cursor !== undefined) assert.equal(cursor, String(Array.from(joined).length))
  } while (cursor !== undefined)
  assert.equal(joined, text)
  assert.ok(pages > 1)
  assert.throws(() => paginateText(text, '999999', 200), /invalid recall cursor/)
})

test('verifyCoverage finds missing seqs and reports ratio', () => {
  const spans = [createSpan('m1', userEvent(0, 'a')), createSpan('m2', assistantEvent(2, 'b'))]
  const report = verifyCoverage(spans, [0, 1, 2])
  assert.deepEqual(report.missing, [1])
  assert.equal(report.total, 3)
  assert.ok(Math.abs(report.ratio - 2 / 3) < 1e-9)
  assert.equal(verifyCoverage(spans, []).ratio, 1)
})

test('verifySpanHashes detects mismatch and missing events', () => {
  const e0 = userEvent(0, 'a')
  const e1 = assistantEvent(1, 'b')
  const spans = [createSpan('m1', e0), createSpan('m2', e1), { ...createSpan('m3', e1), id: 'm3', start: 5, end: 5 }]
  const bySeq = new Map([[0, e0], [1, e1]])
  const mismatches = verifySpanHashes(spans, bySeq, spanContentHash)
  assert.equal(mismatches.length, 1)
  assert.equal(mismatches[0].id, 'm3')
  assert.equal(mismatches[0].reason, 'missing-events')
  const tampered = [{ ...spans[1], hash: 'f'.repeat(64) }]
  assert.equal(verifySpanHashes(tampered, bySeq, spanContentHash)[0].reason, 'hash')
})

test('formatVerifyReport summarizes outcome', () => {
  const ok = formatVerifyReport({ coverage: { total: 2, missing: [], ratio: 1 }, hashMismatches: [], spanCount: 2 })
  assert.equal(ok.ok, true)
  assert.match(ok.text, /MemFold verify: OK/)
  assert.match(ok.text, /100\.0%/)
  const bad = formatVerifyReport({ coverage: { total: 2, missing: [1], ratio: 0.5 }, hashMismatches: [{ id: 'm2', reason: 'hash' }], spanCount: 2 })
  assert.equal(bad.ok, false)
  assert.match(bad.text, /missingSeqs=1/)
  assert.match(bad.text, /mismatch m2: hash/)
})

test('searchEntries supports substring, Chinese, regex and limits', () => {
  const entries = [
    { seq: 0, id: 'm1', text: '决定迁移订单服务到 SQLite，放弃 Redis 方案' },
    { seq: 1, id: 'm2', text: 'redis 草案又被否决' },
    { seq: 2, id: null, text: 'other text' },
  ]
  const zh = searchEntries(entries, 'Redis', { limit: 5 })
  assert.equal(zh.hits.length, 2)
  assert.equal(zh.hits[0].id, 'm1')
  assert.match(zh.hits[0].snippet, /Redis/)
  assert.equal(searchEntries(entries, 'sqlite').hits.length, 1)
  assert.equal(searchEntries(entries, 'r[eE]d[iI]s', { useRegex: true, limit: 1 }).hits.length, 1)
  assert.throws(() => searchEntries(entries, '([', { useRegex: true }), /invalid regular expression/)
  assert.equal(searchEntries(entries, '').hits.length, 0)
  assert.match(formatSearchHits('redis', zh), /memfold_recall/)
})

test('eventPlainText handles tool results and unknown payloads', () => {
  const toolResult = { seq: 2, type: 'tool/result', data: { message: { role: 'tool', content: [{ type: 'text', text: 'exit 1' }] } } }
  assert.equal(eventPlainText(toolResult), 'exit 1')
  assert.equal(matchesPinKeywords('You MUST keep this', ['must']), true)
  assert.equal(matchesPinKeywords('普通提问', ['must']), false)
})

test('nested fold keeps old ids, original pointers and full coverage', async () => {
  const { buildManifestForRange } = await import('../../dsh-plugin-memfold/src/manifest-builder.js')
  const { normalizeMemfoldOptions } = await import('../../dsh-plugin-memfold/src/options.js')
  const options = normalizeMemfoldOptions(undefined)
  const events = [
    userEvent(0, '项目必须保留审计日志'),
    assistantEvent(1, '好的，我会保留'),
    userEvent(2, '普通提问'),
    assistantEvent(3, '普通回答'),
  ]
  let session = fakeSession(events, [0, 1, 2, 3])
  const first = await buildManifestForRange(session, 0, 1, options)
  assert.deepEqual(first.spans.map(span => [span.id, span.start]), [['m1', 0], ['m2', 1]])
  assert.deepEqual(first.pinned, ['m1'])

  // Compaction replaces surface nodes 0..1 with one checkpoint message at seq 4.
  const checkpoint = userEvent(4, `prefix\n${renderDirectory(first)}\n`)
  events.push(checkpoint, assistantEvent(5, '继续'), userEvent(6, '再记一件事'))
  session = fakeSession(events, [4, 2, 3, 5, 6])
  const second = await buildManifestForRange(session, 4, 6, options)
  const byId = new Map(second.spans.map(span => [span.id, span]))
  assert.deepEqual([byId.get('m1').start, byId.get('m2').start], [0, 1])
  assert.equal(byId.get('m1').hash, first.spans[0].hash)
  assert.equal(second.spans.find(span => span.start === 4).kind, 'checkpoint')
  assert.equal(verifyCoverage(second.spans, [0, 1, 2, 3, 4, 5, 6]).missing.length, 0)
  const all = new Map(events.map(event => [event.seq, event]))
  assert.deepEqual(verifySpanHashes(second.spans, all, spanContentHash), [])
  // Nested directory remains machine-parseable.
  assert.equal(extractManifestsFromText(renderDirectory(second)).length, 1)
})
