import { canonicalEventText, spanContentHash } from './spans.js'

/** Render one page's exact event payloads plus its verification status. */
export function renderSpanRecord(span, events) {
  const content = events.map(canonicalEventText).join('\n\n')
  const actual = spanContentHash(events)
  const verified = actual === span.hash
  const spanSeq = span.end !== span.start ? `${span.start}-${span.end}` : String(span.start)
  const header = `[memfold ${span.id}] kind=${span.kind} seq=${spanSeq} sha256=${verified ? 'OK' : `MISMATCH expected ${span.hash} got ${actual}`}`
  return { text: `${header}\n${content}`, verified, actual, content }
}

/** Paginate by Unicode code points so a page boundary never splits a surrogate pair. */
export function paginateText(text, cursor, pageChars = 6000) {
  const cps = Array.from(String(text))
  let start = 0
  if (cursor !== undefined && cursor !== null && cursor !== '') {
    start = Number(cursor)
    if (!Number.isSafeInteger(start) || start < 0 || start > cps.length) {
      throw new Error('invalid recall cursor')
    }
  }
  const budget = Math.max(200, Math.floor(Number(pageChars) || 6000))
  const end = Math.min(cps.length, start + budget)
  return {
    text: cps.slice(start, end).join(''),
    nextCursor: end < cps.length ? String(end) : undefined,
  }
}
