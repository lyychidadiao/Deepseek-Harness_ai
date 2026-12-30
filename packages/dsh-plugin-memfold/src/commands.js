import {
  formatVerifyReport, sortSpans, spanContentHash, verifyCoverage, verifySpanHashes,
} from './core/index.js'
import { loadManifestsFromSurface } from './session-access.js'

const USAGE = 'Usage: /memfold verify | /memfold stats | /memfold history'

async function loadAllContext(session) {
  const manifest = await loadManifestsFromSurface(session)
  const events = await session.readEvents(0, session.seq)
  const bySeq = new Map(events.map(event => [event.seq, event]))
  return { manifest, events, bySeq }
}

export async function handleMemfoldCommand(engine, invocation) {
  const arg = String(invocation.rawInput ?? '').trim().toLowerCase()
  if (arg === '' || arg === 'help') return { kind: 'success', text: USAGE }
  const session = invocation.agent?.session
  if (!session) return { kind: 'error', text: 'MemFold requires a session.' }

  if (arg === 'history') {
    const { manifest } = await loadAllContext(session)
    if (manifest.spans.length === 0) return { kind: 'success', text: 'MemFold history: no pages yet.' }
    const pinned = new Set(manifest.pinned)
    const lines = [`MemFold history: ${manifest.spans.length} page(s)`]
    for (const span of sortSpans(manifest.spans)) {
      lines.push(`${pinned.has(span.id) ? '*' : ' '} ${span.id} ${span.kind} seq ${span.start}${span.end !== span.start ? `-${span.end}` : ''} ~${span.tokens}tok ${span.label}`)
    }
    return { kind: 'success', text: lines.join('\n') }
  }

  if (arg === 'stats') {
    const { manifest, events } = await loadAllContext(session)
    const summaryEvents = events.filter(event => event.type === 'compaction/summary')
    const shadowedTokens = summaryEvents.reduce((sum, event) => sum + (Number(event.data?.shadowedTokenCount) || 0), 0)
    const pageTokens = manifest.spans.reduce((sum, span) => sum + (Number(span.tokens) || 0), 0)
    const ratio = pageTokens > 0 ? (shadowedTokens / pageTokens).toFixed(1) : 'n/a'
    return {
      kind: 'success',
      text: [
        `MemFold stats: pages=${manifest.spans.length} pinned=${manifest.pinned.length}`,
        `checkpoints=${summaryEvents.length} shadowedTokens~${shadowedTokens} pageTokens~${pageTokens} ratio~${ratio}x`,
      ].join('\n'),
    }
  }

  if (arg === 'verify') {
    const { manifest, events, bySeq } = await loadAllContext(session)
    const fields = []
    for (const event of events) {
      if (event.type === 'compaction/summary' && Array.isArray(event.data?.shadowedSeqs)) {
        fields.push(...event.data.shadowedSeqs)
      }
    }
    const coverage = verifyCoverage(manifest.spans, [...new Set(fields)])
    const hashMismatches = verifySpanHashes(manifest.spans, bySeq, spanContentHash)
    const report = formatVerifyReport({ coverage, hashMismatches, spanCount: manifest.spans.length })
    return { kind: report.ok ? 'success' : 'error', text: report.text }
  }

  return { kind: 'error', text: USAGE }
}
