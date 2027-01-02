# MemFold 无损压缩

MemFold 是 DeepSeek Harness 的压缩后端：它继承内置 `dsh-compaction-basic` 的全部触发、事务、保留策略和配置键，只把检查点内容扩展为「可逆记忆目录」。

## 它解决什么

内置压缩把旧历史换成一段模型摘要；摘要之后只剩文本，细节会失真。MemFold 在保留摘要的同时，把被替换区间里的每一个原始事件登记为一页可寻址记忆：

- 每页带稳定 ID（如 `m12`）、事件序号、类型、大小与 SHA-256。
- 检查点文本里嵌入了整张目录和机器可读清单，随会话日志持久化。
- 模型可用 `memfold_recall` 逐字取回原文，用 `memfold_search` 精确检索所有历史（包括已折叠出窗口的事件）。
- 再次压缩时，旧目录会被并入新目录，旧 ID 继续指向最初的事件序号。

## 启用后你会得到

- 自动压力压缩、上下文溢出恢复、输出上限截断重试、模型切换预检、`/compact` —— 行为与内置后端一致。
- 检查点前置记忆目录；硬约束与被纠正信息（按关键词及最近用户消息）自动标星固定。
- 两个模型工具：`memfold_recall`、`memfold_search`。
- 四个命令：`/memfold stats`、`/memfold verify`、`/memfold history`、`/memfold export`（把全部记忆页导出为 Markdown 备份，含固定标记与每页 SHA-256 校验状态）。

## 配置

原有 `dsh-compaction-basic` 配置键全部沿用（`thresholdRatio`、`headroomTokens`、`retainTail`、`retainRatio`/`retainTokens`、`quoteRatio`、`quoteTokens`、`quoteBeforeSummary`、`includeFailedToolCalls`、`summarizationProvider`、`summarizationModel`、`maxTokens`、`minSummaryTokens`、`maxSummaryOmissions`、`summaryToolResultLimits`、`maxPressureFailures`、`maxOverflowRetries`、`modelPolicies`、`auto`）。新增：

```yaml
memfold:
  recallPageChars: 6000      # 每次 recall 返回的字符预算，按码点分页
  searchTopK: 8              # 默认命中上限
  pinLastUserMessages: 1     # 每次折叠额外固定的最近用户消息数
  pinKeywords: [不要, 必须, 禁止, must, never]
```

## 命令

- `/memfold stats`：页数、固定页数、压缩检查点数量、估算 token。
- `/memfold history`：列出全部记忆页与固定标记。
- `/memfold verify`：对账全部历史压缩区间的覆盖率，并重新校验每一页的 SHA-256。
- `/memfold export`：将当前会话的全部记忆页导出到工作区 `.memfold/exports/memfold-export-<时间>.md`，每页含标签、SHA-256、校验结果与原文。

## 验证

工作区测试覆盖：清单编解码、检查点解析、目录渲染、原文哈希校验、码点分页、覆盖率对账、篡改检测、精确检索、嵌套折叠后旧 ID 与原始指针保持不变。

## 已知限制

- 叙述性摘要仍由内置摘要调用生成；它是方向性参考，权威内容以目录页对应的原始事件为准。
- 摘要模型若在更小上下文里省略了最旧节点，摘要只覆盖它读到的部分，但目录始终覆盖完整替换区间。
- `dsh-compaction-basic` 的 `summary` 仍受内置 shrink 校验约束；目录会额外占用检查点 token。
- 目前没有额外的 Client 面板；交互通过工具与 `/memfold` 命令提供。
- 只替换了 Web 预设（standard / chat / ptc / minimal / cordis）中的压缩后端；非预设组合需自行把宿主级 `compaction-basic` 行替换为 `dsh-plugin-memfold`。
