import {
  createSpan, eventPlainText, extractManifestsFromEvent, matchesPinKeywords,
  mergeManifests, nextSpanNumber, sortSpans,
} from './core/index.js'

/**
 * Build the page table for the surface range [start, end].
 * Earlier manifests embedded in folded checkpoints are merged so their pages
 * keep the same ids and still point at the first original events.
 */
export async function buildManifestForRange(session, start, end, options) {
  const nodes = [...session.surface.nodes]
  const i0 = nodes.indexOf(start)
  const i1 = nodes.indexOf(end)
  if (i0 < 0 || i1 < 0 || i1 < i0) return null
  const seqs = nodes.slice(i0, i1 + 1)
  if (seqs.length === 0) return null
  const minSeq = Math.min(...seqs)
  const maxSeq = Math.max(...seqs)
  const events = await session.readEvents(minSeq, Math.min(maxSeq + 1, session.seq))
  const bySeq = new Map(events.map(event => [event.seq, event]))

  const inline = []
  for (const seq of seqs) {
    const event = bySeq.get(seq)
    if (event) inline.push(...extractManifestsFromEvent(event))
  }
  const merged = mergeManifests(inline)
  const spans = [...merged.spans]
  const pinned = new Set(merged.pinned)

  const covered = new Set()
  for (const span of spans) {
    for (let seq = span.start; seq <= span.end; seq++) covered.add(seq)
  }

  let nextId = nextSpanNumber(spans)
  const newUserSpans = []
  for (const seq of seqs) {
    if (covered.has(seq)) continue
    const event = bySeq.get(seq)
    if (!event) continue
    const span = createSpan(`m${nextId++}`, event)
    spans.push(span)
    covered.add(seq)
    if (span.kind === 'user') {
      if (matchesPinKeywords(eventPlainText(event), options.pinKeywords)) pinned.add(span.id)
      newUserSpans.push(span.id)
    }
  }

  const tail = Math.max(0, Number(options.pinLastUserMessages) || 0)
  for (const id of newUserSpans.slice(-tail)) pinned.add(id)

  const existing = new Set(spans.map(span => span.id))
  return {
    version: 1,
    pinned: [...pinned].filter(id => existing.has(id)),
    spans: sortSpans(spans),
  }
}
