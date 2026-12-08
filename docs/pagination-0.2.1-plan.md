# Quiet Notes 0.2.1 Implementation Plan

> For agentic workers: use superpowers:subagent-driven-development; implement test-first and review the final integration.

**Goal:** 修复纯空白翻页，显示当前章节准确页码及全书估算进度，可靠回到上次正文位置。

**Approved design:** 用户于 2026-12-08 确认 `12 / 86 · ~34%`：章节准确页码＋按目录字数估算的全书进度；本地整文件只显示页码。隐藏正文后保留低调数字。长文件未完成分页时显示 `12 / …` 或 `… / …`。续读保存正文位置，调整布局后页号重算。无需整本正文下载或云端写回。

**Architecture:** 从文首建立当前实际布局的一套页边界，前后导航均使用该表；跳过页首纯空白分隔，不修改原文和旧字素偏移。独立的分页测量通道分批请求最多 4096 字素，在正文主动显示期间测量；测量只更新页边界元数据，不能提交阅读位置。隐藏立即取消并清空正文/测量节点，已验证的数字边界留在会话内存。只有实际页显示确认才保存页首位置。

**Tech stack:** Existing TypeScript, VS Code webview, DOM measurement, Intl.Segmenter, node:test and Playwright. No new dependencies. The preserved 0.2.0 delivery is the rollback baseline; this directory remains the isolated non-Git development source.

## Global constraints

- 保留显示模式、字号/行数/时间范围、默认值和翻段不重新计时；保留空格、焦点交接和隐藏安全约束。
- 页码为本地章节/文件重排结果；全书百分比由完整可靠的章节字数字段加权并带 `~`。元数据不足不编造百分比。
- 不存正文，不扫描项目，不上传代码，不做整本下载、云端进度写回或时长上报。
- 文档、视图、布局或测量任务代次改变，旧分页响应和显示确认均无效。隐藏期间导航不改变位置。
- 0.1.0 和 0.2.0 原交付物保留。本次交付版本 0.2.1。

## Review focus

- 连续换行、普通/全角空格和恢复落在旧空白页位置：没有空白页，不漏可见字符。
- 同一布局前翻再后翻：页内容和数字完全对应，跨章失败仍保留原内容和位置。
- 修改宽度、字号、注释样式后：重新分版，选择包含已存位置的页，允许少量重读，不跳字。
- 长文件分批分页中隐藏/换源/关闭：即时清空，迟到结果不能提交位置或重新露出正文。
- 真实续读与示例仍分开；页数测量不会覆盖最后实际阅读位置。

## Task 1: Canonical index and host integration

- [x] 先写纯页索引和窗口确认失败测试，覆盖纯空白间隔、canonical 前后翻、恢复、过期 job 和无位置提交。
- [x] 在 core/独立 pagination 模块建立数字页表和有界文本分块；阅读确认继续绑定视图、文档、请求及窗口。
- [x] host 独立处理 pagination chunk/result 与导航等待。只收到合法实际显示确认时保存位置；缓存布局页表不写正文。
- [x] 执行 core/host 回归；保持既有焦点、账号代次、选源竞态和跨章失败保护。

## Task 2: Shared renderer

- [x] 用真实预览、文件选择和设置复现 8 条空白页失败回归。
- [x] 同一实测 fit 函数生成 canonical 页界；按帧分批，取消时同步清空 measure。
- [x] 阅读区域只显示完整已确认页。加入独立低对比数字区域，隐藏时仅保留数字。
- [x] 执行三种入口、两种样式/显示模式、空白页、前后页一致、尺寸变化和迟到任务回归。

## Task 3: Book percentage and preview

- [x] 保留已有目录响应的可选有效 wordCount；纯函数按章节字数加权计算估算比例。异常/缺失数据不显示虚假数值。
- [x] 普通页面只显示数字，不含来源、书名或章名；帮助解释页码范围及 `~` 含义。
- [x] 预览复用完整分页消息桥；不连接微信读书。

## Task 4: Verify and deliver

- [x] 类型检查、完整核心测试、完整浏览器测试、独立代码审查。
- [ ] Windows 隔离配置实际安装、翻页、页数、隐藏和续读检查；不修改现用账号/设置。
- [x] 打包 0.2.1 VSIX、源码、离线预览、截图、使用说明与验证记录；检查运行资源和 SHA-256，保留旧版本。

## Reference evidence

- Root cause: actual DOM accepted `A\n\nB` as `A\n`, then `\n`, then `B` with one visible line; repeated blank lines/fullwidth spaces also reproduce in two lines and comment style.
- Kindle local page source: https://github.com/dororo42/weread_K4.koplugin/blob/bfab5643c827981b59780c703d87ba9d6e45f2ec/weread/lib/progress_sync.lua#L159-L193
- Weighted book progress concept: https://github.com/dororo42/weread_K4.koplugin/blob/bfab5643c827981b59780c703d87ba9d6e45f2ec/weread/lib/position_mapper.lua#L195-L216
- Existing official catalog wordCount contract: https://github.com/Tencent/WeChatReading/blob/61c337269bdaf078615bdd8919ed2592043c142e/skills/book.md#L36-L83
