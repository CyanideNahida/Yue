# 玥 · 独立桌面鱼缸

在仓库根目录运行 `npm run desktop`。离线试用时进入「设置」，选择「Mock 离线」并保存。真实模型需要填入对应服务的密钥。「保存并测试连接」会发送一个独立的验证请求，计入账本。

## 启动与退出

- `npm run desktop -- --hidden` 隐藏启动。单击托盘图标恢复窗口。
- `npm run desktop -- --quit` 请求同一配置目录下的实例退出。使用自定义目录时，退出命令也需传入相同目录。
- `npm run desktop -- --data-dir "./var/desktop-test"` 使用独立目录。可追加 `--db` 和数据库路径。
- 已构建后也可直接运行 `.\node_modules\.bin\electron.cmd .` 并追加上述参数。

数据目录依次取启动参数、环境变量 `YUE_HOME`、`%LOCALAPPDATA%\Yue\profiles\default`。库路径依次取 `--db`、`YUE_DB`、本机配置中的 `dbPath`、数据目录下的 `yue.db`。在启动时选定数据库。请避免从其他进程同时写入同一个库。

## 数据与隐私

- 本机 `config.json` 是 UTF-8 明文文件。不要分享配置文件。界面只回显密钥尾号。切换服务来源后须输入该服务的密钥或清除旧密钥，避免误发。远程服务建议使用 HTTPS。
- 私人日记默认锁定，点「私人日记」再点「解锁查看」。离开鱼缸页即重新锁定。解锁控制界面可见性，数据库与备份本身未加密。
- 对话停止或失败后用户消息可能保留为未完成记录，不计为完整轮次。思考增量仅在当前页面展示。上下文进度为本地估算值，账本采用服务端返回用量。
- 压缩保留最近完整轮次，未超过保留数量时跳过。自动压缩还要求达到软阈值。手动轻反思沿用 M2 每日去重规则。
- 备份位于 `backups`，每次生成后校验完整性、外键与逻辑摘要。备份含私人数据，请妥善保管。
- 旧 qq-bridge 导入先在内存中预检，通过后在 `staging` 生成独立数据库。保留原目录和当前聊天库。退出后可用 `--db` 指向报告中的 stagingPath 打开该库。

## 验收

`npm run check` 包含类型检查、构建、全量单测、FTS5 与降级检索两套评估。`npm run desktop:smoke` 独立启动真实 Electron，使用 `var` 下全新 Mock 目录，保留 JSON、截图和校验过的备份。也可在构建后指定报告路径。

```powershell
.\node_modules\.bin\electron.cmd . --smoke-test --smoke-out ".\var\烟测\result.json" --data-dir ".\var\烟测\profile"
```

烟测执行六轮直接 IPC 对话和一轮界面发送，检查回执、流式回调、隔离设置、压缩前后 revision 和 prefixHash、账本和备份。退出码 0 表示通过，1 表示失败。加 `--screenshots` 会在报告旁保存四个视图的截图。
