<p align="center">
  <img src="public/icon.png" width="96" alt="Snapshoot Logo">
</p>

# Snapshoot

**一款面向 Windows 和 macOS 的一站式截图工具。** 截图后即可标注、钉图、长截图、录屏、OCR 识别和翻译，不必在多个工具之间来回切换。

<p align="center">
  <a href="https://github.com/shenziggy0/snapshoot/releases/latest">下载最新版</a>
  ·
  <a href="https://github.com/shenziggy0/snapshoot/issues">反馈问题</a>
  ·
  <a href="https://github.com/shenziggy0/snapshoot/releases">版本记录</a>
</p>

## 功能一览

| 功能 | 说明 |
| --- | --- |
| 工作台 | 启动截图或录屏，打开最近的截图、录像和译文 |
| 截图与标注 | 区域截图、多显示器、箭头、线条、矩形、文字、马赛克、裁剪和撤销 |
| 截图历史 | 本地保留最多 60 张截图，支持收藏、标签、来源和文字检索，可检查原图、修复缩略图和重建索引 |
| 置顶贴图 | 将截图或剪贴板文字钉在屏幕上，支持缩放、透明度调节和贴边收纳 |
| 长截图 | 拼接网页或长文档，完成后可复制、另存、加入历史或继续标注 |
| 录屏 | 区域录制为 MP4，支持暂停、继续、分辨率和帧率设置。停止后可重命名、另存片段或导出最长 15 秒的 GIF |
| OCR 识别 | 在截图选区旁校对、复制文字，然后继续标注。钉图可在卡片内转文字，快速取字可框选后直接复制 |
| 翻译 | 支持划词、输入和截图翻译。macOS 可在截图界面直接查看译文 |
| 自动打码 | macOS 可识别邮箱、手机号、密钥和令牌等内容并添加马赛克 |
| 分享与备份 | WebDAV 分享；支持本地、WebDAV 或阿里云盘备份 |

## 下载安装

前往 [GitHub Releases](https://github.com/shenziggy0/snapshoot/releases/latest) 下载适合系统的安装包。

| 平台 | 安装包 |
| --- | --- |
| Windows 64 位 | `Snapshoot_<版本>_x64-setup.exe` |
| macOS Apple Silicon | `Snapshoot_<版本>_aarch64.dmg` |
| macOS Intel | `Snapshoot_<版本>_x64.dmg` |

### Windows

运行下载的 `setup.exe`，按安装向导完成安装。

### macOS

1. 在「关于本机」查看芯片类型，下载 Apple Silicon 或 Intel 对应的 DMG。
2. 打开 DMG，将 Snapshoot 拖入「应用程序」，阅读镜像中的安装说明后再启动。
3. 当前版本未使用 Developer ID 签名，也未经 Apple 公证。若系统拦截，请先确认安装包来自本仓库，再按[macOS 安装与更新说明](docs/install/macOS安装说明.txt)操作。
4. 首次使用按需授权屏幕录制、辅助功能和麦克风。授权后请完全退出并重新打开应用。

录屏能力与系统版本有关：macOS 12.3+ 支持录屏和麦克风，macOS 13+ 支持系统声音；Windows 支持系统声音。

## 默认快捷键

所有快捷键都可以在「设置 → 快捷键」中修改。

| 功能 | macOS | Windows |
| --- | --- | --- |
| 截图标注 | `⌘⇧A` | `F1` |
| 剪贴板贴图 | `⌘⇧P` | `F3` |
| 区域录屏 | 未设置 | `F2` |
| 划词翻译 | 未设置 | 未设置 |
| 输入翻译 | 未设置 | 未设置 |
| 快速取字 | 未设置 | 未设置 |
| OCR 识别 / 翻译 | 未设置 | 未设置 |

首次使用时，可在快捷键设置中为尚未配置的功能绑定自己习惯的组合键。

Windows 和 macOS 均可从截图工具栏选择「截图内转文字」。关闭文字面板后可继续处理原图。macOS 还可选择「截图内翻译」。独立截图翻译仍可从托盘或通过已配置的 OCR 翻译快捷键打开。

## 隐私与数据流向

Snapshoot 不提供自己的云端翻译或 OCR 服务。你在设置中选择服务并启用后，相关文本才会发送到对应服务商。

- 翻译与 OCR 服务的密钥由用户自行配置，保存在本机。
- 截图历史默认按选区估算来源应用。可在通用设置中关闭自动记录来源，或暂停收录新截图。暂停后已有历史、剪贴板和临时缓存仍保留。
- 完整备份包含配置、插件和翻译历史，可能含账号密钥，不含截图和录像。仅需迁移常用设置时可选择仅备份偏好。留空密码会生成未加密的 ZIP。
- 恢复前若已有本地数据，程序会在配置目录保存完整快照，沿用本次输入的密码。WebDAV 需填写最终地址，客户端不会跟随重定向。
- 火山翻译、Lingva 和 ECDICT 等可选服务会将待处理文本发送到各自的上游服务。
- 阿里云盘备份需要通过上游授权接口换取 Token；WebDAV 上传由用户配置目标服务器。
- 这些联网服务均为可选项，请在设置中检查已启用的服务和数据流向。

### 本机 HTTP 接口

其他本机程序可以通过 `http://127.0.0.1:60828` 调用翻译、OCR 等能力。请求必须携带设置中的本机令牌，可使用请求头 `X-Snapshoot-Token` 或参数 `token`。端口可在设置中修改。

## 从源码运行

需要 Node.js 22、pnpm 9 和 Rust stable。

```bash
git clone https://github.com/shenziggy0/snapshoot.git
cd snapshoot
pnpm install
pnpm tauri dev
```

构建安装包：

```bash
pnpm tauri build
```

构建产物位于 `src-tauri/target/release/bundle/`。可使用 `--target` 和 `--bundles` 指定平台与安装包类型，详见 [Tauri CLI 文档](https://v2.tauri.app/reference/cli/)。

## 反馈与许可

遇到问题或有功能建议，请提交 [GitHub Issue](https://github.com/shenziggy0/snapshoot/issues)。

Snapshoot 基于 [Pot](https://github.com/pot-app/pot-desktop) 开发，遵循 [GNU GPL-3.0](LICENSE) 协议。感谢 Pot 项目及其贡献者。
