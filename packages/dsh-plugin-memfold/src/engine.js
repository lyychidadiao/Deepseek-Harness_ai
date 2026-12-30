import z from '@deepseek-ai/schemastery'
import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic'
import { renderDirectory } from './core/index.js'
import { handleMemfoldCommand } from './commands.js'
import { buildManifestForRange } from './manifest-builder.js'
import { normalizeMemfoldOptions } from './options.js'
import { createRecallTool, createSearchTool } from './tools.js'

const policySchemas = {
  thresholdRatio: z.number(),
  headroomTokens: z.number().step(1).min(0),
  retainTail: z.boolean(),
  retainRatio: z.number(),
  retainTokens: z.number().step(1).min(0),
  quoteRatio: z.number(),
  quoteTokens: z.number().step(1).min(0),
  quoteBeforeSummary: z.boolean(),
  includeFailedToolCalls: z.boolean(),
  summarizationProvider: z.string(),
  summarizationModel: z.string(),
  maxTokens: z.number().step(1).min(1),
  minSummaryTokens: z.number().step(1).min(1),
  maxSummaryOmissions: z.number().step(1).min(0),
  summaryToolResultLimits: z.object({
    thresholdChars: z.number().step(1).min(1),
    headChars: z.number().step(1).min(0),
    tailChars: z.number().step(1).min(0),
  }),
  maxPressureFailures: z.number().step(1).min(1),
  maxOverflowRetries: z.number().step(1).min(0),
}

const modelPolicySchema = z.object({
  provider: z.string().required(),
  model: z.string().required(),
  ...policySchemas,
})

const memfoldSchema = z.object({
  recallPageChars: z.number().step(1).min(200),
  searchTopK: z.number().step(1).min(1),
  pinKeywords: z.array(z.string()),
  pinLastUserMessages: z.number().step(1).min(0),
})

/**
 * MemFold compaction backend.
 *
 * Inherits every trigger, transaction, retention rule, overflow retry, model
 * switch check and configuration key from BasicCompactionEngine. Only the
 * `summarize()` content hook is extended: the checkpoint starts with a
 * reversible page directory and the original summaries still follow it.
 */
export default class MemfoldEngine extends BasicCompactionEngine {
  static inject = ['llm', 'tokenMeter', 'sessions', 'sessionProjections']

  static Config = z.object({
    ...policySchemas,
    modelPolicies: z.array(modelPolicySchema),
    auto: z.boolean(),
    memfold: memfoldSchema,
  })

  constructor(ctx, config = {}) {
    const { memfold, ...basicConfig } = config ?? {}
    const options = normalizeMemfoldOptions(memfold)
    super(ctx, basicConfig)
    this.memfoldOptions = options
    this.memfoldPending = new WeakMap()
    const engine = this
    ctx.inject(['tools'], (scoped) => {
      scoped.effect(function* () {
        yield scoped.tools.register(createRecallTool(engine))
        yield scoped.tools.register(createSearchTool(engine))
      }, 'memfold tools')
    })
    ctx.inject(['commands'], (scoped) => {
      scoped.effect(function* () {
        yield scoped.commands.register({
          name: 'memfold',
          description: 'Inspect MemFold memory pages',
          input: { hint: 'verify | stats | history' },
          handler: invocation => handleMemfoldCommand(engine, invocation),
        })
      }, 'memfold command')
    })
  }

  /** Remember which surface range this transaction is replacing so summarize() can page it. */
  async compactRange(start, end, agent, options, signal) {
    this.memfoldPending.set(agent.session, { start, end })
    try {
      return await super.compactRange(start, end, agent, options, signal)
    } finally {
      this.memfoldPending.delete(agent.session)
    }
  }

  /** Prepend the lossless page directory to the built-in checkpoint summary. */
  async summarize(input, agent, signal) {
    const base = await super.summarize(input, agent, signal)
    const pending = this.memfoldPending.get(agent.session)
    if (!pending) return base
    let manifest
    try {
      manifest = await buildManifestForRange(agent.session, pending.start, pending.end, this.memfoldOptions)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.ctx.logger?.warn?.(`memfold: could not build page index (${message}); keeping plain checkpoint`)
      return base
    }
    if (!manifest || manifest.spans.length === 0) return base
    return {
      ...base,
      summary: [
        { type: 'text', text: renderDirectory(manifest) },
        { type: 'text', text: '\n\nNarrative orientation (non-authoritative; fetch the pages above before relying on details):\n' },
        ...base.summary,
      ],
    }
  }
}
