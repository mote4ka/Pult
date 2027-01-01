# Pult

**English** · [Русский](README.ru.md) · [简体中文](README.zh-CN.md)

Pult is a desktop app for using multiple Codex accounts in one window. Organize chats by project, choose a model for each conversation and decide exactly which messages to share when you switch accounts.

**Desktop 0.33.16 · Source** · [Published builds](https://github.com/mote4ka/Pult/releases/latest) · [Builds](https://github.com/mote4ka/Pult/actions/workflows/desktop.yml?query=branch%3Amain) · [Desktop guide in Russian](desktop/README.md) · [Roadmap in Russian](docs/ROADMAP.md)

Open **Orchestrator** in the model picker to share one task across accounts. For a repeatable test or build, save a [quick action](desktop/VERIFICATION.md#быстрые-действия-проекта) and run it without a model call. This guide describes the source tree. Check the release notes for the version of each download.

[![Atlas and Forma chats side by side in Pult, each with its own account and quota](test/previews/pult-split.png)](test/previews/pult-split.png)

*The screenshots show the English interface with sample projects, chats and account data. Click any image to enlarge it.*

## Install on Windows, macOS or Fedora

1. Open the [latest build](https://github.com/mote4ka/Pult/releases/latest). For **Windows x64**, download the installer (`Pult-Setup.exe`) or the portable app (`Pult.exe`). For **macOS and Fedora**, follow the link in the release notes to the latest cross-platform build. On Apple Silicon, unzip `Pult-macOS.zip` and move `Pult.app` to Applications. The beta has not been notarized by Apple. On Fedora 44 x86_64, download the RPM and expand the Fedora installation instructions. Checksums are linked in the release notes.
2. Open **Accounts → How to connect**. If Pult can't find [Codex CLI](https://github.com/openai/codex#installation), click **Install Codex CLI now**. Pult downloads and verifies the client for all profiles. Click **Sign in with ChatGPT**. To use another browser or browser profile, click **Copy link** and open the link on this computer. Pult waits up to 10 minutes for confirmation.
3. Check the email address, workspace and available quota in **Accounts**. The first profile uses your existing Codex CLI sign-in.
4. Click **New chat**. Click the model beside the send arrow to adjust reasoning with the slider. Click the model name in the popover to switch models. **Settings → General** lets you restore the classic selector.

Connect a working folder and open **Workspace** to browse files, compare changes against HEAD and commit selected files. Pult asks for confirmation before pushing the current branch to origin.

**Settings → General → Background agents** lets you run one to four project tasks at a time. Reopen Pult to follow the live reply, send a follow-up or respond to a permission request within three minutes. Enable completion notifications separately.

**Settings → Updates** includes release notes and an option to wait for active tasks. Keep the app open while waiting. Windows x64 supports trusted local builds without publisher verification and can offer to restore the previous EXE if startup fails.

In **Accounts**, explore monthly token usage by day and account, then review usage statistics, quota history and forecasts. Expand model availability when needed.

Open chats from different projects in the sidebar to keep their tabs together. Drag a tab to the edge of a pane to work side by side, or drop it in the center to join that pane. Pult restores the shared layout on startup. Customize the tab bar in **Settings → Chat tabs**. Middle-click a tab to close it and press **Ctrl+Shift+T** (**⌘+Shift+T** on macOS) to reopen it.

| Chat tabs | Workspace changes | Accounts and usage |
| :---: | :---: | :---: |
| [![Tab preview with controls for width, height, project labels and icons](test/previews/pult-tabs.png)](test/previews/pult-tabs.png) | [![Git diff with one of three changed files selected for commit](test/previews/pult-workspace.png)](test/previews/pult-workspace.png) | [![Three accounts with quota bars and a calendar of daily token usage](test/previews/pult-accounts.png)](test/previews/pult-accounts.png) |

**Language** follows your operating system by default. In **Settings → General → Language**, choose English, Russian or Simplified Chinese, or restore **System default**. Unsupported system languages use English. The setting is saved on this device. Changing it keeps your chat, drafts and project names intact.

### Update Pult

Since 0.11.0, open **Settings → Updates**. Pult checks GitHub at startup and every six hours. You can turn off background checks or select **Check now**. Click **Install** to download the update. Pult verifies the signature, backs up your data and restarts. Finish running tasks and save your drafts first. For older versions, install a recent build manually once.

Since 0.9.0, use **Settings → Backups → Create backup**. On older versions, quit Pult and copy the database folder. Keep your local data if you uninstall the app. [Recovery instructions](desktop/README.md#обновление-и-восстановление).

## Choose how to run a task

| Goal | Use | What to expect |
| --- | --- | --- |
| Explore several parts of a project | **Codex subagents** | Up to eight helpers on one account can read project files and inspect Git. Right-click Subagents in the model picker to set the limit |
| Split development across accounts | [Orchestrator](desktop/README.md#оркестратор) | The leader assigns and revises tasks for one to three selected accounts. Follow their progress on the right |
| Run routine checks | [Assistant and quick actions](desktop/VERIFICATION.md) | The assistant reports the first failure to the main model. The lightning button runs saved project actions |
| Chat with Google | [Antigravity](desktop/README.md#google-antigravity) | Open Antigravity from the project menu and sign in to Google through the installed `agy` CLI. Linking a folder requires Full access |
| Work locally | [Ollama](desktop/README.md#локальные-модели-в-сборке-из-исходников) | Use an installed model in a separate chat or sequence of steps. Review the result before sending it to Codex |
| Wait for a quota reset | [Night mode](desktop/README.md#ночной-режим-и-пул-аккаунтов) | The service can resume the same session once within 12 hours. Handoff requires a pool selected in advance |

**New teams default to a shared folder.** Check membership and project permissions before enabling it. Writes take effect immediately and survive cancellation. In private copies the leader can request tests of the combined edits. Approved proposals remain available locally for 12 hours across restarts. Select files and recheck a smaller set before applying it. The leader uses the original folder in both modes. Keep Pult open for orchestration. The chat queue, background execution for this chat, night mode and the assistant are unavailable during orchestration. Enable up to eight Codex subagents separately for the leader and each worker. They use their own parent account’s quota.

Under **Settings**, you can configure [shared skills](desktop/SKILLS.md), personal memory and [Telegram](desktop/TELEGRAM.md). Review which information goes to models and which commands the bot can run.

## Agent permissions

Click the shield above the chat to filter project rules and review changes before saving. Expand **File edits** in a reply to inspect direct text edits made with Pult tools. Previews are available for the latest 64 edits until you quit.

Open **Settings → Agent permissions** to choose Restricted, Normal or Full access. Set defaults or override them per linked folder. Normal asks for approval in chat before launching programs. Programs run with your system privileges and can access files outside the project. Only grant automatic execution to trusted projects and accounts.

## Chats and models

While Codex is working in a project chat, press **Enter** to send a follow-up now. Choose **Add to queue** or press **Ctrl+Enter** (**⌘+Enter** on macOS) to send a separate request after the current one succeeds. You can edit, reorder, pause or remove queued messages. Saved text queues reopen paused. Messages with files stay in memory only.

**Run after tasks** waits for selected tasks in other chats in the project to succeed. Use **Scheduled tasks** for one-time, daily or weekly runs while Pult is open. The **Codex subagents** toggle remembers your choice for each chat and account. Follow agents in the floating circles on the right. All subagents use the selected account and consume additional quota.

Expand **Local Codex chats** in the sidebar to search this computer’s history. When several profiles are available, choose a **History source** above the search field. Use the default local Codex login to reply in a recent thread. Archived chats and other profiles’ histories are available for reading and transfer. Project accounts and files stay separate.

While a reply is in progress, you can switch projects, open Accounts, send a question in another chat or draft a follow-up. A spinner marks a running request and a dot marks a new reply. Stop each chat independently.

- **Projects** group chats, notes and account access rules. New chats open in the current project. Use the pencil next to another project or folder to start a chat there. Empty chats disappear from the sidebar when you leave them. Chats with drafts stay in the list.
- **Drafts** in projects and local Codex chats are saved on this device without encryption by default. Turn saving off or clear drafts under **Settings → General → Privacy**. Drafts are excluded from backups. Reattach files and review shared context again after restarting. Open **Drafts** in the sidebar to return to a conversation, copy text or remove attachments. New project messages keep follow-ups between groups of steps after a restart.
- **Right-click** a chat, project, folder or account for its actions. Copy a message, code block or selection. In the message field you can cut, copy, paste and select all.
- **Delete** a chat or project from its menu. After confirmation Pult removes the local history, including archived chats in a deleted project. Local files and accounts are preserved. Archive a chat to hide it temporarily.
- **Chat folders** are created with the folder-plus icon next to a project. Use **… → Move** to choose an existing folder or create one. Deleting a folder keeps its chats in the project.
- **Working folders** can be connected when you create a project or later with **Folder** above the chat. The default agent permissions apply when linking a folder. Choose a folder without secrets. The selected account's model receives the contents of files it reads. [Scope of file access](desktop/README.md#рабочая-папка-на-компьютере).
- **Recent** shows up to 15 conversations across projects. Pinned chats have their own list. Use **…** to rename, pin or archive a chat. Find the archive at the bottom of the sidebar.
- **Model and reasoning effort** are saved per chat. A new chat inherits the last manual choice. Opening an older chat preserves that default. Codex CLI supplies the available options.
- **Replies** stream into the chat with LaTeX formulas, tables, task lists and code blocks. Copy the full reply or a single block.
- **Attachments** can be pasted into the message field with Ctrl+V or ⌘V, dropped onto the chat or selected with the paperclip. Preview or remove files before sending. Each message accepts up to six images, UTF-8 files, PDFs with selectable text or DOCX documents. Pult extracts document text locally and sends it and the images to the selected account. Attaching a file gives no access to its folder.
- **Long replies** can run past ten minutes. Pult stops waiting after ten minutes without activity on the current turn. Click **Review interrupted request** below the last incomplete reply. Check the recipient, question and partial answer, then send your next message manually.
- **Follow-ups** go to the running turn. Project chats support files and local Codex chats accept text. New actions appear below your follow-up in the live feed. If Codex does not confirm delivery, check the chat before resending the draft.
- **Image viewer** supports zoom and pan. Use the buttons or ← and → to browse images in an agent reply or its steps. The local database and backups can contain a JPEG preview up to 512 KiB per image. Earlier attachments open at thumbnail resolution.
- **Accounts** shows model availability, quota charts for 24 hours or seven days, and eligible alternatives. Confirm the selected recipient.
- **Progress** shows live Codex updates. Expand an operation to check its status, files and timing when available. Expand **Steps** after completion. The duration and token count, when available, appear beside the model. The total includes input context.

| Reasoning effort | Account models |
| :---: | :---: |
| [![Reasoning slider set to High for GPT-5.4](test/previews/pult-reasoning.png)](test/previews/pult-reasoning.png) | [![Models available for the selected account](test/previews/pult-models.png)](test/previews/pult-models.png) |

| Action | Windows and Linux | macOS |
| --- | --- | --- |
| Open chat or accounts | `Ctrl + 1` / `Ctrl + 2` | `⌘ + 1` / `⌘ + 2` |
| Close a menu or stop a reply in the message field | `Esc` | `Esc` |
| New chat | `Ctrl + N` | `⌘ + N` |
| Find a chat or project | `Ctrl + K` | `⌘ + K` |
| Send | `Enter` | `Return` |
| Insert a line break | `Shift + Enter` | `Shift + Return` |

## Continue a conversation on another account

Suppose you've discussed a range of names and want the second account to see only the shortlist.

1. In **Accounts**, select **Add profile**. Name it, then choose **Continue → Sign in with ChatGPT**. Check the account in the browser. Pult gives each additional profile a separate `CODEX_HOME` directory.
2. Click **Open chat** in the setup wizard or select the recipient above the conversation. Pult suggests completed exchanges since that account's last reply in the current chat.
3. Keep the relevant messages or replace the preview with your shortlist. Optionally add the project note. A new session defaults to the full text of all completed exchanges, up to 512,000 UTF-16 units.
4. Choose **Switch with context**. The conversation shows the account change. Click **Shared context** to review or edit the attachment. It goes to the recipient with your next message.

Each account has a separate session in each chat. **Go back** resumes the previous account's session. Open **+** beside the message field to choose context at any time. Confirming a switch moves your active draft and attachments to the new recipient. If they already had a draft, you can still open that text. Check the attachments before sending.

To continue a local Codex chat with the same or another account, load the earlier messages you need and choose **Continue in Pult**. Pick a project and recipient. Review the text in a new chat before sending your next question. The original thread and its files stay in Codex.

Open **Session history by account** to check previous transfers. You can shorten a selection to 24,000 characters locally without a separate Codex request. The preview shows estimated input tokens and counts of shortened and omitted exchanges. After a successful reply, Pult marks complete exchanges and excerpts shared with that session. Manual edits are left unmarked. When Codex reports the context window size, the meter shows how much the last model request used.

## Project context

The **Task card** in the chat header stores the goal, decisions and next step. The **Project note** is available in all chats in the project. Use **+** to choose what to attach to your next message. Disable context sharing for individual profiles under **Access**.

In the project note, connect a local Git repository root to check the working tree. Include the branch, commit and number of changes only when you choose to. If the working tree changes after approval, Pult keeps your question and asks you to review the attachment again. [Details and limitations](desktop/README.md#контекст-и-рабочая-копия).

## Quick access and settings

- **Ctrl+K** on Windows or **⌘K** on macOS searches chats and eligible profiles in the current project. Type a name, use the arrows and press Enter. Pult shows the recipient and context options before switching profiles.
- Use the tray menu to hide the window, start a chat, open accounts or refresh limits. Requests continue while the window is hidden.
- Open **Settings** at the bottom of the sidebar or press **Ctrl+,** or **⌘,**. Hide account email addresses and configure in-app reminders for quota and subscription dates.

## Appearance

Open **Settings → Customization**. Each of the nine themes has four variants. Select a theme to see its variants just below that row. **Omarchy** starts in black and white. Choose **Classic** for the original green pixels.

Standard, Codex and Claude Code use preset colors. In the other six themes, you can change the accent for each variant. Turn off **Match accent** to pick a separate background color.

Turn on **Winter mode** for falling snow. Move the pointer through the flakes to scatter them. Power saver and your device’s reduced motion setting both pause the snow.

Select **Create theme** to change colors, fonts, chat width, corner radii, opacity, backgrounds and reply animations. Use an image, GIF or video and [transfer settings as JSON](desktop/README.md#свои-темы). Your media stays on this device. **Power saver** pauses background motion and disables the shader and letter effects.

Expand the preview to see how changes will look before saving. To reset a single setting, choose **Base theme** or **As opened** and click the reset arrow beside that setting.

| Theme picker | Theme editor |
| :---: | :---: |
| [![Nine themes with four variants expanded for Standard](test/previews/pult-themes.png)](test/previews/pult-themes.png) | [![Live preview of the Lagoon variant and controls for reply animations](test/previews/pult-letters.png)](test/previews/pult-letters.png) |

### Built-in themes

The selected theme applies to every project on this device. On first launch, choose a theme. Codex is preselected. Existing theme choices are preserved. Import examples include [Twilight](desktop/themes/twilight.json) and [Paper](desktop/themes/paper.json).

| Standard · Jade | Codex · Dark | Claude Code · Cream |
| :---: | :---: | :---: |
| [![Dark chat with mint accents and shared project tabs](test/previews/pult-standard.png)](test/previews/pult-standard.png) | [![Dark gray chat with a white accent](test/previews/pult-codex.png)](test/previews/pult-codex.png) | [![Cream background with serif replies](test/previews/pult-claude.png)](test/previews/pult-claude.png) |

| Omarchy · Classic | Lucid · Olive | Text · Amber |
| :---: | :---: | :---: |
| [![New chat with a green pixel art logo](test/previews/pult-omarchy.png)](test/previews/pult-omarchy.png) | [![Translucent panels on an olive background](test/previews/pult-lucid.png)](test/previews/pult-lucid.png) | [![Monospaced chat with an amber prompt](test/previews/pult-text.png)](test/previews/pult-text.png) |

| Graphite · Steel | Sand · Dune | Harbor · Bay |
| :---: | :---: | :---: |
| [![Rounded panels over a woven graphite pattern](test/previews/pult-graphite.png)](test/previews/pult-graphite.png) | [![Light chat with a mountain backdrop](test/previews/pult-sand.png)](test/previews/pult-sand.png) | [![Blue chat panels over mountain silhouettes](test/previews/pult-harbor.png)](test/previews/pult-harbor.png) |

Codex CLI handles replies in every theme. Choosing the Claude Code theme leaves the model unchanged. Claude API is available separately in the verification assistant.

Drag the sidebar's right edge to resize it. Double-click to reset. Pult remembers the width after restart.

## Accounts, limits and data

- **In pool** enables or pauses a profile across projects. **Access** limits which profiles can use one project. A pinned account stays pinned after restart.
- **Accounts → Quota history** lists up to 20 recent events for each active profile. Pult tracks each window separately. Sending resumes once the CLI confirms all limits allow it.
- Pult shows the remaining quota and reset times reported by Codex. When 100% is available and the reset is a full window away, **Full quota** replaces the provisional countdown. Enter the subscription renewal or end date manually to see the days remaining.
- A regular request stops at the quota limit. An optional night pool can pass the task text, follow-ups, partial replies and visible steps to the next selected account. Attachments and other chat history stay behind. Pult does not switch automatically to API billing.
- Chat history, shared excerpts and notes are stored locally in unencrypted SQLite. Codex receives your message and selected context when you send. Keep the database and profile folders private.
- Projects organize chats. File access requires a working folder. Connecting Git for local checks alone grants no editing permissions.

## Run from source

Use Node.js 22.13 or later in the 22.x series, stable Rust and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/). You can install Codex CLI from Pult when connecting your first account.

```sh
git clone https://github.com/mote4ka/Pult.git
cd Pult/desktop
npm ci
npm run dev
```

The interface uses React and TypeScript. The Rust core manages CLI processes, checks profile access and stores history in SQLite. Run these commands from `desktop/`.

```sh
npm run check
npm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run build
```

In `desktop/`, `npm run build` produces an executable without an installer. On **Windows x64**, install Python 3 and the desktop dependencies first. Run the following command **at the repository root** to test the app and build the installer.

```sh
npm run build
```

The [local build script](desktop/scripts/build-local.mjs) prints the installer path and SHA-256. Installation is a separate step. [Checks and logs](docs/TESTING.md) · [GitHub Actions build modes](desktop/README.md#сборки)

## Documentation

The detailed guides are in Russian.

- [Documentation index](docs/README.md)
- [Desktop guide, storage and import](desktop/README.md)
- [Use cases](docs/PRODUCT.md) and [roadmap](docs/ROADMAP.md)
- [Architecture](docs/ARCHITECTURE.md) and [technology stack](docs/STACK.md)
- [Providers, subscriptions and privacy](docs/PROVIDERS.md)
- [Provider evaluation for Desktop 0.7.0 (historical)](docs/PROVIDER-AUDIT.md)
- [Testing and releases](docs/TESTING.md)

### Browser prototype 0.1.0

Run `npm start` at the repository root to launch the early prototype with a separate database. See the [startup and account switching guide](docs/PROTOTYPE-GUIDE.md) and [local API](docs/PROTOTYPE.md).
