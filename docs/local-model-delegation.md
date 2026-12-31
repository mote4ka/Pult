# GPT/Codex + local workers in Pult (experimental)

Use a project with a linked working folder and an authenticated Codex account. Ollama runs on the same computer, not a remote or hosted Ollama endpoint. Install local models through Ollama yourself; for example:

```sh
ollama pull qwen2.5-coder:7b
ollama pull deepseek-r1:1.5b
ollama list
```

In an ordinary Codex chat, open the model menu → Assistant → **Ollama**.
Select a model explicitly, or use **Auto-select installed model**, which proposes
an installed Qwen/DeepSeek coding model when available. Verify the displayed
selection, turn on **Let Codex delegate text tasks to this local model**, and
enable it for the chat. The standard assistant can still run verification batches.
Auto-selection pins the selected name and installed digest; no silent model substitution.

For example, ask Codex to draft a small function, obtain an independent local
code review, verify the review, and produce a final answer. Codex can call
`project_exec` with virtual program `pult-ask-local`, `cwd: "."`, and one
self-contained text argument. Before each consultation, Pult shows the exact
argument and model in a single-use permission card; approve or decline. The
worker receives only that text. No history, private memory, skills, files,
attachments, tools, shell commands, model downloads, or cloud API credentials
are added. The model's text is returned to the same Codex turn as untrusted
evidence, not a command or authoritative result. The team/orchestrator and
background mode retain their existing restrictions; this is the ordinary
foreground Codex assistant path.

Limits: at most three consultation attempts per turn, 8 KiB of visible text per
request, 120 seconds for inference, existing local GGUF/digest checks. Network
denial still blocks the call. Declining, cancelling, losing the service, changing
model weights, or receiving a malformed response does not trigger a cloud
fallback. The normal Stop control cancels the parent and drops its outstanding
local HTTP request. The local provider and operation status appear among the
turn actions; usage is tracked separately from Codex in saved token details.
The leader's normal answer is saved in the chat. To preserve useful worker
findings, ask Codex to include them in the answer.

The Ollama inference itself does not use a paid API. Codex still uses its own
account allowance; this is not a way to bypass that allowance, and a regular
ChatGPT website session cannot directly access your local Ollama service.

## Acceptance checks

- Old Ollama assistant settings keep consultations disabled.
- Select Qwen or DeepSeek, opt in, and verify the main Codex model does not change.
- Auto-select proposes only an installed model and pins its digest.
- Reject a consultation, then confirm there was no call to Ollama.
- Approve one consultation and inspect the provider status and same-chat response.
- Stop during permission or inference; no automatic retry or cloud fallback.
- Shut down Ollama or remove the pinned model; see an explicit error.
- Reopen the project and check saved reply/usage. Repeat with the second model.
- Optional native test with both local model families:
  `cargo test --locked --manifest-path desktop/src-tauri/Cargo.toml local_consultation_reaches_both_model_families -- --ignored`.

Do not confuse mocked unit tests or a web build with a live authenticated
Codex/Ollama acceptance test on the user's Mac/Fedora.
