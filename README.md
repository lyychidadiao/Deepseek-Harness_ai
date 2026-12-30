# MemFold · 折页

> **无损的，才叫压缩。** 账本一字不丢，窗口只放页表。

![version](https://img.shields.io/badge/version-0.1.0-4f46e5)
![tests](https://img.shields.io/badge/tests-20%20passing-10b981)
![license](https://img.shields.io/badge/license-MIT-0ea5e9)
![node](https://img.shields.io/badge/node-%3E%3D20-3c873a)

DeepSeek Harness 的上下文压缩后端：为 `dsh-compaction` 接缝提供**可逆分页**能力。被折叠的历史不会消失，它们被编成带稳定 ID、序号与 SHA-256 的记忆页，随时可被模型逐字召回，也可被用户一键对账校验。

---

## 目录

- [为什么是 MemFold](#为什么是-memfold)
- [架构总览](#架构总览)
- [核心机制](#核心机制)
- [代码巡礼](#代码巡礼)
- [能力矩阵](#能力矩阵)
- [实测效果](#实测效果)
- [快速开始](#快速开始)
- [配置参考](#配置参考)
- [工具与命令](#工具与命令)
- [测试与验证](#测试与验证)
- [已知限制](#已知限制)
- [路线图](#路线图)

---

## 为什么是 MemFold

内置 `dsh-compaction-basic` 把旧历史换成一段模型摘要；之后的模型看到的只剩那段文本——**摘要即记忆，错一个字就丢一段历史**。

MemFold 换了个思路：

| | 内置压缩 | MemFold |
|---|---|---|
| 压缩产物 | 一段摘要文本 | 可读目录 + 机器可读清单 + 摘要 |
| 被折叠的原始事件 | 留在日志里，但模型看不见、也访问不到 | 登记为记忆页，带 ID / 序号 / 哈希 |
| 取回细节 | 无法直接取回 | `memfold_recall` 逐字取回原文 |
| 查找历史 | 只能靠摘要里写了什么 | `memfold_search` 精确子串 / 正则检索 |
| 再次折叠 | 摘要的摘要 | 旧清单合并进新清单，叶子永远指向最初事件 |
| 可验证性 | 无 | SHA-256 + 覆盖率对账 |
| 内置触发/事务/配置 | — | 全部继承，一项不少 |

---

## 架构总览

```mermaid
flowchart TD
    subgraph DSH["DeepSeek Harness 运行时"]
        E["MemfoldEngine\n(继承 BasicCompactionEngine)"]
        T["tools: memfold_recall / memfold_search"]
        C["command: /memfold"]
        B["内置能力：auto / overflow / model-switch / /compact\npruner / image-offload / bracket lock / tokenMeter"]
    end
    L["Session Log\n(只追加，唯一真相)"]
    P["MemfoldManifest\nm1 → seq 12\nm2 → seq 13\n..."]
    K["Checkpoint (user/message)\n目录 + 清单 + 叙述摘要"]
    E -->|"复用"| B
    E -->|"compactRange 记录区间\nsummarize 前置目录"| K
    K --> L
    E -.->|"构建/合并"| P
    P -.->|"内嵌"| K
    T -->|"readEvents 取回原事件"| L
    C -->|"verify / stats / history"| P
```

**设计原则**：账本（session log）永远不改；检查点是可重建视图；记忆页只读；召回只追加工具结果、不改写历史。

---

## 核心机制

### 1. 可逆检查点

每次压缩生成一条标准的替换 `user/message`，携带稳定压缩来源标记，内容形如：

```text
<memfold v1>
MemFold memory index. Pages below are stored losslessly outside the window.
Call memfold_recall(ids=[...]) for verbatim originals; call memfold_search(query) to locate a page.
The index is authoritative for page existence. Narrative text is orientation only; fetch originals before relying on details.
Pinned pages:
  * m1 user seq 0 必须保留审计日志
Directory:
  m1 user seq 0 ~24tok 必须保留审计日志
  m2 assistant seq 1 ~18tok 好的，会保留
  m3 user seq 2 ~15tok 其他提问
<memfold-manifest>
{"v":1,"p":["m1","m3"],"s":[["m1",0,0,"user",24,96,"5a1c…","必须保留审计日志"],…]}
</memfold-manifest>
</memfold v1>
```

清单行字段：`[id, start, end, kind, tokens, chars, sha256, label]`。检查点仍包裹在内置的 `<compacted-summary>` 框架里，摘要调用照常产出叙述性文本；MemFold 的目录置于其前并声明「叙述非权威」。

### 2. 记忆页表

```js
export function createSpan(id, event) {
  const canonical = canonicalEventText(event)      // JSON.stringify(event.data)
  const plain = eventPlainText(event)
  const isCheckpoint = event?.type === 'user/message'
    && plain.includes(MEMFOLD_DIR_OPEN)
    && plain.includes(MEMFOLD_MANIFEST_OPEN)
  const kind = isCheckpoint ? 'checkpoint' : kindOfEvent(event)
  const chars = codePointLength(canonical)
  return {
    id, start: event.seq, end: event.seq, kind,
    tokens: Math.max(1, Math.ceil(chars / 4)),
    chars,
    hash: sha256Hex(canonical),
    label: makeLabel(plain),
  }
}
```

- **稳定 ID**：新页编号从已有最大编号递增；合并旧清单时旧页永不重编。
- **逐字节哈希**：`sha256Hex(canonicalEventText(event))`，召回时重新计算比对。
- **强制固定**：命中关键词（`必须 / 不要 / 禁止 / must / never …`）的用户页与最近 N 条用户消息自动进 `pinned`。

### 3. 嵌套折叠：永不“摘要的摘要”

```js
export async function buildManifestForRange(session, start, end, options) {
  const nodes = [...session.surface.nodes]
  const i0 = nodes.indexOf(start)
  const i1 = nodes.indexOf(end)
  const seqs = nodes.slice(i0, i1 + 1)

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

  let nextId = nextSpanNumber(spans)
  for (const seq of seqs) {
    if (covered.has(seq)) continue
    const span = createSpan(`m${nextId++}`, bySeq.get(seq))
    spans.push(span)
    if (span.kind === 'user' && matchesPinKeywords(...)) pinned.add(span.id)
    ...
  }
  return { version: 1, pinned: [...pinned], spans: sortSpans(spans) }
}
```

折叠一百次，`m1` 依然指向 `seq 0` 的原始事件；旧检查点本身也作为一页被登记，保证它的叙述文本同样可取回。

### 4. 逐字召回与哈希校验

```js
export function renderSpanRecord(span, events) {
  const content = events.map(canonicalEventText).join('\n\n')
  const actual = spanContentHash(events)
  const verified = actual === span.hash
  const header = `[memfold ${span.id}] kind=${span.kind} seq=${spanSeq} `
    + `sha256=${verified ? 'OK' : `MISMATCH expected ${span.hash} got ${actual}`}`
  return { text: `${header}\n${content}`, verified, actual, content }
}
```

分页按 Unicode 码点切分（不拆代理对），用游标续读，重组后与原文逐字一致。

---

## 代码巡礼

### 引擎：只重写两个方法

`packages/dsh-plugin-memfold/src/engine.js`

```js
export default class MemfoldEngine extends BasicCompactionEngine {
  static inject = ['llm', 'tokenMeter', 'sessions', 'sessionProjections']

  static Config = z.object({
    ...policySchemas,                  // 与内置后端同名同义的全部策略键
    modelPolicies: z.array(modelPolicySchema),
    auto: z.boolean(),
    memfold: memfoldSchema,            // 新增：recallPageChars / searchTopK / pinKeywords / pinLastUserMessages
  })

  constructor(ctx, config = {}) {
    const { memfold, ...basicConfig } = config ?? {}
    const options = normalizeMemfoldOptions(memfold)
    super(ctx, basicConfig)            // 自动压力、溢出恢复、模型切换、/compact、pruner 全部继承
    this.memfoldOptions = options
    this.memfoldPending = new WeakMap()
    // ctx.inject(['tools']) → 注册 memfold_recall / memfold_search
    // ctx.inject(['commands']) → 注册 /memfold
  }

  async compactRange(start, end, agent, options, signal) {
    this.memfoldPending.set(agent.session, { start, end })
    try {
      return await super.compactRange(start, end, agent, options, signal)
    } finally {
      this.memfoldPending.delete(agent.session)
    }
  }

  async summarize(input, agent, signal) {
    const base = await super.summarize(input, agent, signal)
    const pending = this.memfoldPending.get(agent.session)
    if (!pending) return base
    const manifest = await buildManifestForRange(agent.session, pending.start, pending.end, this.memfoldOptions)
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
```

- 用 `WeakMap<Session, {start, end}>` 记住当前事务区间，避免多会话并发时串台。
- `compactRange` 为 `finally` 清理，失败不会残留脏状态。
- 清单构建失败时自动降级为内置检查点，不阻断压缩。

### 召回工具

`packages/dsh-plugin-memfold/src/tools.js`

```js
export function createRecallTool(engine) {
  return defineTool({
    name: 'memfold_recall',
    description: 'Fetch the verbatim original events behind MemFold memory pages. '
      + 'Use page ids from the MemFold index or memfold_search. Returns exact stored payload JSON '
      + 'with a sha256 verification; long results are paginated.',
    parameters: {
      ids: { type: 'array', items: { type: 'string' }, required: true, description: 'Memory page ids to fetch, for example ["m12"].' },
      cursor: { type: 'string', description: 'Continuation cursor printed by a previous call.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args, exec) {
      const session = requireSession(exec)
      const manifest = await loadManifestsFromSurface(session)
      const byId = new Map(manifest.spans.map(span => [span.id, span]))
      const records = []
      for (const id of args.ids) {
        const span = byId.get(String(id))
        if (!span) continue
        const events = await session.readEvents(span.start, span.end + 1)
        records.push(renderSpanRecord(span, events).text)
      }
      const page = paginateText(records.join('\n\n'), args.cursor, engine.memfoldOptions.recallPageChars)
      return page.nextCursor === undefined
        ? page.text
        : `${page.text}\n\n[more: call memfold_recall with the same ids and cursor="${page.nextCursor}"]`
    },
  })
}
```

### 精确检索

```js
export function searchEntries(entries, query, options = {}) {
  const limit = Math.max(1, Math.floor(Number(options.limit) || 8))
  const q = String(query ?? '')
  if (q.length === 0) return { hits: [], total: 0 }
  let pattern = null
  if (options.useRegex === true) {
    try { pattern = new RegExp(q, 'i') }
    catch (error) { throw new Error(`invalid regular expression: ${error.message}`) }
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
    const snippet = (from > 0 ? '…' : '') + text.slice(from, to).replace(/\s+/g, ' ') + (to < text.length ? '…' : '')
    hits.push({ seq: entry.seq, id: entry.id ?? null, snippet })
    if (hits.length >= limit) break
  }
  return { hits, total: hits.length }
}
```

### 对账校验

`packages/dsh-plugin-memfold/src/commands.js`

```js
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
```

输出示例：

```text
MemFold verify: OK
pages=3 covered=3/3 (100.0%)
hashMismatches=0
```

---

## 能力矩阵

**从内置后端原样继承（零重写、零配置差异）**

| 触发 / 入口 | 保留策略（同名配置键） | 配套与安全 |
|---|---|---|
| 压力触发 `floor(min(W×ratio, W−headroom))` 默认 0.9 / 32768 | `retainTail` / `retainRatio` / `retainTokens` | 压缩括号锁、孤立锁检测、单次 close |
| `CONTEXT_WINDOW_EXCEEDED` 溢出恢复，`maxOverflowRetries` | `quoteRatio` / `quoteTokens` / `quoteBeforeSummary` / `includeFailedToolCalls` | 工具配对边界、未读工具结果保留 |
| 输出上限下调截断重试 | `summarizationProvider` / `summarizationModel` / `maxTokens` / `minSummaryTokens` | 检查点缩小校验、失败保留旧 surface |
| 模型切换预检 `MODEL_SWITCH_COMPACTION_FAILED` | `maxSummaryOmissions` / `summaryToolResultLimits` / `maxPressureFailures` | 取消优先、单次关闭、崩溃恢复 |
| `/compact`（复用 `dsh-command-compact`） | `modelPolicies` / `auto` | 摘要热前缀复用、确定性重放 / resume / fork |
| `compactIfNeeded` / `compactNow` / `compactRegion` | — | 工具结果裁剪、图片卸载（配套行保留） |

**MemFold 新增**

| 能力 | 入口 |
|---|---|
| 可逆目录检查点、稳定页 ID、SHA-256 | `src/core/checkpoint.js`、`src/core/spans.js` |
| 旧清单合并、永不摘要摘要、原始指针保持 | `src/manifest-builder.js` |
| 逐字原文取回 + 码点分页 + 校验 | `memfold_recall` |
| 子串 / 正则精确检索（含已折叠事件） | `memfold_search` |
| 硬约束与最近用户消息自动固定 | `pinKeywords` / `pinLastUserMessages` |
| 覆盖率 + 哈希对账、页表统计、历史浏览 | `/memfold verify｜stats｜history` |

---

## 实测效果

![MemFold 在真实 DSH 会话中完成压缩](docs/images/compact-demo.png)

在真实 DeepSeek Harness 会话里执行 `/compact`：一次折叠 **250 条历史记录**、约 **269,878 tokens**。压缩后的检查点内置可逆目录，原事件仍可按页逐字召回，并用 `/memfold verify` 对账。

---

## 快速开始

### 1）运行测试

```bash
node scripts/setup.mjs   # 首次：创建工作区测试链接（仅测试需要）
npm test                 # 20 项测试
```

`node_modules/@deepseek-ai/*` 下是最小 DSH 桩，仅用于测试，不属于发布包。

### 2）安装插件

在 DSH 中通过插件管理器安装 bundle：

```text
plugin_manager install_bundle  <绝对路径>/memfold/packages/dsh-plugin-memfold
```

安装后**新开一个会话**，预设中的压缩后端即切换为 MemFold。`cordis.patch.yml` 已覆盖 `preset-standard / chat / ptc / minimal / cordis` 五个预设声明，只替换隔离压缩组里的那一行：

```yaml
- id: memfold
  name: dsh-plugin-memfold
```

原 `command-compact`、`tool-result-pruner`、`image-offload` 行保留不动。

### 3）自测

```text
/memfold stats
/memfold verify
/memfold history
```

---

## 配置参考

所有 `dsh-compaction-basic` 的配置键沿用原名、原语义、原默认值；新增 `memfold:` 段：

```yaml
- id: memfold
  name: dsh-plugin-memfold
  config:
    thresholdRatio: 0.9
    headroomTokens: 32768
    retainTail: false
    modelPolicies: []
    memfold:
      recallPageChars: 6000      # 每次 recall 的字符预算（按码点分页），整数 ≥ 200
      searchTopK: 8              # 默认检索命中上限
      pinLastUserMessages: 1     # 额外固定的最近用户消息数
      pinKeywords:               # 命中即固定到检查点目录顶部
        - 必须
        - 不要
        - 禁止
        - must
        - never
```

非法配置（未知键、越界、类型不符）在构造时拒绝。

---

## 工具与命令

### 模型工具

| 工具 | 参数 | 返回 |
|---|---|---|
| `memfold_recall` | `ids: string[]`（必填）、`cursor?: string` | 对应页的原始事件 payload JSON，带 `sha256=OK/MISMATCH` 与续读游标 |
| `memfold_search` | `query: string`（必填）、`regex?: boolean`、`limit?: integer` | 命中事件序号、记忆页 ID、摘录片段 |

### 用户命令

| 命令 | 说明 |
|---|---|
| `/compact` | 内置手动压缩，行为与文案不变（由 `dsh-command-compact` 驱动） |
| `/memfold verify` | 对全部 `compaction/summary` 的 `shadowedSeqs` 做覆盖率对账，并重新校验每页 SHA-256 |
| `/memfold stats` | 页数、固定页数、检查点数、折叠前后估算 token 与压缩比 |
| `/memfold history` | 列出全部记忆页与固定标记（`*`） |

---

## 测试与验证

```text
$ npm test

✔ 15 core tests   清单往返 / 畸形块忽略 / 合并去重 / 检查点检测 / 码点截断 /
                  目录渲染 / 哈希校验 / 分页重组 / 覆盖率 / 篡改检测 /
                  中文与正则检索 / 嵌套折叠 ID 稳定与全量覆盖
✔ 4 plugin tests  配置校验 / 仅读表面清单 / 命令处理 / 篡改事件检出
✔ 1 engine smoke  注册 2 工具 + /memfold → 压缩生成内嵌目录 →
                  从被折叠事件逐字 recall → verify: covered=3/3, hashMismatches=0

ℹ tests 20
ℹ pass 20
ℹ fail 0
```

此外：全部 JS 模块通过 `node --check`；所有 JSON 由 Node 解析通过；补丁生成结果校验为 5 个 preset 声明、5 个 `memfold` 行、`@deepseek-ai/dsh-compaction-basic` 引用数 0。

> 真实 DSH 进程内已验证：安装 bundle 后在新会话执行 `/compact`，一次折叠 250 条历史记录（约 269,878 tokens），见上方「实测效果」。

---

## 已知限制

- 叙述性摘要仍来自内置摘要调用，只作方向参考；权威内容是目录页对应的原始事件。
- 摘要请求在较小上下文里省略最旧节点时，摘要只覆盖它读到的部分，但目录仍覆盖完整替换区间。
- 目录与内嵌清单会额外占用检查点 token，极端情况可能触发内置 shrink 校验。
- 尚无 Client 面板，交互通过工具与 `/memfold` 命令完成。
- 仅替换五个 Web 预设内的压缩后端；非预设组合需手动把宿主级 `compaction-basic` 行换成 `dsh-plugin-memfold`。
- `@memfold/core` 在仓库中为薄门面；发布独立包需把实现从插件内拆出。

---

## 路线图

- **v0.2**：Client 目录面板、召回命中统计、`recall` 自动预取固定页、清单按区间分段以控制体积。
- **v0.3**：引用校验（摘要条目必须带可解析 ID）、无损基准测试（千轮合成会话 + 只存在于最早轮次的答案）、发布独立的 `@memfold/core`。

---

## License

MIT © 2026 MemFold Contributors
