# 栗子记账 LiziLedger

本地离线优先的 Android 记账应用。当前源码版本：**v1.9.6 / versionCode 25**。

## 功能

- 手动记账、预算与收入目标、银行卡互转、自定义分类与周/月报表
- 可自定义的账本首页：收支总览大图卡（本月/本年切换）、今天/本周/本月/本年汇总、最近流水、每日支出折线图、分类支出、预算进度、记账日历、月度支出 TOP5、每月收支统计，支持拖拽排序与增删模块
- 全部流水按月查看，并可按全部/支出/收入/转账筛选
- 账单图片识别：单张、相册批量多选、连续拍照批量识别
- 内置 Tesseract 离线中文 OCR
- 批量核对、疑似重复提示与一键入账
- 可选云端 OCR（百度 / 腾讯 / 自定义 HTTPS 接口）
- 微信、支付宝表格与银行流水导入
- JSON 备份恢复、CSV 导出
- **本地 API 接入**：可在「设置 → 本地 API 接入」选择性开启仅监听 `127.0.0.1` 的 HTTP 服务（默认端口 18765，Bearer Token 鉴权），供电脑上的脚本 / AI 助手通过 `adb forward` 调用；提供 `/api/status`、`/api/summary`、`/api/records`、`/api/budget`、`/api/search`、`/api/call` 等路由与 9 个工具，并可一键复制接入文档、OpenAPI 3.0 与工具清单 JSON

## 安装

- 从 [GitHub Releases](https://github.com/A666721/LiziLedger/releases) 下载最新已签名 APK。
- 支持 Android 10 及以上（`minSdk 29`，`targetSdk 35`，`compileSdk 35`）。
- Debug 包带有 `.debug` 应用后缀，可与正式版共存；未配置签名时 `assembleRelease` 会直接失败，不会产出未签名包。

## 权限与隐私

- 仅申请 `INTERNET` 权限，用于用户主动触发的可选云端 OCR；不开启云端 OCR 时数据完全保存在本机。
- 本地 API 仅绑定 `127.0.0.1` 回环地址，所有接口（除 `/api/health`）都要校验 Bearer Token；App 退出即停止，Token 不写入备份文件。
- 离线 OCR 使用内置 Tesseract 资源在本机运行；图片仅来自用户主动选择的相册/文件或相机。
- WebView 仅加载应用内置页面，禁用 `file://` 跨域与明文 HTTP，并拦截外部页面跳转。
- 系统备份关闭（`allowBackup="false"`），应用数据不参与系统云备份或设备迁移。
- 无广告 SDK、无统计 SDK、无第三方 Gradle 依赖。
- 数据保存在应用本地 WebView 存储中；卸载应用或清除应用数据会导致账目丢失，请定期通过 JSON 备份或 CSV 导出留存。

## 已知限制

- 应用为单文件 HTML + WebView 容器，离线 OCR 资源打包在 HTML 内，安装包和页面源码体积较大。
- 仅支持本地记账，不提供云同步或多设备同步。
- 云端 OCR 需要用户自行配置服务商凭证，并通过 HTTPS 访问；相关费用与隐私条款由用户与所选服务商约定。
- 仓库不附带真实界面截图，避免公开个人账单信息。

## 源码布局

- `栗子记账.html`：唯一权威的 Web 页面源码
- `app/src/main/assets/index.html`：Android 内置页面，必须与权威 HTML 字节级一致
- `app/src/main/java/com/lizi/ledger/`：Android WebView 容器源码
- `app/src/main/res/`：Android 资源
- `app/src/main/AndroidManifest.xml`：清单文件（SDK 版本与版本号由 Gradle 统一管理）
- `app/src/test/`：JUnit 单元测试
- `scripts/verify_sources.py`、`scripts/verify_html_logic.js`：源码完整性、HTML 金额解析/导入校验脚本
- `app/build.gradle`：Android 应用模块与构建配置

## 本地构建

要求 JDK 17、Android SDK Platform 35 与 Android Build Tools。仓库内置 Gradle 8.9 Wrapper，会自动下载固定版本。

```bash
python3 scripts/verify_sources.py
./gradlew --no-daemon clean check assembleDebug
```

CI 会自动执行源码完整性检查并构建 Debug APK。Release 构建要求同时提供完整的签名环境变量与有效的 keystore 文件；缺少任一项时会直接失败，不会静默产出未签名包：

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

随后推送与 `app/build.gradle` 中 versionName 完全一致的版本标签（例如 `v1.9.5`）。发布工作流会验证标签、签名 APK、生成 SHA-256 与构建来源证明，并发布 Release。缺少签名密钥时工作流会失败，不会发布无法覆盖安装的未签名 APK。

**重要：** 如果更换签名密钥，Android 将不允许直接覆盖升级已安装版本。请务必备份原始签名密钥；如果原密钥已经丢失，必须先制定迁移方案，不能假定新密钥可以无缝升级。

## 安全边界

- WebView 仅加载内置页面，禁用 file URL 跨域与明文 HTTP
- 云端 OCR 通过原生 HTTPS 桥接；自定义域名需用户确认
- Android 系统备份关闭
- Release 构建强制校验签名配置，防止静默生成未签名包
- 签名密钥与口令不得提交到仓库

## CI 与可追溯性

`.github/workflows/android-ci.yml` 对 PR、主分支及修复分支执行源码校验与 Debug 构建，并上传 APK、SHA-256 与构建元数据。`.github/workflows/release.yml` 仅在签名密钥齐备且版本标签匹配时构建、签名并发布正式 APK。

## 开源协议

本项目采用 [MIT License](LICENSE)。