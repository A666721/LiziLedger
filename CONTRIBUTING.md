# 贡献与维护约定

本文档用于保持 `main` 稳定，并减少临时分支、重复修复和源码副本不一致。

## 分支规则

- `main` 是唯一稳定主线，按本仓库约定只通过 Pull Request 接收改动。
- 新功能使用 `feat/<简短主题>`，缺陷修复使用 `fix/<简短主题>`，文档或维护工作使用 `docs/<简短主题>` 或 `chore/<简短主题>`。
- 一个分支只处理一个明确主题。不要把无关修复、版本升级和大规模重构混在同一个 PR。
- 已合并 PR 的分支不再继续开发；确认改动已进入 `main` 后，可删除对应远端分支。
- 临时恢复、推送或测试工作流只允许短期使用。任务结束后，应在独立 PR 中移除，并确认没有被正式工作流引用。
- 不要删除包含未合并提交、无法确认来源或与 `main` 历史不一致的分支；先比较提交和文件差异，再决定如何迁移。

以上是仓库协作约定，不代表 GitHub 已启用分支保护规则。是否强制要求 PR、检查通过或审批，需以仓库实际 Branch protection / Rulesets 设置为准。

## 提交前检查

至少运行：

```bash
python3 scripts/verify_sources.py
node scripts/verify_html_logic.js
./gradlew --no-daemon clean check assembleDebug
```

其中：

- `verify_sources.py` 检查 HTML 双份文件字节级一致、Android 工程布局、关键安全约束及版本一致性。
- `verify_html_logic.js` 检查页面中的关键 JavaScript 业务逻辑。
- Gradle 检查和 Debug 构建验证 Android 原生代码及单元测试。

PR 必须等待 GitHub Actions 检查完成。CI 通过不等于真机测试通过；涉及 WebView、通知、文件选择、备份恢复、网络桥接或小组件的改动，还应安排对应 Android 设备验证。

## HTML 源码同步

- `栗子记账.html` 是唯一权威页面源码。
- `app/src/main/assets/index.html` 是 Android 运行时副本，必须与权威源码完全一致。
- 修改页面时必须同步两份文件，并运行 `python3 scripts/verify_sources.py`。
- 不要独立编辑 Android assets 副本，也不要为了拆分文件而改变当前 WebView 离线加载结构。

## 数据与发布安全

- 未经专门设计评审，不修改现有本地数据结构、备份兼容性或导入导出语义。
- 不提交签名密钥、口令、用户账单、真实 API Token 或个人数据。
- Release 必须使用项目原有签名密钥；不得通过关闭签名校验来绕过构建失败。
- 只有在版本号、签名、构建产物和发布说明均核对完成后，才创建正式版本标签。
