<div align="center">
  <img src="assets/icon.png" alt="Yue Logo" width="96" height="96" />
  <h1>Yue · 玥</h1>
  <p><strong>只用一个 SQLite，撑起 AI Agent 的长期记忆与透明观测台</strong></p>
  <p>A local-first, zero-runtime-dependency three-tier SQLite memory engine and desktop observatory for long-horizon AI companions.</p>

  <p>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D24-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 24" />
    <img src="https://img.shields.io/badge/Storage-node%3Asqlite%20(FTS5%20%2B%20Fallback)-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite" />
    <img src="https://img.shields.io/badge/Runtime%20Deps-0-brightgreen?style=flat-square" alt="Zero Runtime Dependencies" />
    <img src="https://img.shields.io/badge/Hard%20Eval-140%2F140%20(0%25%20FPR)-0ea5e9?style=flat-square" alt="Hard Eval 140/140" />
    <img src="https://img.shields.io/badge/Tests-454%2F454-10b981?style=flat-square" alt="Tests 454/454" />
    <img src="https://img.shields.io/badge/License-MITNC--1.0-f59e0b?style=flat-square" alt="MITNC-1.0 License" />
    <img src="https://img.shields.io/badge/AI%20Policy-NO%20CLAUDE-e11d48?style=flat-square" alt="No Claude" />
  </p>
</div>

---

## 为什么做 Yue 的记忆系统？

很多 Agent 长期记忆方案一上来就堆砌 **向量数据库 + 知识图谱 + 后台 Embedding 管线**，既重又贵，而且一旦提前把历史对话压成几行摘要，具体细节（某句原话、某条约定、某个时间点）就会永久丢失。

受 *The Bitter Lesson for Agent Memory* 启发，**Yue** 走了一条更克制、更可控的路线：

> **记忆摘要的本质是「目录」，而不是「原文的替代品」。**

Yue 完全基于 **Node.js 24 内置 `node:sqlite`**（零第三方运行时依赖）实现了一套可离线评测、可审计、可回滚的 **L0 / L1 / L2 三层记忆内核**：

- **零外部基础设施**：无向量库、无图数据库、无 Python 边车，单文件 SQLite + WAL 跑完全部检索、联想、遗忘、前瞻日程与事务压缩。
- **100% 冻结前缀缓存**：动态召回、临近安排与状态全部放在尾部，保证 100 轮连续对话前缀漂移 **0 次**，生产实测 Prompt Cache 命中率达 **92%–99.8%**。
- **原话永不丢弃、按需下钻**：旧对话压缩后依然完整保留在 L2 档案库，模型可以通过目录搜索、时间线浏览与证据展开随时翻出原话。
- **强隐私物理隔离**：私人日记（`private_diary`）拥有独立作用域与物理边界，严禁进入 FTS 索引、常规召回、执行日志与常规导出。

---

## 核心架构：L0 / L1 / L2 三层 SQLite 记忆引擎

```mermaid
flowchart TB
    subgraph L0["L0 · 冻结底座（100% 稳定前缀 · Prompt Cache 友好）"]
        P["人设与核心规则"] --> S["活跃核心记忆快照"] --> H["阶段摘要 & 近况交接"]
    end

    subgraph L1["L1 · 目录索引与认知层（SQLite FTS5 + 倒排降级）"]
        T["隐含语义触发器<br/>(否定句意图过滤 · 0% 误报)"]
        R["艾宾浩斯分级遗忘<br/>(core / normal / ephemeral · 冷柜降权不删库)"]
        PR["前瞻性日程与约定<br/>(北京时间相对时间窗 · 动态尾部提醒)"]
        E["轻量级 1-Hop 实体图<br/>(人物 / 地点 / 主题跨卡联想 · 0.5ms)"]
    end

    subgraph L2["L2 · 不可变原始档案库（Ground Truth · 永不删除）"]
        M["原始对话消息表 & 证据绑定表"]
        D1["catalog_search<br/>按目录快速定位"]
        D2["expand_memory<br/>展开原文与上下文"]
        D3["browse_timeline<br/>按北京时间逐日浏览"]
        M --> D1 & D2 & D3
    end

    subgraph VAULT["物理隔离保险柜"]
        V["private_diary 独立作用域<br/>不入 FTS · 不入召回 · 不进日志"]
    end

    L0 --> CTX["单轮上下文装配<br/>(冻结前缀 + 最近 16 轮原文 + 动态尾注)"]
    L1 -->|"低噪音 Top-K 召回 + 临近安排"| CTX
    CTX <-->|"按需只读钻取"| L2
```

### 七大记忆机制拆解

1. **L2 原始档案与三件套只读钻取（`src/memory/drilldown.ts`）**
   - `catalog_search`：在记忆卡、阶段摘要和对话目录中快速定位线索。
   - `expand_memory`：通过卡片或摘要上的 `card_evidence` 指针，精确跳回当年那段原始对话，长对话支持分段展开。
   - `browse_timeline`：按北京时间日期范围浏览历史记录，基于范围索引在 10,000 条记录下 P95 仅 **~6.2 ms**。

2. **隐含语义触发器与否定句防误报（`src/memory/triggers.ts`, `src/memory/query-intent.ts`）**
   - 当用户换一种说法提起旧事（例如“周末去爬山”关联到“恐高”），无需外接 Embedding 服务即可通过局部触发词召回；同时内置可选的 RRF 混合融合接口。
   - 专门解析中文否定子句，避免“我不吃香菜”与“推荐带香菜的菜”产生误报，在 20 道困难负例上实现 **0% 误报率**。

3. **艾宾浩斯分级遗忘与抗回音室强化（`src/memory/retention.ts`）**
   - 记忆卡按 `core`（长期偏好/身份/核心关系）、`normal`、`ephemeral`（日常琐事）分级衰减。
   - 过时的琐事会被自然降权移入「冷柜」而非删除：日常对话不被噪音淹没，用户主动追问或翻目录时仍能完整找回。
   - 间隔强化机制防止同一张卡在短时间内被反复自强化造成「回音室」失真。

4. **前瞻性记忆与北京时间日程窗（`src/memory/prospective.ts`）**
   - 自动解析中文相对时间与日常时段（如“明天早上”“周五下班后”“下周三”），换算为精确的北京时间提醒窗口。
   - 临近约定注入动态尾部（不破坏冻结前缀），确认提及或用户标记完成后自动消重，过期安排自动收口。

5. **轻量级 1-Hop 实体联想图（`src/memory/entities.ts`）**
   - 仅用两张 SQLite 表（`memory_entities` / `memory_entity_links`）维护人物、地点、主题与卡片的关联，并在卡片失效/合并时自动失活。
   - 查询时最多向外跳 **1 步**、最多补充 **2 张** 关联卡，且超过 25 张卡共享的高频泛词自动熔断，实测万级规模下附加耗时 P95 仅 **0.51 ms**。

6. **可中断恢复的长上下文无痛压缩（`src/compression/compact.ts`）**
   - 达到软上限（默认 120k Token）后自动在后台把较早对话打包成阶段摘要、更新近况交接并抽取带原文证据的新卡片，同时**原样保留最近 16 轮热对话**防止聊到一半断片。
   - **防断电死锁**：先执行 `VACUUM INTO` + 整库哈希校验备份，再插入压缩任务；异常断电后重启自动回收孤儿任务（`INTERRUPTED_RECOVERY`）。
   - **快而省**：三步流水线（提取事实 → 撰写摘要与交接 → 复核补漏）共用前段原文缓存会话与非深度思考模式，配合 SSE 流式防断连、180s 单步超时、15 分钟失败冷却和自动备份留存（最多保留最新 5 份，不动手动备份）。
   - 真实长对话实测（113 轮 / 113k Token）：**36 秒完成全部三步**（第 2/3 步前缀缓存命中 **87% / 95%**），上下文直接从 `113.5k` 瘦身至 `40.4k`（-64.4%）。

7. **Phase II 二代体温与代谢引擎（`v0.6.0` 新增）**
   - **三栏双时态交接（`src/memory/handoff.ts`）**：将 L0 近况交接拆为 `【长期默契】`、`【共同余温】`、`【待续约定】` 三栏，约定强制锚定 `YYYY-MM-DD` 北京日期，每晚 `23:20` 自动结转过期约定至共同余温（白天聊天 0 前缀变动）。
   - **情感显著性与 72h 共同余温（`src/memory/salience.ts`）**：区分 `milestone / high_warmth / care / routine` 四档情感权重与三档 TTL，72 小时内的高情感共同经历自动获得余温排序增益与回味召回。
   - **睡眠期记忆巩固与直通指令（`src/reflection/dream.ts`, `src/memory/direct-command.ts`）**：夜间零 LLM 开销自动完成临时状态 TTL 降级、强化续期与同键碎片合并（100% 保留原始 `card_evidence` 指针链）；对话中说「记住…」或「把…忘掉」即时生效且保留 L2 原始记录。
   - **确定性去工具壳投影 & 本地 Int8 向量缓存 & 跨端同脑（`src/context/history-projection.ts`, `src/memory/embedder.ts`, `src/context/cross-thread.ts`）**：已完成历史轮次在重放时自动精简工具冗余状态（实测节省 **~83.6%** 历史 Token 且前缀逐字节 0 漂移）；内置可选的 SQLite `Int8` 量化向量缓存表（热查询仅需嵌入 1 条 query）；桌面端与 QQ 私聊切换时通过动态尾部无缝同步另一端最新近况。

---

## 离线评测与基准数据（全部可一键复现）

Yue 内置了 140 题对抗评测集（`eval:hard`）、强制无 FTS5 降级评测（`eval:hard:fallback`）以及万级规模 / 365 天抗噪 / 100 轮前缀稳定性压测（`eval:scale`）。

### 1. 140 题对抗记忆评测（FTS5 & 倒排降级双模式）

| 评测维度 | 题数 | FTS5 模式 | Fallback 模式 | 说明 |
|---|---:|---:|---:|---|
| L2 细节钻取（`l2_detail_drilldown`） | 25 | **25 / 25** | **25 / 25** | 仅靠摘要答不出，必须下钻原文 |
| 事实修正链（`revision_chain`） | 20 | **20 / 20** | **20 / 20** | 新事实覆盖旧结论，不回潮 |
| 时间线推理（`temporal_timeline`） | 20 | **20 / 20** | **20 / 20** | 区间与先后顺序准确命中 |
| 隐私与作用域隔离（`privacy_isolation`） | 15 | **15 / 15** | **15 / 15** | 私人日记与跨作用域 0 泄漏 |
| 困难负例（`hard_negatives`） | 20 | **20 / 20** | **20 / 20** | **误报率 0.0%** |
| 隐含语义换说法（`implicit_semantic`） | 20 | **20 / 20** | **20 / 20** | 无字面重合也能精准召回 |
| 跨卡 1-Hop 联想（`association`） | 10 | **10 / 10** | **10 / 10** | 共享人物/地点/主题自动联想 |
| 前瞻性未来安排（`prospective`） | 10 | **10 / 10** | **10 / 10** | 北京时间相对日期窗口命中 |
| **合计** | **140** | **140 / 140** | **140 / 140** | 隐私/跨作用域/过期/未来/漂移全为 **0** |

### 2. 规模、延迟与长期抗噪实测

| 指标 | 实测结果 |
|---|---|
| 10,000 消息 + 10,000 卡片 · 自动召回 P95 | **~27–32 ms** |
| 10,000 规模 · 目录搜索 P95 | **~26–29 ms** |
| 10,000 规模 · 展开原文 P95 | **~0.8–1.9 ms** |
| 10,000 规模 · 浏览时间线 P95 | **6.19 ms** |
| 10,000 规模 · 1-Hop 实体联想附加 P95 | **0.51 ms** |
| 365 天混入 3,000 / 5,000 条闲聊 · 核心记忆 Top-3 命中 | **20 / 20 (100%)** |
| 100 轮连续对话 · 冻结前缀稳定率 / 漂移次数 | **100% / 0 次** |
| 单元测试 & 集成回归 | **454 / 454 PASS** |

完整分阶段演进数据见 [记忆基准记录](docs/MEMORY-BENCHMARK-BASELINE.md) 与 [YueMemoryProgram 设计文档](docs/YueMemoryProgram.md)。

---

## 透明鱼缸观测台与桌面宿主

除了底层记忆引擎，Yue 还自带一个轻量级 Electron 桌面壳（「深海玻璃天文台」，支持深海夜月 / 深夜石墨 / 晨光海盐三套主题），用来把 AI 的内部运行完全透明化：

- **星轨观测舱**：实时展示每轮的记忆召回卡片与命中原因、工具调用链路、思考耗时与等待耗时分离统计、以及压缩记忆的实时阶段进度（`备份中 → 1/3 提取事实 → 2/3 撰写摘要 → 3/3 复核补漏 → 写入档案`）。
- **记忆管理面板**：查看活跃/冷柜/待核对/历史卡片、一键置顶或撤销覆盖、管理近期日程安排与手动触发整理/复盘。
- **花费与缓存账本**：按用途（对话 / 整理记忆 / 今日小结）分别追踪缓存命中率、思考 Token 与本地成本估算。
- **可选 QQ 渠道（OneBot v11）**：内置 7 重防双回复互锁、5 态出站投递回执、断线自动重连恢复、跨午夜与休眠唤醒补记，默认关闭，完全可选。

---

## 快速开始

### 环境要求

- **Node.js >= 24**（使用内置 `node:sqlite`，无需编译任何原生 C++ 插件）
- Windows / macOS / Linux 均可运行核心记忆引擎、CLI 与全部评测；Electron 桌面打包脚本默认面向 Windows。

### 1. 安装依赖并运行完整验证

```bash
git clone https://github.com/CyanideNahida/Yue.git
cd Yue
npm install
npm run check
```

`npm run check` 会依次执行 TypeScript 类型检查、构建、454 项单测与集成测试、合成记忆评测以及无 FTS5 降级评测。

### 2. 单独跑记忆基准测试

```bash
# 140 题对抗记忆评测（FTS5 模式）
npm run eval:hard

# 140 题对抗记忆评测（纯倒排降级模式）
npm run eval:hard:fallback

# 万级规模 + 365 天闲聊抗噪 + 100 轮冻结前缀压测
npm run eval:scale
```

### 3. CLI 离线体验三层记忆与压缩

无需任何 API Key，使用 `--mock` 即可在临时数据库上体验完整对话、上下文检视、自动压缩与反思：

```bash
node dist/src/cli/main.js chat --db var/demo.db --mock --message "周五下班后一起去私人影院看电影"
node dist/src/cli/main.js chat --db var/demo.db --mock --message "好，别忘了提前订票"
node dist/src/cli/main.js inspect-context --db var/demo.db
node dist/src/cli/main.js compact --db var/demo.db --mock --keep 1
node dist/src/cli/main.js reflect --db var/demo.db --mock --force
node dist/src/cli/main.js usage --db var/demo.db
```

若要接入真实 OpenAI 兼容模型，设置 `YUE_API_KEY` 环境变量并去掉 `--mock`，通过 `--provider openai-compatible --base-url <URL> --model <MODEL>` 指定服务即可。

### 4. 启动桌面观测台

```bash
npm run desktop
```

首次打开可在「设置」中选择「Mock 离线」体验界面，或填入你自己的 OpenAI 兼容接口地址与密钥（密钥通过系统 `safeStorage` 本地加密保存）。

---

## 目录结构

```text
src/
├── memory/         # 核心记忆引擎：FTS5/降级检索、L2 钻取、触发器、遗忘衰减、前瞻日程、1-Hop 实体图
├── context/        # 冻结前缀上下文装配、Token 预算与实测校准、可见性过滤
├── compression/    # 3 步无痛自动压缩、原文证据校验、断电孤儿任务回收与备份留存
├── reflection/     # 每日复盘、跨日/断网补记、周主题精炼
├── db/             # node:sqlite Schema 迁移（001–013）、WAL 事务、VACUUM INTO 哈希校验备份
├── domain/         # 作用域权限与隐私边界（含 private_diary 物理隔离）
├── gateway/        # OpenAI 兼容流式网关、SSE 解析、用量与缓存账本
├── core/           # 对话回合引擎、只读工具调度、自动压缩冷却
├── desktop/        # Electron 桌面宿主、IPC 服务与「深海玻璃天文台」前端
├── adapters/       # 可选 OneBot v11 (SnowLuma) 渠道适配与 7 重防双发互锁
└── eval/           # 140 题对抗基准、规模/抗噪/冻结前缀离线评测框架
docs/               # 记忆架构演进计划、基准数据与桌面/渠道文档
tests/              # 454 项单元测试与端到端回归测试
```

---

## 延伸阅读

- [YueMemoryProgram：三层 SQLite 记忆系统演进方案](docs/YueMemoryProgram.md)
- [记忆评测基准全记录（Stage 0 → Stage 6）](docs/MEMORY-BENCHMARK-BASELINE.md)
- [记忆模式评估与优化分析](docs/MEMORY-EVOLUTION-REPORT-2026-12-21.md)
- [桌面端使用与开发指南](docs/M3-desktop.md)
- [可选 QQ 渠道与 Windows 打包说明](docs/M4-qq-packaging.md)

---

## License

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) © CyanideNahida
