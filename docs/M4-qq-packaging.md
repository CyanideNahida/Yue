# M4 · 个人 QQ 渠道与 Windows 分发

## M1–M4 架构

| 层 | 代码 | 责任 |
| --- | --- | --- |
| M1 记忆 | src/db、domain、import、memory、persona、eval | 内置 SQLite Schema v1。scope 和 thread 限制召回。支持旧桥导入、FTS5 和回退检索、备份及合成评估。 |
| M2 回合 | src/core、context、gateway、compression、reflection | runChatTurn 取得线程写锁，拼接角色、快照、交接、最近对话和授权召回，记录工具结果与模型用量。压缩按版本保留最近完整轮次。 |
| M3 桌面 | src/desktop | Electron 主进程持有数据库、模型和配置，隔离的 preload 仅开放白名单 IPC。五个视图共用桌面服务。 |
| M4 渠道 | src/adapters/snowluma、src/delivery | OneBot v11 事件进入 reserved2。获准唤醒后执行 M2 回合，出站先检查策略并写入 SQLite，再执行 HTTP 动作。 |

桌面和主人私聊分别使用 `desktop` 和 `qq:private:<ownerQQ>`，共享 owner 长期卡片和授权召回，最近原文各自隔离。只有主人私聊使用 qq-reserved2。其他获准私聊使用独立 public scope，群聊使用 `qq:group:<id>` 和独立 group scope。二者使用 qq-group 角色，最终文本经同一闸门投递，不能读主人记忆或私人日记。

## 从 Shadow 到 Active

1. 打开「QQ 渠道」。默认禁用，每次启动均为 Shadow。HTTP 默认 `http://127.0.0.1:3000`，WS 默认 `ws://127.0.0.1:3001`，只允许回环地址。HTTP 用 Bearer 鉴权，15 秒超时。426 时检查是否误填 WS 端口。WS 使用编码后的 access_token 查询参数，静默 90 秒重连，退避从 0.5 秒增加至 30 秒。每 60 秒复查 HTTP 登录与状态。
2. 分别填写 HTTP 和 WS Token，或主动指定 SnowLuma 根目录，点击「发现并保存」。只扫描 config 下的 onebot_数字.json，读取独立端口和凭据。多个账号时先保存机器人 QQ 号。发现会关闭连接并清除旧桥停止确认。界面只显示凭据是否保存。更换地址需重新输入对应 Token。
3. 核对主人 QQ 和机器人 QQ。默认主人号 100000001 仅为占位符，私聊和群白名单均为空。首次使用前请填写自己的主人号，并将其加入私聊白名单。主人号决定 owner 记忆访问权。勾选「启用连接」，保存后测试已保存连接。Shadow 只接收并在本机记录去重键，不触发模型或 QQ 写操作。
4. 停止旧桥及其控制台，再勾选「我已停止旧桥」并保存。核对登录号和 WS 状态，点击「启用 Active」。部分检查只有点击后才变绿。旧端口空闲不会自动升为 Active。
5. 点击「切回 Shadow」暂停，等待中的分条发送会被取消，已提交给 OneBot 的请求无法撤回。重新启用时不补发 Shadow 消息。

| 互锁 | 必须满足 |
| --- | --- |
| 1 模式 | 当前请求进入 Active |
| 2 主人授权 | 已启用连接且本次明确点击启用 Active |
| 3 独占 | 成功独占本机 127.0.0.1 的 TCP 43192 租约，端口占用时拒发 |
| 4 旧桥确认 | 已保存 legacyBridgeConfirmedStopped |
| 5 旧桥探测 | 旧控制台端口默认 3100，短连接明确被拒绝才放行，超时拒发 |
| 6 账号 | WS 连接正常、HTTP 在线且健康，配置 botUin 时登录号必须一致 |
| 7 目标 | 实际私聊或群号在对应白名单内 |

监控台用白名单首个目标展示检查结果。发送和重试均复查实际目标。未授权事件被忽略。WS 断线会释放租约并退回 Shadow。敏感信息过滤只是补充防线，群聊隔离依赖独立作用域。

## reserved2 与回执

- owner 的 kv 键 `qq.social_v2` 存放队列、去重键与唤醒配置。msgId 或 sourceKey 命中即去重。每会话保留最近 2048 个去重键、最多 100 条未读。启动和退出 Active 时清空待处理队列。
- 默认合并窗口 20 秒。diving 潜水时可由私聊、@、名字、关键词、问句、戳一戳、指定发言者、任意消息或概率唤醒。默认开启私聊、@、名字和戳一戳。active 持续 120 秒，infinite 持续监听，sleepUntil 使用毫秒时间戳。每分钟最多唤醒 4 次，每小时 50 次，连续 3 次无动作重置配置。
- 主人私聊工具包括 qq_get_unread_messages、qq_mark_read、qq_set_wake_config、qq_list_stickers、qq_send_message、qq_send_burst、qq_reply、qq_send_poke、qq_send_sticker。只操作当前会话，表情从允许的 HTTPS 资源中选取。最终模型文本不会额外再发一次。
- 每条最多 500 字，每批最多 8 条，滑动窗口每分钟 8 条、每小时 60 条。释放未使用的预占配额。打字间隔以 1–3 秒为基础随字数增长，20% 概率长停顿 5–10 秒，最多 10 秒。
- deliveries 按 channel、thread_id、turn_id、part_no 唯一。稳定 ID 关联 payload_json、哈希和尝试次数。网络调用前先提交 sending。重试只重新投递已存载荷，校验摘要和账号，不执行模型或工具。

| 状态 | 操作 |
| --- | --- |
| pending | 已记录，尚未认领 |
| sending | 已认领，等待回执 |
| confirmed | 已确认，禁止重复发送 |
| failed | 明确失败，排查后在 Active 下手动重试原载荷 |
| unknown | 超时、断线或启动时发现遗留 sending。可能已送达，请人工核对 QQ，界面不允许重试 |

配置文件、回执载荷、历史与备份含隐私且未加密。不要分享 config.json、带 Token 的 WS URL、数据库或备份。数据目录与托盘参数见 [桌面指南](M3-desktop.md)。

## Windows 打包

使用 Windows、Node.js 24 和项目锁定的开发工具。应用 ID 为 com.yue.desktop，产品名 Yue。在仓库根目录按需执行。

```powershell
npm run check
npm run desktop:smoke
npm run dist:dir
npm run dist:win
```

- check 先执行类型检查与构建，再运行全部测试、合成评估和 fallback 评估。M4 测试用 node:http 随机本地端口提供 OneBot HTTP 与 RFC 6455 升级响应，客户端使用原生 fetch 和 WebSocket。无需真实 QQ。
- desktop:smoke 使用独立 var 子目录和 Mock 模型，验证迁移、对话、压缩、账本、备份、Shadow、Token 掩码、7 条互锁和 8 张 KPI。输出 smoke.json 与五页截图。本次验收截图为 `var/M4/qq.png` 和 `var/M4/usage.png`。
- build 调用 `node scripts/make-icon.mjs` 生成 256×256 PNG 和 16、24、32、48、64、128、256 多尺寸 ICO，编译 TypeScript 并复制 SQL、HTML 和 CSS。窗口和托盘使用 assets/icon.png，Windows 使用 assets/icon.ico。
- dist:dir 生成 `release/win-unpacked/Yue.exe`，分发时保留整个目录。dist:win 生成 NSIS 安装程序和 `Yue-Portable-<版本>.exe`。安装程序允许选择安装目录并创建桌面快捷方式。便携版仍按桌面配置选择数据目录。
- app.asar 包含 dist、assets/icon.* 和 package.json。SQL 通过 import.meta.url 定位 dist/src/db/migrations，页面和 preload.cjs 以主模块目录定位，图标以 app.getAppPath() 定位。无需解包 SQL 或修改中文路径。可执行 `node scripts/smoke.mjs .\release\win-unpacked\resources\app.asar` 用开发版 Electron 复核归档资源。

首次打包可能下载 Electron、winCodeSign 和 NSIS。国内网络可在当前 PowerShell 会话设置可信镜像，保留末尾斜杠。

```powershell
$env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
```

前者用于构建工具，后者用于 Electron 运行时。镜像未同步目标版本时可清除相应变量后使用上游源。离线且缺少缓存时先完成 check 和桌面烟测，在具备下载条件的宿主机打包。生成安装包不代表已签名。
