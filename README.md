# 栗子记账 LiziLedger

本地离线优先的 Android 记账应用。当前源码版本：**v1.9.3 / versionCode 22**。

## 功能

- 手动记账、预算、银行卡互转、自定义分类与周/月报表
- 账单图片识别：单张、相册批量多选、连续拍照批量识别
- 内置 Tesseract 离线中文 OCR
- 批量核对、疑似重复提示与一键入账
- 可选云端 OCR（百度 / 腾讯 / 自定义 HTTPS 接口）
- 微信、支付宝表格与银行流水导入
- JSON 备份恢复、CSV 导出

## 源码布局

- `栗子记账.html`：唯一权威的 Web 页面源码
- `栗子记账-Android源码/assets/index.html`：Android 内置页面，必须与权威 HTML 字节级一致
- `栗子记账-Android源码/src/`：Android WebView 容器源码
- `栗子记账-Android源码/res/`：Android 资源
- `app/build.gradle`：Android 应用模块及旧目录映射

## 本地构建

要求 JDK 17、Android SDK Platform 35 与 Android Build Tools。仓库内置 Gradle 8.9 Wrapper，会自动下载固定版本。

```bash
python3 scripts/verify_sources.py
./gradlew --no-daemon clean check assembleDebug assembleRelease
```

CI 会自动执行源码完整性检查，并构建 Debug APK 与未签名 Release APK。CI 生成的 Release APK **仅用于构建验证，不可用于覆盖安装正式版**。

## 正式发行与升级

正式发行必须使用项目原有的应用签名密钥。仓库不会保存签名文件。请在 GitHub Actions Secrets 中配置：

- `LIZI_KEYSTORE_BASE64`：JKS/keystore 文件的 Base64
- `LIZI_KEYSTORE_PASSWORD`
- `LIZI_KEY_ALIAS`
- `LIZI_KEY_PASSWORD`

随后推送与 `app/build.gradle` 中 versionName 完全一致的版本标签（例如 `v1.9.4`）。发布工作流会验证标签、签名 APK、生成 SHA-256 与构建来源证明，并发布 Release。缺少签名密钥时工作流会失败，不会发布无法覆盖安装的未签名 APK。

**重要：** 如果更换签名密钥，Android 将不允许直接覆盖升级已安装版本。请务必备份原始签名密钥；如果原密钥已经丢失，必须先制定迁移方案，不能假定新密钥可以无缝升级。

## 安全边界

- WebView 仅加载内置页面，禁用 file URL 跨域与明文 HTTP
- 云端 OCR 通过原生 HTTPS 桥接；自定义域名需用户确认
- Android 系统备份关闭
- 签名密钥与口令不得提交到仓库

## CI 与可追溯性

`.github/workflows/android-ci.yml` 对 PR、主分支及修复分支执行源码校验和构建，并上传 APK、SHA-256 与构建元数据。`.github/workflows/release.yml` 仅在签名密钥齐备且版本标签匹配时发布签名 APK。
