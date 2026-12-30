import { encodeManifest, sortSpans } from './manifest.js'
import { MEMFOLD_DIR_OPEN, MEMFOLD_DIR_CLOSE } from './spans.js'

/**
 * Deterministic checkpoint directory: pinned constraints, every page, and the
 * machine-readable manifest, all inside text the model can read.
 */
export function renderDirectory(manifest) {
  const spans = sortSpans(manifest.spans ?? [])
  const pinned = new Set(manifest.pinned ?? [])
  const lines = [
    MEMFOLD_DIR_OPEN,
    'MemFold memory index. Pages below are stored losslessly outside the window.',
    'Call memfold_recall(ids=[...]) for verbatim originals; call memfold_search(query) to locate a page.',
    'The index is authoritative for page existence. Narrative text is orientation only; fetch originals before relying on details.',
  ]
  if (pinned.size > 0) {
    lines.push('Pinned pages:')
    for (const span of spans) {
      if (!pinned.has(span.id)) continue
      lines.push(`  * ${span.id} ${span.kind} seq ${span.start}${span.end !== span.start ? `-${span.end}` : ''} ${span.label}`)
    }
  }
  lines.push('Directory:')
  for (const span of spans) {
    lines.push(`  ${span.id} ${span.kind} seq ${span.start}${span.end !== span.start ? `-${span.end}` : ''} ~${span.tokens}tok ${span.label}`)
  }
  lines.push(encodeManifest({ ...manifest, spans }))
  lines.push(MEMFOLD_DIR_CLOSE)
  return lines.join('\n')
}
