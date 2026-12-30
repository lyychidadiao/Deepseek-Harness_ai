/** Exact substring or regex search over extracted event texts. */
export function searchEntries(entries, query, options = {}) {
  const limit = Math.max(1, Math.floor(Number(options.limit) || 8))
  const q = String(query ?? '')
  if (q.length === 0) return { hits: [], total: 0 }
  let pattern = null
  if (options.useRegex === true) {
    try {
      pattern = new RegExp(q, 'i')
    } catch (error) {
      throw new Error(`invalid regular expression: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const lower = q.toLowerCase()
  const hits = []
  for (const entry of entries ?? []) {
    const text = String(entry.text ?? '')
    let index = -1
    if (pattern !== null) {
      pattern.lastIndex = 0
      const match = pattern.exec(text)
      if (match !== null) index = match.index
    } else {
      index = text.toLowerCase().indexOf(lower)
    }
    if (index < 0) continue
    const from = Math.max(0, index - 60)
    const to = Math.min(text.length, index + 160)
    const snippet = (from > 0 ? '…' : '')
      + text.slice(from, to).replace(/\s+/g, ' ')
      + (to < text.length ? '…' : '')
    hits.push({ seq: entry.seq, id: entry.id ?? null, snippet })
    if (hits.length >= limit) break
  }
  return { hits, total: hits.length }
}

/** Render search hits for a model-facing tool result. */
export function formatSearchHits(query, result) {
  if (result.hits.length === 0) return `memfold_search: no matches for "${query}".`
  const lines = [`memfold_search: ${result.total} hit(s) for "${query}". Use memfold_recall(ids=[...]) for exact originals.`]
  for (const hit of result.hits) {
    lines.push(`- ${hit.id !== null ? `${hit.id} (seq ${hit.seq})` : `seq ${hit.seq}`}: ${hit.snippet}`)
  }
  return lines.join('\n')
}
