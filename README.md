# Pult

**English** · [Русский](README.ru.md) · [简体中文](README.zh-CN.md)

Pult is a desktop app for using multiple Codex accounts in one window. Organize chats by project, choose a model for each conversation and decide exactly which messages to share when you switch accounts.

**Desktop 0.32.0 · Apple Silicon beta** · [Mac installation guide](desktop/README.md#обновление-на-mac) · [Download for Windows, Apple Silicon and Fedora](https://github.com/mote4ka/Pult/releases/latest) · [Builds](https://github.com/mote4ka/Pult/actions/workflows/desktop.yml?query=branch%3Aintegration%2Fpult-031) · [Desktop guide in Russian](desktop/README.md) · [Roadmap in Russian](docs/ROADMAP.md)

Project chats show connection progress and save partial replies locally. Independent Codex subagents can use separate accounts and models. Review text before passing a result or resuming an interrupted task with another account.

![Pult with projects and recent chats on the left, and the active conversation, quota and model picker on the right](test/previews/pult-standard.png)

## Install on Windows, macOS or Fedora

1. Open the [latest build](https://github.com/mote4ka/Pult/releases/latest). For **Windows x64**, download the installer (`Pult-Setup.exe`) or the portable app (`Pult.exe`). For **macOS and Fedora**, follow the link in the release notes to the latest cross-platform build. On Apple Silicon, unzip `Pult-macOS.zip` and move `Pult.app` to Applications. The beta has not been notarized by Apple. On Fedora 44 x86_64, download the RPM and expand the Fedora installation instructions. Checksums are linked in the release notes.
2. Open **Accounts → How to connect**. If Pult can't find [Codex CLI](https://github.com/openai/codex#installation), click **Install Codex CLI now**. Pult downloads and verifies the client for all profiles. Click **Sign in with ChatGPT**. To use another browser or browser profile, click **Copy link** and open the link on this computer. Pult waits up to 10 minutes for confirmation.
3. Check the email address, workspace and available quota in **Accounts**. The first profile uses your existing Codex CLI sign-in.
4. Click **New chat**. Click the model beside the send arrow to adjust reasoning with the slider. Click the model name in the popover to switch models. **Settings → General** lets you restore the classic selector.

In **0.26.0**, connect a working folder and open **Workspace** to browse source files, compare changes against HEAD, commit selected files and push the current branch to origin with confirmation. Use **Split view** to open two chats in one project.

**Settings → General → Background agents** lets you run one to four project tasks at a time. Reopen Pult to follow the live reply, send a follow-up or respond to a permission request within three minutes. Enable completion notifications separately.

**Settings → Updates** includes release notes and an option to wait for active tasks. Keep the app open while waiting. Windows x64 supports trusted local builds without publisher verification and can offer to restore the previous EXE if startup fails.

In **Accounts**, explore monthly token usage by day and account, then review usage statistics, quota history and forecasts. Expand model availability when needed.

Drag a project chat tab to either side of a pane to open another column. Drop it into the center to move it to that pane. Pult remembers the layout per project.

**Language** follows your operating system by default. In **Settings → General → Language**, choose English, Russian or Simplified Chinese, or restore **System default**. Unsupported system languages use English. The setting is saved on this device. Changing it keeps your chat, drafts and project names intact.

When upgrading from 0.4.0, Pult moves each project's conversation into its first chat and keeps the session links. Version 0.6.0 changes the database schema. Before opening the new version, quit Pult and copy the [local database](desktop/README.md#локальные-данные-и-импорт) if you might need to roll back.

### Update Pult

Since 0.11.0, open **Settings → Updates**. Pult checks GitHub at startup and every six hours. You can turn off background checks or select **Check now**. Click **Install** to download the update. Pult verifies the signature, backs up your data and restarts. Finish running tasks and save your drafts first. For older versions, install a recent build manually once.

Since 0.9.0, use **Settings → Backups → Create backup**. On older versions, quit Pult and copy the database folder. Keep your local data if you uninstall the app. [Recovery instructions](desktop/README.md#обновление-и-восстановление).

## Agent permissions

Click the shield above the chat to filter project rules and review changes before saving. Expand **File edits** in a reply to inspect direct text edits made with Pult tools. Previews are available for the latest 64 edits until you quit.

Open **Settings → Agent permissions** to choose Restricted, Normal or Full access. Set defaults or override them per linked folder. Normal asks for approval in chat before launching programs. Programs run with your system privileges and can access files outside the project. Only grant automatic execution to trusted projects and accounts.

## Chats and models

While Codex is working in a project chat, press **Enter** to send a follow-up now. Choose **Add to queue** or press **Ctrl+Enter** (**⌘+Enter** on macOS) to send a separate request after the current one succeeds. You can edit, reorder, pause or remove queued messages. Saved text queues reopen paused. Messages with files stay in memory only.

**Run after tasks** waits for selected tasks in other chats in the project to succeed. Use **Scheduled tasks** for one-time, daily or weekly runs while Pult is open. The **Codex subagents** toggle remembers your choice for each chat and account. Follow agents in the floating circles on the right. All subagents use the selected account and consume additional quota.

Expand **Local Codex chats** in the sidebar to search this computer’s history. The section starts collapsed. Open a recent chat to reply in the original thread through the default local Codex login. Archived chats are read-only. Project accounts and files stay separate.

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
- **Image viewer** supports zoom and pan. The local database and backups can contain a JPEG preview up to 512 KiB per image. Earlier attachments open at thumbnail resolution.
- **Accounts** shows model availability, quota charts for 24 hours or seven days, and eligible alternatives. You confirm each account switch.
- **Progress** shows live Codex updates. Expand an operation to check its status, files and timing when available. Expand **Steps** after completion. The duration and token count, when available, appear beside the model. The total includes input context.

<details>
<summary>View the model picker</summary>

![Available models and reasoning effort for the selected account](test/previews/pult-models.png)

</details>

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

Each account has a separate session in each chat. **Go back** resumes the previous account's session. Open **+** beside the message field to choose context at any time. Pult shows a saved draft only in its original chat with the same profile and sign-in.

To switch accounts in a local Codex chat, load the earlier messages you need and choose **Continue in Pult**. Pick a project and recipient. Review the text in a new chat before sending your next question. The original thread and its files stay in Codex.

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

| Omarchy | Lucid | Reply effects |
| :---: | :---: | :---: |
| [![Pixel art in a new chat](test/previews/pult-omarchy.png)](test/previews/pult-omarchy.png) | [![Translucent chat panels](test/previews/pult-lucid.png)](test/previews/pult-lucid.png) | [![Animation controls in the theme editor](test/previews/pult-letters.png)](test/previews/pult-letters.png) |

Drag the sidebar's right edge to resize it. Double-click to reset. Pult remembers the width after restart.

[Preview the theme picker](test/previews/pult-themes.png). The selection applies to every project on this device. On first launch, choose a theme. Codex is preselected. Existing theme choices are preserved. Import examples include [Twilight](desktop/themes/twilight.json) and [Paper](desktop/themes/paper.json).

| Standard | Codex | Claude Code |
| :---: | :---: | :---: |
| [![Graphite with a green accent](test/previews/pult-standard.png)](test/previews/pult-standard.png) | [![Dark Codex theme](test/previews/pult-codex.png)](test/previews/pult-codex.png) | [![Warm dark theme inspired by Claude Desktop](test/previews/pult-claude.png)](test/previews/pult-claude.png) |

Codex CLI handles replies in every theme. Claude Code is a visual theme only. Screenshots show the Russian interface with sample conversations and a demo address.

## Accounts, limits and data

- **In pool** enables or pauses a profile across projects. **Access** limits which profiles can use one project. A pinned account stays pinned after restart.
- **Accounts → Quota history** lists up to 20 recent events for each active profile. Pult tracks each window separately. Sending resumes once the CLI confirms all limits allow it.
- Pult shows the remaining quota and reset times reported by Codex. When 100% is available and the reset is a full window away, **Full quota** replaces the provisional countdown. Enter the subscription renewal or end date manually to see the days remaining.
- Pult uses ChatGPT sign-in. At the limit, sending stops. Pult never switches automatically to an API key or another account. Check paid overage settings with your provider.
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

Each push to `main` runs [GitHub Actions](.github/workflows/desktop.yml) to build, verify and publish the Windows x64 installer and portable EXE to [Latest](https://github.com/mote4ka/Pult/releases/latest). For Fedora 44 and Apple Silicon, follow the link to the latest cross-platform release in the beta notes.

For a three-platform **Beta Release**, put `Pult-Release: all` on its own line at the end of the last commit message before pushing to `main`. You can also select **Desktop → Run workflow → Beta Release** on [main](https://github.com/mote4ka/Pult/actions/workflows/desktop.yml) or push a `vX.Y.Z-beta.N` tag. A stable `vX.Y.Z` tag prepares a draft **Release** for all platforms. [Versions, update channels and RPM installation](desktop/README.md#сборки).

## Documentation

The detailed guides are in Russian.

- [Desktop guide, storage and import](desktop/README.md)
- [Use cases](docs/PRODUCT.md) and [roadmap](docs/ROADMAP.md)
- [Architecture](docs/ARCHITECTURE.md) and [technology stack](docs/STACK.md)
- [Providers, subscriptions and privacy](docs/PROVIDERS.md)
- [Provider evaluation for Desktop 0.7.0 (historical)](docs/PROVIDER-AUDIT.md)
- [Testing and releases](docs/TESTING.md)

### Browser prototype 0.1.0

Run `npm start` at the repository root to launch the early prototype with a separate database. See the [startup and account switching guide](docs/PROTOTYPE-GUIDE.md) and [local API](docs/PROTOTYPE.md).
