import { MEMFOLD_MANIFEST_OPEN, MEMFOLD_MANIFEST_CLOSE } from './spans.js'

export const MANIFEST_VERSION = 1

/** Serialize the page table. Arrays keep the embedded JSON compact inside a checkpoint. */
export function encodeManifest(manifest) {
  const payload = {
    v: MANIFEST_VERSION,
    p: [...new Set(manifest.pinned ?? [])],
    s: (manifest.spans ?? []).map(span => [
      span.id, span.start, span.end, span.kind, span.tokens, span.chars, span.hash, span.label,
    ]),
  }
  return `${MEMFOLD_MANIFEST_OPEN}\n${JSON.stringify(payload)}\n${MEMFOLD_MANIFEST_CLOSE}`
}

export function decodeManifest(raw) {
  const value = JSON.parse(raw)
  if (!value || value.v !== MANIFEST_VERSION || !Array.isArray(value.s)) {
    throw new Error('not a memfold v1 manifest')
  }
  const spans = value.s.map((row) => {
    if (!Array.isArray(row) || row.length < 8) throw new Error('malformed memfold span row')
    const [id, start, end, kind, tokens, chars, hash, label] = row
    if (typeof id !== 'string' || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
      || typeof kind !== 'string' || typeof hash !== 'string' || typeof label !== 'string') {
      throw new Error('malformed memfold span fields')
    }
    return { id, start, end, kind, tokens, chars, hash, label }
  })
  const pinned = Array.isArray(value.p) ? value.p.filter(id => typeof id === 'string') : []
  return { version: MANIFEST_VERSION, pinned, spans }
}

/** Find every embedded manifest in one checkpoint text; malformed blocks are ignored. */
export function extractManifestsFromText(text) {
  if (typeof text !== 'string' || !text.includes(MEMFOLD_MANIFEST_OPEN)) return []
  const out = []
  const re = /<memfold-manifest>\s*([\s\S]*?)\s*<\/memfold-manifest>/g
  let match
  while ((match = re.exec(text)) !== null) {
    try {
      out.push(decodeManifest(match[1]))
    } catch {
      // A user could paste a fake block into a prompt; only valid manifests count.
    }
  }
  return out
}

/** Extract manifests from the text blocks of a durable event (usually a user checkpoint). */
export function extractManifestsFromEvent(event) {
  const data = event?.data
  const blocks = event?.type === 'user/message' ? data?.content : data?.message?.content
  if (!Array.isArray(blocks)) return []
  const out = []
  for (const block of blocks) {
    if (block && typeof block === 'object' && typeof block.text === 'string') {
      out.push(...extractManifestsFromText(block.text))
    }
  }
  return out
}

/** Union manifests by page id; first definition of an id wins so ids stay stable. */
export function mergeManifests(manifests) {
  const byId = new Map()
  const pinned = new Set()
  for (const manifest of manifests ?? []) {
    if (!manifest) continue
    for (const id of manifest.pinned ?? []) pinned.add(id)
    for (const span of manifest.spans ?? []) {
      if (!byId.has(span.id)) byId.set(span.id, span)
    }
  }
  return { version: MANIFEST_VERSION, pinned: [...pinned], spans: [...byId.values()] }
}

export function sortSpans(spans) {
  return [...spans].sort((a, b) => a.start - b.start
    || String(a.id).localeCompare(String(b.id), undefined, { numeric: true }))
}
