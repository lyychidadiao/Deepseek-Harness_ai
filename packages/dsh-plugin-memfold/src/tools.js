import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  eventPlainText, formatSearchHits, paginateText, renderSpanRecord,
  searchEntries,
} from './core/index.js'
import { loadManifestsFromSurface, pageIdBySeq } from './session-access.js'

function requireSession(exec) {
  const session = exec?.agent?.session
  if (!session) throw new Error('memfold tools require an agent session')
  return session
}

export function createRecallTool(engine) {
  return defineTool({
    name: 'memfold_recall',
    description: 'Fetch the verbatim original events behind MemFold memory pages. Use page ids from the MemFold index or memfold_search. Returns exact stored payload JSON with a sha256 verification; long results are paginated.',
    parameters: {
      ids: {
        type: 'array',
        items: { type: 'string' },
        required: true,
        description: 'Memory page ids to fetch, for example ["m12"].',
      },
      cursor: {
        type: 'string',
        description: 'Continuation cursor printed by a previous call.',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const session = requireSession(exec)
      const manifest = await loadManifestsFromSurface(session)
      const byId = new Map(manifest.spans.map(span => [span.id, span]))
      const records = []
      const missing = []
      for (const id of args.ids) {
        const span = byId.get(String(id))
        if (!span) {
          missing.push(String(id))
          continue
        }
        const events = await session.readEvents(span.start, span.end + 1)
        records.push(renderSpanRecord(span, events).text)
      }
      if (records.length === 0) {
        return `memfold_recall: no such page(s): ${missing.join(', ')}. Pages are listed in the MemFold index.`
      }
      let full = records.join('\n\n')
      if (missing.length > 0) full += `\n\n[missing pages: ${missing.join(', ')}]`
      const page = paginateText(full, args.cursor, engine.memfoldOptions.recallPageChars)
      return page.nextCursor === undefined
        ? page.text
        : `${page.text}\n\n[more: call memfold_recall with the same ids and cursor="${page.nextCursor}"]`
    },
  })
}

export function createSearchTool(engine) {
  return defineTool({
    name: 'memfold_search',
    description: 'Search the current session history, including history compressed out of the context window, by exact substring or case-insensitive regular expression. Returns matching event seqs and MemFold page ids; fetch originals with memfold_recall.',
    parameters: {
      query: {
        type: 'string',
        required: true,
        description: 'Text or regular expression to locate.',
      },
      regex: {
        type: 'boolean',
        description: 'Treat query as a regular expression.',
      },
      limit: {
        type: 'integer',
        description: 'Maximum number of hits; defaults to the MemFold setting.',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const session = requireSession(exec)
      const events = await session.readEvents(0, session.seq)
      const manifest = await loadManifestsFromSurface(session)
      const ids = pageIdBySeq(manifest)
      const entries = events.map((event) => {
        const plain = eventPlainText(event)
        const json = JSON.stringify(event.data ?? null)
        return { seq: event.seq, id: ids.get(event.seq) ?? null, text: `${plain}\n${json}` }
      })
      const limit = args.limit ?? engine.memfoldOptions.searchTopK
      const result = searchEntries(entries, args.query, { limit, useRegex: args.regex === true })
      return formatSearchHits(args.query, result)
    },
  })
}
