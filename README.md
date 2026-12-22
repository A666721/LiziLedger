# 栗子记账 LiziLedger

本地离线优先的 Android 记账应用。当前版本：**v1.9.3 / versionCode 22**。

## 功能

- 手动记账、预算、银行卡互转、自定义分类与月度/周末总结
- 账单图片识别：单张、相册批量多选、连续拍照批量识别
- 内置 Tesseract 离线中文 OCR，支持按手机性能自动启用双线程并行识别
- 批量核对：缺金额/疑似重复/识别失败标记，支持逐张修改、跳过重复与一键入账
- 可选云端 OCR 兜底（百度 OCR / 腾讯云 OCR / 自定义 HTTPS 接口）
- 导入微信/支付宝账单表格（.xlsx / .csv）与银行 PDF 流水，支持预览与重复检测
- 导出/导入 JSON 备份、CSV 模板导出

## 目录结构

```
栗子记账.html                     应用完整页面源码（单文件 HTML）
栗子记账-Android源码/             Android WebView 壳工程
  assets/index.html              与根目录 栗子记账.html 同步
  src/com/lizi/ledger/MainActivity.java
  res/                           图标、主题与安全备份规则
  AndroidManifest.xml
```

## 安全说明

- 仅加载 App 内置页面，关闭 file:// 跨域与明文 HTTP
- 云端 OCR 通过原生 HTTPS 桥接访问，自定义域名需用户确认
- 关闭系统备份与设备迁移；签名密钥不包含在仓库中
- 备份导入对 ID、金额、日期与字段长度做校验并全程转义渲染

## 构建

1. 用 Android SDK（minSdk 29 / targetSdk 34）编译 `栗子记账-Android源码/`。
2. 使用自己的签名密钥签名 APK，即可覆盖安装升级。

## 说明

仓库不包含签名密钥。历史 Release 若未提供 APK，请按源码自行构建或使用项目目录中的构建产物。
