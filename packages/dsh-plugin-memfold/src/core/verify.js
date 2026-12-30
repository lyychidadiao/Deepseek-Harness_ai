import { spanContentHash } from './spans.js'

/** Which shadowed seqs are not covered by any remembered page. */
export function verifyCoverage(spans, seqs) {
  const missing = []
  for (const seq of seqs ?? []) {
    if (!(spans ?? []).some(span => seq >= span.start && seq <= span.end)) missing.push(seq)
  }
  const total = (seqs ?? []).length
  return { total, missing, ratio: total === 0 ? 1 : (total - missing.length) / total }
}

/** Re-hash every page against the durable events it cites. */
export function verifySpanHashes(spans, eventsBySeq, computeHash = spanContentHash) {
  const mismatches = []
  for (const span of spans ?? []) {
    const events = []
    let foundAll = true
    for (let seq = span.start; seq <= span.end; seq++) {
      const event = eventsBySeq instanceof Map ? eventsBySeq.get(seq) : eventsBySeq?.[seq]
      if (!event) {
        foundAll = false
        break
      }
      events.push(event)
    }
    if (!foundAll) {
      mismatches.push({ id: span.id, reason: 'missing-events' })
      continue
    }
    const actual = computeHash(events)
    if (actual !== span.hash) {
      mismatches.push({ id: span.id, reason: 'hash', expected: span.hash, actual })
    }
  }
  return mismatches
}

/** One verification summary line set shared by the command and tests. */
export function formatVerifyReport({ coverage, hashMismatches, spanCount }) {
  const covered = coverage.total - coverage.missing.length
  const ok = coverage.missing.length === 0 && hashMismatches.length === 0
  const lines = [
    `MemFold verify: ${ok ? 'OK' : 'FAILED'}`,
    `pages=${spanCount} covered=${covered}/${coverage.total} (${(coverage.ratio * 100).toFixed(1)}%)`,
    `hashMismatches=${hashMismatches.length}`,
  ]
  if (coverage.missing.length > 0) lines.push(`missingSeqs=${coverage.missing.slice(0, 50).join(',')}`)
  for (const mismatch of hashMismatches.slice(0, 20)) {
    lines.push(`mismatch ${mismatch.id}: ${mismatch.reason}`)
  }
  return { ok, text: lines.join('\n') }
}
