import test from 'node:test'
import assert from 'node:assert/strict'
import { extractManifestsFromText } from '@memfold/core'
import MemfoldEngine from '../src/engine.js'

const userEvent = (seq, text) => ({
  seq, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text }] },
})
const assistantEvent = (seq, text) => ({
  seq, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text }] } },
})

function makeSession() {
  const events = [userEvent(0, '必须保留审计日志'), assistantEvent(1, '好的，会保留'), userEvent(2, '其他提问')]
  const session = {
    events,
    nodes: [0, 1, 2],
    get seq() { return events.length },
    surface: { get nodes() { return session.nodes } },
    async readEvents(from = 0, to = events.length) {
      return events.slice(from, Math.min(to ?? events.length, events.length))
    },
  }
  return session
}

function makeCtx() {
  const tools = []
  const commands = []
  const disposers = []
  const ctx = {
    logger: { warn() {} },
    effect(fn) {
      const iterator = fn()
      for (const value of iterator) {
        if (typeof value === 'function') disposers.push(value)
      }
      return () => {}
    },
    inject(_deps, callback) {
      const scoped = {
        effect: ctx.effect,
        tools: { register: (tool) => { tools.push(tool); return () => {} } },
        commands: { register: (command) => { commands.push(command); return () => {} } },
      }
      callback(scoped)
    },
  }
  return { ctx, tools, commands }
}

test('engine registers tools and command, compacts into a recoverable directory, recalls exact original', async () => {
  const { ctx, tools, commands } = makeCtx()
  const engine = new MemfoldEngine(ctx, {})
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['memfold_recall', 'memfold_search'])
  assert.equal(commands.length, 1)
  assert.equal(commands[0].name, 'memfold')

  const session = makeSession()
  const agent = { session, options: {} }
  const result = await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)
  assert.ok(result)
  const directoryText = result.summary.filter(block => block.type === 'text').map(block => block.text).join('\n')
  assert.match(directoryText, /<memfold v1>/)
  const manifests = extractManifestsFromText(directoryText)
  assert.equal(manifests.length, 1)
  assert.deepEqual(manifests[0].spans.map(span => span.start), [0, 1, 2])
  // m1 matches the constraint keyword; m3 is the most recent user message and is pinned by policy.
  assert.deepEqual([...manifests[0].pinned].sort(), ['m1', 'm3'])
  assert.match(directoryText, /NARRATIVE/)

  // Surface now holds only the checkpoint; recall must still resolve m1 to the shadowed event.
  assert.equal(session.nodes.length, 1)
  assert.equal(session.events[session.nodes[0]].type, 'user/message')
  const recallTool = tools.find(tool => tool.name === 'memfold_recall')
  const recalled = await recallTool.execute({ ids: ['m1'] }, { agent })
  assert.match(recalled, /必须保留审计日志/)
  assert.match(recalled, /sha256=OK/)
  const missing = await recallTool.execute({ ids: ['m999'] }, { agent })
  assert.match(missing, /no such page/)

  const searchTool = tools.find(tool => tool.name === 'memfold_search')
  const found = await searchTool.execute({ query: '审计' }, { agent })
  assert.match(found, /m1 \(seq 0\)/)

  const verify = await commands[0].handler({ rawInput: 'verify', agent, signal: new AbortController().signal })
  assert.equal(verify.kind, 'success')
  assert.match(verify.text, /covered=3\/3/)
  assert.match(verify.text, /hashMismatches=0/)

  const stats = await commands[0].handler({ rawInput: 'stats', agent })
  assert.match(stats.text, /pages=3 pinned=2/)
})
