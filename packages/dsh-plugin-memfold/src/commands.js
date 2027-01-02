import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  eventPlainText, formatVerifyReport, sortSpans, spanContentHash, verifyCoverage, verifySpanHashes,
} from './core/index.js'
import { loadManifestsFromSurface } from './session-access.js'

const USAGE = 'Usage: /memfold verify | stats | history | export'

/** Human-readable Markdown backup of every addressable page, with hash status. */
export function buildExportMarkdown(manifest, events, { sessionId, exportedAt } = {}) {
  const lines = [
    '# MemFold 记忆页导出',
    '',
    `- 会话：${sessionId ?? 'unknown'}`,
    `- 导出时间：${exportedAt ?? new Date().toISOString()}`,
    `- 记忆页：${manifest.spans.length} 页 · 固定：${manifest.pinned.length} 页`,
    '',
    '> 摘要只做导航；以下为原文页逐字内容，SHA-256 可验证。',
    '',
  ]
  const bySeq = new Map(events.map(event => [event.seq, event]))
  const pinned = new Set(manifest.pinned)
  for (const span of sortSpans(manifest.spans)) {
    const spanEvents = []
    for (let seq = span.start; seq <= span.end; seq++) {
      const event = bySeq.get(seq)
      if (event) spanEvents.push(event)
    }
    const verified = spanContentHash(spanEvents) === span.hash
    const plain = spanEvents.map(eventPlainText).filter(Boolean).join('\n\n')
    const range = span.end !== span.start ? `${span.start}-${span.end}` : String(span.start)
    lines.push(`## ${pinned.has(span.id) ? '★ ' : ''}${span.id} · ${span.kind} · seq ${range}`)
    lines.push('')
    lines.push(`- 校验：${verified ? 'OK' : 'MISMATCH'}`)
    lines.push(`- SHA-256：${span.hash}`)
    lines.push(`- 标签：${span.label}`)
    lines.push('')
    lines.push(plain || '（此页无纯文本内容）')
    lines.push('')
  }
  return lines.join('\n')
}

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

  if (arg === 'export') {
    const { manifest, events } = await loadAllContext(session)
    if (manifest.spans.length === 0) return { kind: 'success', text: 'MemFold export: no pages yet.' }
    const wd = engine.ctx?.get?.('workingDirectory')?.get?.(session) ?? process.cwd()
    const dir = path.join(wd, '.memfold', 'exports')
    const now = new Date()
    const stamp = now.toISOString().replace(/[:.]/g, '-')
    const file = path.join(dir, `memfold-export-${stamp}.md`)
    try {
      await mkdir(dir, { recursive: true })
      const markdown = buildExportMarkdown(manifest, events, { sessionId: session.id, exportedAt: now.toISOString() })
      await writeFile(file, markdown, 'utf8')
      return { kind: 'success', text: `MemFold export: wrote ${manifest.spans.length} page(s) to ${file} (${markdown.length} chars).` }
    } catch (error) {
      return { kind: 'error', text: `MemFold export failed: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  return { kind: 'error', text: USAGE }
}
