# dsh-plugin-memfold

MemFold：DeepSeek Harness 的无损上下文压缩后端。

> v0.2.0 新增 `/memfold export`：把当前会话的全部记忆页导出为 Markdown 备份（带固定标记与 SHA-256 校验状态）。

## 结构

- `index.js`：默认导出 `MemfoldEngine`（继承 `@deepseek-ai/dsh-compaction-basic` 的 `BasicCompactionEngine`）。
- `src/engine.js`：引擎类、配置 schema、压缩区间记忆与 `summarize()` 扩展。
- `src/manifest-builder.js`：从会话表面区间构建记忆页表，合并旧检查点中的清单。
- `src/core/`：纯函数实现（清单、跨度、目录、分页、哈希、校验、检索）。
- `src/tools.js`：`memfold_recall` 与 `memfold_search` 两个 `defineTool` 工具。
- `src/commands.js`：`/memfold verify|stats|history|export`。
- `cordis.patch.yml`：覆盖五个 Web 预设声明，将压缩组里的 `compaction-basic` 换成 `dsh-plugin-memfold`。

## 安装

在 DSH 插件管理器里安装本目录（bundle）：

```
plugin_manager install_bundle <绝对路径>/memfold/packages/dsh-plugin-memfold
```

安装后**新开会话**，预设中的压缩后端即切换为 MemFold。原 `/compact` 命令与工具结果裁剪、图片卸载仍由随附插件处理。

## 配置

见 `docs/DETAIL.md` 与 `src/engine.js` 中的 `Config`。宿主行配置示例：

```yaml
- id: memfold
  name: dsh-plugin-memfold
  config:
    memfold:
      recallPageChars: 6000
      searchTopK: 8
```

## 测试

在仓库根目录：

```
node scripts/setup.mjs   # 首次运行：创建工作区测试链接
npm test
```

单元测试覆盖核心算法与命令逻辑；宿主引擎对 DSH 运行时的真实加载需要在 DSH 内安装后验证（见根 README 的说明）。

## 已知限制

见 `docs/DETAIL.md` 末尾。
