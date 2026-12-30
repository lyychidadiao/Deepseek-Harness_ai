# MemFold

DeepSeek Harness 的无损上下文压缩插件：账本不改，窗口只放页表。

## 仓库内容

- `packages/dsh-plugin-memfold/`：可安装的 DSH bundle（`dsh-plugin-memfold`），自包含核心实现。
- `packages/memfold-core/`：`@memfold/core` 的仓库内薄门面与测试。
- `scripts/gen-patch.mjs`：从当前安装的 Web 预设生成 `cordis.patch.yml`（替换压缩组里的后端）。

## 工作原理

1. `MemfoldEngine` 继承内置 `BasicCompactionEngine`，自动获得全部压缩触发、事务、锁定、溢出重试、模型切换检查、保留策略与配置键。
2. 唯一扩展点是 `summarize()`：成功生成摘要后，插件取出本次被替换的表面区间，为其中每个原始事件建立记忆页（稳定 ID、序号、类型、SHA-256、标签），并把可读目录与机器可读清单嵌入检查点。
3. 检查点仍是标准的替换 `user/message`，继续携带压缩来源标记，并保留内置摘要作为方向性叙述。
4. 再次压缩时旧检查点里的清单会被并入新清单，旧页 ID 与原始事件指针保持不变；所有折叠最终仍指向最初事件。
5. 模型通过 `memfold_recall` 逐字取回原文（分页、哈希校验），通过 `memfold_search` 做精确子串/正则检索；用户可用 `/memfold verify|stats|history` 查看与校验。

## 测试

```
node scripts/setup.mjs   # 首次运行：创建工作区测试链接
npm test
```

20 个测试（15 个核心 + 4 个命令/配置 + 1 个引擎冒烟），覆盖清单/目录、哈希校验、码点分页、覆盖率对账、篡改检测、精确检索、配置校验、命令处理与嵌套折叠的 ID 稳定性；`node_modules/@deepseek-ai/*` 下是测试用的最小 DSH 桩，不属于发布包。

## 已知限制

- 宿主引擎类真正挂载到 DSH 进程需要安装 bundle 后验证；工作区测试只验证纯逻辑与命令层，未改动当前 profile。
- 叙述性摘要仍来自内置摘要调用，非权威；权威内容以目录页对应的原始事件为准。
- 目录与清单会额外占用检查点 token，极端情况下可能触发内置 shrink 校验。
- 目前只替换五个 Web 预设（standard / chat / ptc / minimal / cordis）内的压缩后端；非预设组合需手动把宿主级 `compaction-basic` 行换成 `dsh-plugin-memfold`。
- `@memfold/core` 在仓库中是薄门面，发布独立的 `@memfold/core` 包需要把实现拆出或打包。
