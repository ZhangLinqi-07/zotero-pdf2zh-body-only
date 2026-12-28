# Kinbo 0.4.7 · 工作台与 API 用量确认

配套 Zotero 插件 **4.1.7.19**。更新后打开「工具 → Kinbo 工作台」，就能看见 PDF 翻译、深度阅读和论文对话各自选用的服务与模型。

**已有用户**在 Zotero「工具 → 插件 → 齿轮 → 检查更新」安装新版即可。若未检测到更新，可[下载 XPI 覆盖安装](https://github.com/ZhangLinqi-07/zotero-pdf2zh-body-only/releases/download/v0.4.7/zotero-pdf2zh-body-only-v0.4.7.xpi)，无需卸载原插件。

**首次安装**请下载[完整安装包 ZIP](https://github.com/ZhangLinqi-07/zotero-pdf2zh-body-only/releases/download/v0.4.7/zotero-pdf2zh-body-only-v0.4.7.zip)，按[安装说明](https://github.com/ZhangLinqi-07/zotero-pdf2zh-body-only#安装与更新)运行对应系统的安装器。

![Kinbo 工作台，示例任务均为模拟数据](https://raw.githubusercontent.com/ZhangLinqi-07/zotero-pdf2zh-body-only/v0.4.7/docs/ui/workbench.png)

## 看清每次使用的模型

- 登录 Codex 会保留各入口原来的选择。选用 Codex 的任务遇到登录失效会停止提交，翻译与术语提取都使用选定的 Codex 连接。
- 可能计费的 API 会在调用前列出模型和服务。翻译与阅读每篇确认一次，对话每条消息确认一次。单独配置的联网检索和术语提取也会列出。同一任务的续写包含在该次确认中。
- 从「任务记录」按 API、Codex 或任务状态筛选，查看处理进度、失败环节、笔记状态和输出文件。「模型与用量」只合计完整返回的阅读、检索与对话 token，余额及实际扣费以服务商账单为准。

## 阅读与翻译

- 工作台支持拖入 PDF、预览文件、搜索任务、导出笔记和切换深浅色。网页阅读可以单独指定本篇的检索服务。
- 修复新版 Codex 命令行启动失败、已选用 Codex 但附件仍标记为原 API、Windows 静默运行时翻译进度停在 0% 等问题。

## 后台同步

请保持原本机后台在线。受管理的 **0.4.1 及更新版本**会等待现有任务结束，再备份并同步到 **0.4.7**。原端口、API 配置和阅读数据保留。打开工作台的「服务与帮助」可核对版本，也可在 Zotero 的「工具 → Kinbo 后台更新状态与重试」检查同步。已打开的旧工作台页面请刷新一次。

0.3.x、0.4.0pre1 等早期后台需要按[迁移说明](https://github.com/ZhangLinqi-07/zotero-pdf2zh-body-only#已有用户更新)先升级一次。远程后台由服务器管理员更新。

[下载文件校验值](https://github.com/ZhangLinqi-07/zotero-pdf2zh-body-only/releases/download/v0.4.7/SHA256SUMS.txt)
