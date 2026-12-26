# Yue 记忆架构与评测

Yue 在本地 SQLite 中保存原始事件、记忆卡片和索引。摘要用于定位证据。细节缺失时，模型可按当前会话权限展开原文，避免把全部历史塞入每一轮上下文。

## 三层检索

```mermaid
flowchart TB
    subgraph L0["L0 冻结高频层 (稳定上下文)"]
        L0A["核心工作记忆快照 / 高频画像 / 近况交接"]
    end

    subgraph L1["L1 目录与治理层 (索引 · 证据 · 冲突 · 代谢)"]
        L1A["memory_cards (证据绑定 + 冲突撤回 + 触发锚点)"]
        L1B["episode_rollups (多层有界摘要目录)"]
        L1C["prospective / entities (未来提醒窗 + 轻实体关系网)"]
        L1D["search_projection (FTS5 / CJK 双轨检索 + 可选混合重排)"]
    end

    subgraph L2["L2 原始记录层"]
        L2A["messages / episodes / qq_incoming (对话与事件)"]
    end

    Q["本轮聊天 / 主动唤醒"] --> G["查询门控 (过滤无效闲聊)"]
    G --> L1D
    L1D -->|"命中目录卡片 + 页码指针"| DRILL["受控翻原话 (memory_expand / memory_timeline)"]
    DRILL -->|"按需展开前后 ±N 句原话"| L2A
    L1D --> TRACE["透明鱼缸溯源 (为什么想起这条)"]
    L0A -->|"冻结前缀"| LLM["玥的本轮思考与回复"]
    L1D -->|"动态贴在末尾"| LLM
    DRILL -->|"按需补上原话细节"| LLM
```

- **L0** 保存可复用的工作记忆快照。每轮检索结果与近期安排只进入动态尾部，避免改写冻结前缀。
- **L1** 用卡片、摘要、时间和实体索引定位候选项。检索支持 SQLite FTS5 和备用模式。
- **L2** 按当前线程、访问范围和查询时间上限读取原始消息。私密日记不进入常规检索、关联扩展或日程提醒。

## 从目录回查证据

在 `src/core/tools.ts` 和 `src/memory/drilldown.ts` 中可以查看工具定义和权限检查。

1. `memory_search` 按文本、日期或类型查找目录项，返回摘要片段和可展开的标识。
2. `memory_timeline` 按北京时间自然日浏览。默认查询最近 7 天，最长 90 天，适合缺少关键词的查询。
3. `memory_expand` 从卡片、片段或消息定位上下文。默认半径为 6，上限为 15。长结果通过 `nextOffset` 分页。单条消息最多返回 500 个字符，工具结果上限为 6000 个字符。

## 记忆更新与排序

| 机制 | 行为 | 实现位置 |
| --- | --- | --- |
| 触发词 | 每张卡片最多 12 个低权重检索词，原文保持不变 | `src/memory/triggers.ts` |
| 保留与衰减 | 按重要性、稳定性和强化记录调整排序，冷却保留原始证据 | `src/memory/retention.ts` |
| 近期安排 | 以查询时刻为基准解析相对时间，跟踪待处理、已提及、已完成和已过期状态 | `src/memory/prospective.ts` |
| 实体关联 | 在同一作用域内执行一跳扩展，最多补充两张降权卡片，并记录关联来源 | `src/memory/entities.ts` |
| 三栏双时态交接 | 拆分长期默契、共同余温与带日期的待续约定，夜间自动结转已到期事项 | `src/memory/handoff.ts` |
| 情感显著性与余温 | 标注四档情感浓度与三档 TTL，72 小时内高情感经历获得余温增益 | `src/memory/salience.ts` |
| 睡眠巩固与直通指令 | 夜间 TTL 降级与同键碎片无损合并；显式「记住 / 忘掉」即时更新卡片 | `src/reflection/dream.ts`, `src/memory/direct-command.ts` |
| 历史投影与跨端同脑 | 已完结轮次确定性精简工具输出（0 前缀漂移）；动态尾部同步另一端近况 | `src/context/history-projection.ts`, `src/context/cross-thread.ts` |
| Int8 向量缓存 | 可选混合检索支持在 SQLite 中持久化对称量化向量，按内容哈希增量更新 | `src/memory/embedder.ts` |

桌面端列出未来 48 小时内尚未提及的有效安排。系统只检查本轮提供给模型的安排，在桌面回复写入或 QQ 文字确认送达后判断是否已提及。日记检查、群聊和未确认投递不会触发该更新。

数据库迁移 008–013 分别引入触发词、保留策略、近期安排、实体关联、情感显著性/TTL 以及本地 Int8 量化向量缓存。升级测试覆盖旧库重建以及两种检索模式。

## 离线验证

在仓库根目录执行 `npm run check`，再运行 `npm run eval:hard` 和 `npm run eval:hard:fallback`。两种模式使用同一组合成数据，分别报告 100 道正式题和 40 道诊断题。用 `npm run eval:scale` 检查检索延迟与 100 轮前缀稳定性。

[历史基准报告](MEMORY-BENCHMARK-BASELINE.md)记录各阶段的命中率、隔离检查和耗时。性能数据受本机负载影响。公开样例位于 `fixtures/synthetic/`。
