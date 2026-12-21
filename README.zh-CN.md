# Pult

[English](README.md) · [Русский](README.ru.md) · **简体中文**

Pult 是一款桌面应用，可在同一窗口中使用多个 Codex 账号。你可以按项目整理聊天，为每个对话单独选择模型，并在切换账号时决定要分享哪些消息。

**桌面版 0.17.0 · 测试版** · [下载 Windows、Apple Silicon 和 Fedora 版本](https://github.com/mote4ka/Pult/releases/latest) · [构建记录](https://github.com/mote4ka/Pult/actions/workflows/desktop.yml?query=branch%3Amain) · [桌面版指南（俄语）](desktop/README.md) · [开发路线图（俄语）](docs/ROADMAP.md)

![Pult 标准主题。左侧是项目和最近的聊天，右侧是对话、账号额度和模型选择菜单](test/previews/pult-standard.png)

## 在 Windows、macOS 或 Fedora 上安装

1. 打开[最新版本](https://github.com/mote4ka/Pult/releases/latest)。**Windows x64** 用户可选择安装程序（`Pult-Setup.exe`）或免安装版（`Pult.exe`）。**macOS 和 Fedora** 用户请通过版本说明中的链接打开最近一次跨平台发布。在 Apple Silicon Mac 上，解压 `Pult-macOS.zip` 并将 `Pult.app` 移到“应用程序”文件夹。测试版尚未通过 Apple 公证。在 Fedora 44 x86_64 上，下载 RPM 并展开 Fedora 安装说明。版本说明中还提供了校验和链接。
2. 打开 **账号 → 连接指南**。如果 Pult 找不到 [Codex CLI](https://github.com/openai/codex#installation)，点击 **立即安装 Codex CLI**。Pult 会下载并验证客户端，所有配置共用一次安装。点击 **使用 ChatGPT 登录**。如需使用其他浏览器或浏览器配置，点击 **复制链接** 并在同一台电脑上打开。Pult 最多等待 10 分钟。
3. 在 **账号** 页面核对邮箱地址、工作区和剩余额度。第一个配置会使用现有的 Codex CLI 登录状态。
4. 点击 **新建聊天**。点击发送箭头旁的模型名称即可选择模型和推理强度。

**语言** 默认跟随操作系统。打开 **设置 → 通用 → 语言**，可手动选择英语、俄语或简体中文，也可恢复 **跟随系统**。系统语言不受支持时使用英语。选择会保存在此设备上，切换语言不会更改当前聊天、草稿或项目名称。

从 0.4.0 升级时，Pult 会将每个项目的对话移入其第一个聊天，并保留会话关联。0.6.0 更改了数据库结构。如需保留回退的可能，请在首次启动新版前退出应用，复制[本地数据库](desktop/README.md#локальные-данные-и-импорт)。

### 更新 Pult

从 0.11.0 起，打开 **设置 → 更新**。Pult 在启动时及每隔六小时检查一次 GitHub。可关闭自动检查，也可以点击 **立即检查**。点击 **安装** 后才会下载更新。Pult 会验证签名、备份数据并重新启动。安装前请先完成正在运行的任务并保存草稿。更早的版本需要手动安装一次新版。

从 0.9.0 起，选择 **设置 → 备份 → 创建备份**。若版本更早，请退出 Pult 并复制数据库文件夹。卸载应用时请保留本地数据。参阅[恢复说明](desktop/README.md#обновление-и-восстановление)。

## 聊天与模型

展开侧栏中默认折叠的**本地 Codex 聊天**，按标题搜索这台电脑上的聊天。打开最近的聊天后，可使用本机默认的 Codex 账号直接在原对话中回复。归档聊天仅供查看。Pult 项目的账号和文件保持独立。

等待回复时，可以切换项目、打开账号列表、在另一个聊天中提问，或起草下一条消息。旋转图标表示任务仍在运行，圆点表示有新回复。各个聊天可以单独停止。

- **项目** 集中管理聊天、笔记和账号访问规则。新聊天默认在当前项目中打开。点击其他项目或文件夹旁的铅笔可直接在其中新建聊天。切换对话后，空聊天会从侧边栏消失。有草稿的聊天会保留到退出应用。
- **右键菜单** 提供聊天、项目、文件夹和账号的相关操作。可以复制消息、代码块或选中的文本，也可以在输入框中剪切、复制、粘贴或全选。
- **删除** 聊天或项目需要在菜单中确认。删除项目会移除本地历史记录，包括已归档的聊天。本地文件和账号会保留。想暂时隐藏聊天时，可以将其归档。
- **聊天文件夹** 可通过项目旁带加号的文件夹图标创建。在聊天菜单中选择 **… → 移动**，可移至现有文件夹或新建文件夹。删除文件夹后，其中的聊天仍保留在项目中。
- **工作文件夹** 可在创建项目时选择，也可以稍后点击聊天上方的 **文件夹** 进行连接。连接后，Codex 立即获得文本文件的读写权限。请选择不含机密信息的目录。所选账号使用的模型会收到已读取的文件内容。参阅[文件访问范围](desktop/README.md#рабочая-папка-на-компьютере)。
- **最近** 显示所有项目中最近的 15 个对话。置顶聊天单独列出。点击 **…** 可以重命名、置顶或归档聊天。归档入口位于侧边栏底部。
- **模型与推理强度** 按聊天分别保存。新对话沿用上一次手动选择。打开旧聊天不会覆盖此默认值。可选列表由 Codex CLI 提供。
- **回复** 以流式方式显示，支持 LaTeX 公式、表格、任务列表和代码块。可复制完整回复或单个代码块。
- **附件** 可以通过 Ctrl+V 或 ⌘V 粘贴到输入框，也可以直接拖入聊天或点击回形针选择。发送前可预览或移除。每条消息最多添加 6 个文件，支持图片、UTF-8 文本、含文本层的 PDF 和 DOCX。Pult 在本地提取文档文字，并将文字和图片发送给所选账号。添加附件不会授予所在文件夹的访问权限。
- **工作进度** 实时显示 Codex 的进度说明和操作。展开操作可查看状态、相关文件及耗时（如有）。任务完成后可展开 **步骤**。模型旁会显示耗时以及客户端返回的词元数，统计包含输入上下文。

<details>
<summary>查看模型选择菜单</summary>

![当前账号的可用模型与推理强度设置](test/previews/pult-models.png)

</details>

| 操作 | Windows 和 Linux | macOS |
| --- | --- | --- |
| 打开聊天或账号 | `Ctrl + 1` / `Ctrl + 2` | `⌘ + 1` / `⌘ + 2` |
| 关闭菜单或在输入框中停止回复 | `Esc` | `Esc` |
| 新建聊天 | `Ctrl + N` | `⌘ + N` |
| 搜索聊天或项目 | `Ctrl + K` | `⌘ + K` |
| 发送消息 | `Enter` | `Return` |
| 换行 | `Shift + Enter` | `Shift + Return` |

## 切换账号继续对话

假设你讨论了多个命名方案，只想把最终的候选名单交给第二个账号。

1. 在 **账号** 中点击 **添加配置**。输入名称，选择 **继续 → 使用 ChatGPT 登录**。在浏览器中确认所选账号。Pult 为每个额外配置使用单独的 `CODEX_HOME` 目录。
2. 在连接向导中点击 **打开聊天**，或在对话上方选择接收账号。Pult 会建议附上此账号在当前聊天中上次回复之后已完成的问答。
3. 保留需要的消息，或将预览内容替换为最终名单。也可以附上项目笔记。附件最多包含 24,000 个字符。
4. 点击 **携带上下文切换**。聊天中会显示账号切换记录。点击 **已分享的上下文** 可检查或编辑附件。附件会随下一条消息一起发送。

每个账号在每个聊天中都有独立的会话。点击 **返回** 可继续使用上一个账号的会话。随时点击输入框旁的 **+** 即可选择上下文。草稿按聊天和账号分别保存，直到退出应用。

## 项目上下文

聊天顶部的 **任务卡** 保存目标、已做的决定和下一步。**项目笔记** 可在此项目的所有聊天中使用。点击 **+** 选择下一条消息附带的内容。在 **访问权限** 中可以为特定配置关闭上下文分享。

可在项目笔记中连接 Git 仓库根目录，在本地检查工作区。只有主动选择时才会附加分支、提交和修改数量。确认后若工作区状态发生变化，Pult 会保留问题并要求重新检查附件。参阅[详细说明和限制](desktop/README.md#контекст-и-рабочая-копия)。

## 快捷操作与设置

- 在 Windows 上按 **Ctrl+K**，在 macOS 上按 **⌘K**，可搜索聊天及当前项目可用的配置。输入名称，用方向键选择并按回车。切换前，Pult 会显示接收账号并让你选择上下文。
- 在系统托盘菜单中可以隐藏窗口、新建聊天、打开账号列表或刷新额度。隐藏窗口后请求仍会继续。
- 点击侧边栏底部的 **设置**，或按 **Ctrl+,** 或 **⌘,**。可以隐藏账号邮箱地址，设置应用内额度和订阅日期提醒。

## 外观

打开 **设置 → 个性化**，点击九款主题中的任意一款，所在行下方就会展开四种变体。**Omarchy** 默认采用黑白配色。选择 **经典** 即可恢复原来的绿色像素背景。

标准、Codex 和 Claude Code 使用预设配色。其余六款主题的每种变体都可单独调整强调色。关闭 **跟随强调色** 即可单独设置背景色。

开启 **冬季模式**，窗口里就会飘雪。移动鼠标可以拨开雪花。开启节能模式或在系统中启用减少动态效果后，飘雪会暂停。

点击 **创建主题**，自定义颜色、字体、聊天宽度、圆角、透明度、背景和回复动画。可使用图片、GIF 或视频，并[通过 JSON 迁移设置](desktop/README.md#свои-темы)。媒体文件保留在本地。**节能模式** 会暂停动态背景并关闭着色器和文字动画。

| Omarchy | Lucid | 回复特效 |
| :---: | :---: | :---: |
| [![新聊天的像素画面](test/previews/pult-omarchy.png)](test/previews/pult-omarchy.png) | [![半透明聊天面板](test/previews/pult-lucid.png)](test/previews/pult-lucid.png) | [![主题编辑器中的动画选项](test/previews/pult-letters.png)](test/previews/pult-letters.png) |

拖动侧边栏右边缘调整宽度，双击可恢复默认宽度。重新启动后将保留设置。

[查看主题选择界面](test/previews/pult-themes.png)。所选主题适用于此设备上的所有项目。默认主题为深石墨色搭配绿色强调色。可导入的示例有[暮色](desktop/themes/twilight.json)和[纸张](desktop/themes/paper.json)。

| 标准 | Codex | Claude Code |
| :---: | :---: | :---: |
| [![深石墨色和绿色强调色](test/previews/pult-standard.png)](test/previews/pult-standard.png) | [![深色 Codex 主题](test/previews/pult-codex.png)](test/previews/pult-codex.png) | [![受 Claude Desktop 启发的暖色深色主题](test/previews/pult-claude.png)](test/previews/pult-claude.png) |

所有主题都由 Codex CLI 处理回复。Claude Code 仅提供外观主题。截图为俄语界面，使用示例对话和演示邮箱地址。

## 账号、额度与数据

- **在池中** 开关可在所有项目中启用或暂停配置。**访问权限** 可限制单个项目可用的配置。重启后仍会保留项目置顶账号。
- **账号 → 额度记录** 最多显示每个活跃配置最近的 20 条记录。Pult 分别跟踪各个额度周期。CLI 确认所有额度均可用后，才能继续发送消息。
- Pult 显示 Codex 提供的剩余额度和重置时间。若剩余额度为 100%，且距离重置还有一个完整的周期，Pult 会显示「额度已满」，暂不倒计时。手动填写订阅续订或到期日期，即可查看剩余天数。
- Pult 使用 ChatGPT 登录。额度用完后会停止发送，不会自动切换到 API 密钥或其他账号。请在服务商处检查超额付费设置。
- 聊天记录、分享的片段和笔记保存在本地未加密的 SQLite 数据库中。发送时 Codex 会收到问题及所选上下文。请勿公开数据库或配置目录。
- 项目默认只用于整理对话。访问文件需连接工作文件夹。仅连接 Git 进行本地检查不会授予编辑权限。

## 从源码运行

开发需要 Node.js 22.x（至少 22.13）、稳定版 Rust 和 [Tauri 2 系统依赖](https://v2.tauri.app/start/prerequisites/)。首次连接账号时可直接在 Pult 中安装 Codex CLI。

```sh
git clone https://github.com/mote4ka/Pult.git
cd Pult/desktop
npm ci
npm run dev
```

界面使用 React 和 TypeScript。Rust 核心负责管理 CLI 进程、检查配置访问权限并将历史记录保存在 SQLite 中。在 `desktop/` 目录中运行以下命令。

```sh
npm run check
npm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run build
```

每次推送到 `main`，[GitHub Actions](.github/workflows/desktop.yml) 都会构建并验证 Windows x64 安装程序和免安装版 EXE，随后发布到 [Latest](https://github.com/mote4ka/Pult/releases/latest)。Fedora 44 和 Apple Silicon 用户请使用测试版说明中的跨平台版本链接。

要并行构建三个平台的 **Beta Release**，请在推送到 `main` 前，将 `Pult-Release: all` 单独写在最后一次提交说明的末行。也可以在 [Desktop 工作流](https://github.com/mote4ka/Pult/actions/workflows/desktop.yml) 中选择 `main` 分支，点击 **Run workflow** 并选择 **Beta Release**，或推送 `vX.Y.Z-beta.N` 标签。稳定版标签 `vX.Y.Z` 将为所有平台生成 **Release** 草稿。参阅[版本、更新渠道和 RPM 安装说明](desktop/README.md#сборки)。

## 文档

以下详细指南均为俄语。

- [桌面版指南、数据存储与导入](desktop/README.md)
- [使用场景](docs/PRODUCT.md)和[开发路线图](docs/ROADMAP.md)
- [架构](docs/ARCHITECTURE.md)和[技术栈](docs/STACK.md)
- [服务集成、订阅与隐私](docs/PROVIDERS.md)
- [测试与发布](docs/TESTING.md)

### 浏览器原型 0.1.0

在仓库根目录运行 `npm start` 可启动早期原型。它使用独立的数据库。参阅[启动与账号切换指南](docs/PROTOTYPE-GUIDE.md)和[本地 API 说明](docs/PROTOTYPE.md)。
