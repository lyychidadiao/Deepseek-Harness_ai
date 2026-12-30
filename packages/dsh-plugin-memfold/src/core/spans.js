import { sha256Hex } from './hash.js'

export const MEMFOLD_DIR_OPEN = '<memfold v1>'
export const MEMFOLD_DIR_CLOSE = '</memfold v1>'
export const MEMFOLD_MANIFEST_OPEN = '<memfold-manifest>'
export const MEMFOLD_MANIFEST_CLOSE = '</memfold-manifest>'

export function codePointLength(text) {
  return Array.from(String(text)).length
}

export function truncateCodePoints(text, max) {
  const cps = Array.from(String(text))
  if (cps.length <= max) return cps.join('')
  return cps.slice(0, max).join('') + '…'
}

/** Canonical JSON of the durable event payload; the hash covers exactly this string. */
export function canonicalEventText(event) {
  return JSON.stringify(event?.data ?? null)
}

/** Extract plain text from any content-block array without depending on block ordering rules. */
export function blocksToText(blocks) {
  if (!Array.isArray(blocks)) {
    if (typeof blocks === 'string') return blocks
    return ''
  }
  const parts = []
  for (const block of blocks) {
    if (typeof block === 'string') {
      if (block) parts.push(block)
      continue
    }
    if (!block || typeof block !== 'object') continue
    if (typeof block.text === 'string' && block.text) {
      parts.push(block.text)
      continue
    }
    if (typeof block.thinking === 'string' && block.thinking) {
      parts.push(block.thinking)
      continue
    }
    if (Array.isArray(block.content)) {
      const nested = blocksToText(block.content)
      if (nested) parts.push(nested)
      continue
    }
    if (block.type === 'tool-call' || block.type === 'tool_call' || block.type === 'tool-use') {
      let args = ''
      try {
        args = JSON.stringify(block.arguments ?? block.input ?? '')
      } catch {
        args = ''
      }
      parts.push(`[call ${block.name ?? ''} ${args}]`)
      continue
    }
    if (block.type === 'tool-result' || block.type === 'tool_result') {
      parts.push(`[result ${typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? block.result ?? '')}]`)
      continue
    }
    if (block.type === 'image') {
      parts.push(`[image ${block.name ?? block.path ?? block.attachment ?? ''}]`)
      continue
    }
    if (block.type === 'file') {
      parts.push(`[file ${block.name ?? block.path ?? block.attachment ?? ''}]`)
    }
  }
  return parts.join(' ')
}

/** Plain text of one durable event, used for page labels and pin matching only. */
export function eventPlainText(event) {
  const data = event?.data
  if (!data) return ''
  if (event.type === 'user/message') return blocksToText(data.content)
  if (data.message) return blocksToText(data.message.content)
  if (typeof data === 'string') return data
  try {
    return JSON.stringify(data)
  } catch {
    return ''
  }
}

export function kindOfEvent(event) {
  switch (event?.type) {
    case 'user/message': return 'user'
    case 'assistant/message': return 'assistant'
    case 'tool/result': return 'tool-result'
    case 'system/message': return 'system'
    case 'developer/message': return 'developer'
    case 'compaction/summary': return 'compaction-summary'
    default: return 'other'
  }
}

export function makeLabel(text, max = 60) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (flat.length === 0) return '(empty)'
  return truncateCodePoints(flat, max)
}

/** One event becomes one addressable, hash-verified memory page. */
export function createSpan(id, event) {
  const canonical = canonicalEventText(event)
  const plain = eventPlainText(event)
  const isCheckpoint = event?.type === 'user/message'
    && plain.includes(MEMFOLD_DIR_OPEN)
    && plain.includes(MEMFOLD_MANIFEST_OPEN)
  const kind = isCheckpoint ? 'checkpoint' : kindOfEvent(event)
  const chars = codePointLength(canonical)
  return {
    id,
    start: event.seq,
    end: event.seq,
    kind,
    tokens: Math.max(1, Math.ceil(chars / 4)),
    chars,
    hash: sha256Hex(canonical),
    label: makeLabel(plain),
  }
}

export function spanContentHash(events) {
  return sha256Hex(events.map(canonicalEventText).join('\n\n'))
}

export function nextSpanNumber(spans) {
  let max = 0
  for (const span of spans ?? []) {
    const match = /^m(\d+)$/.exec(String(span.id))
    if (!match) continue
    const n = Number(match[1])
    if (Number.isSafeInteger(n) && n > max) max = n
  }
  return max + 1
}

export function spanCoversSeq(span, seq) {
  return seq >= span.start && seq <= span.end
}

/** Whether a user page should be pinned because it carries an explicit constraint or correction. */
export function matchesPinKeywords(text, keywords) {
  const haystack = String(text ?? '').toLowerCase()
  if (haystack.length === 0) return false
  for (const keyword of keywords ?? []) {
    const needle = String(keyword).toLowerCase()
    if (needle.length > 0 && haystack.includes(needle)) return true
  }
  return false
}
