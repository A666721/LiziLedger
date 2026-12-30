# 栗子记账 LiziLedger

本地离线优先的 Android 记账应用。当前源码版本：**v1.12.2 / versionCode 35**。

## 功能

- 手动记账、预算与分类预算提醒、收入目标、银行卡互转、自定义分类与周/月报表
- 可自定义的账本首页：收支总览大图卡（本月/本年切换）、今天/本周/本月/本年汇总、最近流水、每日支出折线图、分类支出、预算进度、月度支出 TOP5、每月收支统计、今日小票，支持拖拽排序与增删模块
- 多账本管理、常用记账模板（记一笔页快捷套用）、预算日历（按天查看支出并叠加日均预算高亮）
- 周期记账、应收应付/借贷、储蓄目标、全局搜索与标签
- **AA 分账与多人结算**：本地虚拟成员管理；记一笔时可标记付款人与参与人（均摊 / 按金额），实时试算每人应付；一键平账给出较优的转账方案（贪心近似，不保证全局最少笔数），并支持登记 / 撤销结算
- **今日小票与连续打卡**：首页「今日小票」模块把当天流水汇成可复制的小票，并展示连续记账天数与本月打卡天数
- **回收站**：删除的账单（最多 50 笔）与删除的账本（最多 10 个）都先进回收站，可恢复或彻底删除
- **账单对比**：任选两个月对比支出/收入/结余/笔数，并按变化金额列出分类涨跌
- **自动分类规则**：自定义「关键词 → 分类」，导入、识图、语音、模板识别分类时优先命中
- **双人账本模板**：新建账本可选双人模板，预置「我 / TA」成员与约会、共同餐费等分类，可直接配合 AA 分账
- **汇率换算**：支持手动维护汇率和在线自动同步；内置多个汇率数据来源，支持人民币与外币双向换算，不修改原始账单币种。自动同步由 Android 原生 HTTPS 桥接发起，并限制在内置来源与主机白名单内；手动汇率与自动汇率分别管理
- **本地 API 接入**：可选开启仅监听 `127.0.0.1` 的 HTTP 接口（默认端口 18765，仅支持请求头 Bearer Token / X-Lizi-Token 鉴权，不接受 URL Token；线程池与队列有界，非法日期直接拒绝），供本机脚本 / AI 助手调用；提供 `/api/status`、`/api/summary`、`/api/records`、`/api/call` 等路由与 15 个工具，并可复制 OpenAPI 3.0 与 JSON Schema 工具清单
- 本地通知提醒：预算 80%/100%、周期账到期、每日记账提醒；桌面小组件提供「记一笔」「模板」快捷入口，另有预算进度小组件（预算剩余/进度条/今日支出）；小组件每 30 分钟刷新，跨天后自动清空昨日「今日支出」显示，开机恢复未来提醒
- 系统语音输入、JSON 加密备份（PBKDF2 + AES-GCM）与用户自有 WebDAV 同步
- 全部流水按月查看，并可按全部/支出/收入/转账筛选
- 账单图片识别：单张、相册批量多选、连续拍照批量识别；内置 Tesseract 离线中文 OCR
- 批量核对、疑似重复提示与一键入账；可选云端 OCR（百度 / 腾讯 / 自定义 HTTPS 接口）
- **AI 视觉识别（可选）**：兼容 OpenAI `/chat/completions` 格式的视觉模型接口，可配置 API Base URL、Model 与 API Key；API Key 使用 Android Keystore AES-256/GCM 加密保存，不进入账本状态或导出备份；识别结果页手动点「AI 重新识别」，先与原结果逐项对比，用户确认后才替换
- 微信、支付宝表格与银行流水导入
- JSON 备份恢复；支持导入 .xlsx / .csv 账单表格与文字版银行 PDF 流水（不提供 CSV 导出）

## 安装

- 从 [GitHub Releases](https://github.com/A666721/LiziLedger/releases) 下载最新已签名 APK。
- 支持 Android 10 及以上（`minSdk 29`，`targetSdk 35`，`compileSdk 35`）。
- Debug 包带有 `.debug` 应用后缀，可与正式版共存；未配置签名时 `assembleRelease` 会直接失败，不会产出未签名包。

## 权限与隐私

- 申请权限：`INTERNET` 用于用户主动触发的可选云端 OCR、AI 视觉识别、WebDAV 同步和在线汇率同步；`POST_NOTIFICATIONS` 用于预算、周期账与每日记账等本地提醒；`RECEIVE_BOOT_COMPLETED` 用于开机后恢复未来提醒；`SCHEDULE_EXACT_ALARM` 用于尽量准时触发本地提醒（系统未授权时退回非精确提醒，不会导致应用不可用）。记账数据默认保存在本机，汇率同步只获取汇率数据，不上传账单。
- 离线 OCR 使用内置 Tesseract 资源在本机运行；图片仅来自用户主动选择的相册/文件或相机。
- AI 视觉识别默认关闭且不会自动调用；仅在用户手动点击「AI 重新识别」时，才把当前截图发送到用户配置的 HTTPS 接口；API Key 通过 Android Keystore 加密保存在本机，不写入账本状态、localStorage 或导出备份；首次访问新的接口主机会弹窗确认，并记住已批准的主机。
- WebView 仅加载应用内置页面，禁用 `file://` 跨域与明文 HTTP，并拦截外部页面跳转。
- 系统备份关闭（`allowBackup="false"`），应用数据不参与系统云备份或设备迁移。
- 无广告 SDK、无统计 SDK、无第三方 Gradle 依赖。
- 数据保存在应用本地 WebView 存储中；卸载应用或清除应用数据会导致账目丢失，请定期通过 JSON 备份或系统文件导出留存。

## 已知限制

- 应用为单文件 HTML + WebView 容器，离线 OCR 资源打包在 HTML 内，安装包和页面源码体积较大。
- 汇率自动同步依赖网络与可用的数据源；网络不可用或所有来源失败时，应继续使用已有汇率，不影响本地记账。
- 仅支持本地记账，不提供应用自有云同步或多设备同步；WebDAV 同步由用户自行配置。
- 云端 OCR 需要用户自行配置服务商凭证，并通过 HTTPS 访问；相关费用与隐私条款由用户与所选服务商约定。
- AI 视觉识别需要用户自行配置兼容 OpenAI 格式的 HTTPS 接口、模型与 API Key；识别结果仍需用户核对确认，接口费用与隐私条款由用户与所选服务商约定。
- 仓库不附带真实界面截图，避免公开个人账单信息。

## 源码布局

- `栗子记账.html`：唯一权威的 Web 页面源码
- `app/src/main/assets/index.html`：Android 内置页面，必须与权威 HTML 字节级一致
- `app/src/main/java/com/lizi/ledger/`：Android WebView 容器源码
- `app/src/main/res/`：Android 资源
- `app/src/main/AndroidManifest.xml`：清单文件（SDK 版本与版本号由 Gradle 统一管理）
- `app/src/test/`：JUnit 单元测试
- `scripts/verify_sources.py`、`scripts/verify_html_logic.js`、`scripts/verify_ai_ocr.js`：源码完整性、HTML 金额解析/导入及 AI 识别关键业务逻辑校验脚本
- `app/build.gradle`：Android 应用模块与构建配置
- `源码说明.md`：源码文件职责与同步规则

## 本地构建与检查

要求 JDK 17、Android SDK Platform 35 与 Android Build Tools。仓库内置 Gradle 8.9 Wrapper，会自动下载固定版本。

```bash
python3 scripts/verify_sources.py
node scripts/verify_html_logic.js
./gradlew --no-daemon clean check assembleDebug
```

CI 会对目标为 `main` 的 PR 执行源码完整性检查和 Debug 构建，并在 `main`、`build/**` 分支推送时执行相同检查。Release 构建要求同时提供完整的签名环境变量与有效的 keystore 文件；缺少任一项时会直接失败，不会静默产出未签名包：

- `LIZI_KEYSTORE_FILE`：keystore 文件路径
- `LIZI_KEYSTORE_PASSWORD`
- `LIZI_KEY_ALIAS`
- `LIZI_KEY_PASSWORD`

## 正式发行与升级

正式发行必须使用项目原有的应用签名密钥。仓库不会保存签名文件。请在 GitHub Actions Secrets 中配置：

- `LIZI_KEYSTORE_BASE64`：JKS/keystore 文件的 Base64
- `LIZI_KEYSTORE_PASSWORD`
- `LIZI_KEY_ALIAS`
- `LIZI_KEY_PASSWORD`

随后推送与 `app/build.gradle` 中 versionName 完全一致的版本标签（例如 `vX.Y.Z`）。发布工作流会验证标签、签名 APK、生成 SHA-256 与构建来源证明，并发布 Release。缺少签名密钥时工作流会失败，不会发布无法覆盖安装的未签名 APK。

**重要：** 如果更换签名密钥，Android 将不允许直接覆盖升级已安装版本。请务必备份原始签名密钥；如果原密钥已经丢失，必须先制定迁移方案，不能假定新密钥可以无缝升级。

## 安全边界

- WebView 仅加载内置页面，禁用 file URL 跨域与明文 HTTP
- 云端 OCR、AI 视觉识别、WebDAV 和汇率同步均通过原生 HTTPS 桥接；汇率数据源由应用内置白名单限定
- 本地 API 仅绑定回环地址，并要求请求头 Token 鉴权
- Android 系统备份关闭
- Release 构建强制校验签名配置，防止静默生成未签名包
- 签名密钥与口令不得提交到仓库

## CI 与可追溯性

`.github/workflows/android-ci.yml` 对目标为 `main` 的 PR，以及 `main`、`build/**` 分支推送执行源码校验与 Debug 构建，并上传 APK、SHA-256 与构建元数据。`.github/workflows/release.yml` 仅在签名密钥齐备且版本标签匹配时构建、签名并发布正式 APK。

## 开源协议

本项目采用 [MIT License](LICENSE)。
