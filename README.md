# gbx-collab

**File-based bidirectional collaboration bridge + Chrome Side Panel monitor between Gemini Web/Mobile and local Antigravity (`agy`).**

Built as a standalone companion for [GemBridge](https://github.com/mingzi206-gh/GemBridge) (`mingzi206-gh/GemBridge`). While GemBridge connects Gemini Web/Mobile to your local workspace via Google's official Custom MCP (HTTPS + OAuth 2.1), `gbx-collab` turns that shared `~/Gemini_Workspace` folder into a live multi-agent collaboration bus with a Chrome dual-pane UI.

```
Gemini Web / Mobile  ──(Official Custom MCP + OAuth 2.1)──▶  GemBridge
        ▲                                                        │
        │  Chrome Side Panel (127.0.0.1:18789 SSE)               ▼
        │  shows live AGY steps, logs, attach cmd       ~/Gemini_Workspace/<project>/.collab/
        │                                                        │
   Human (you)  ◀─────── gbx collab daemon (sandboxed) ──────────┘
                         runs: agy --sandbox --resume <cid>
```

## Key Features

- **Zero Browser Automation / Zero Cookie Access**: The Chrome MV3 Side Panel (`gbx/chrome-ext/`) never injects scripts into Gemini Web, never reads Google cookies, and talks only to `127.0.0.1:18789` with strict `Host`/`Origin` checks and a local Bearer token (`gbx collab ui-token`).
- **Gemini → AGY Automatic Execution**: When Gemini Web or the Gemini Mobile App writes a ticket to `<project>/.collab/requests/<id>.md` (`to: agy`), `gbx collab daemon` atomically claims it, streams `agy` execution, and writes `<project>/.collab/status/<id>.json` and `responses/<id>.md` back for Gemini to read. (For non-atomic writers, prefer writing `.tmp` and renaming; malformed files younger than 5s are retried on the next poll.)
- **1-Click Read-Only Approvals & Folder Picker**: Denied external reads, `request_read:` frontmatter, or `REQUEST_READ:` replies surface an approval card + Chrome notification in the Side Panel, alongside a clickable host-folder checkbox picker.
- **Sticky Project Sessions (`--resume`)**: Saves each project's `conversation_id` in `.collab/session.json` so consecutive tickets automatically continue the same `agy` context (`session: continue` by default, with automatic fresh-session fallback if a saved ID expires).
- **Live Streaming & Terminal Attach**: View tool calls in real time in the Chrome Side Panel (`Last-Event-ID` SSE) or terminal (`gbx collab watch`), and jump directly into the exact interactive `agy` session with `gbx collab attach <project>`.
- **Host-Controlled Read-Only Reference Dirs**: Grant `agy` read-only access to legacy repos or notes outside `~/Gemini_Workspace` via `gbx collab allow-read <paths...>` or the Side Panel picker (stored in `~/.local/share/gbx/collab-config.json`, unreachable from inside a GemBridge container).
- **Defense-in-Depth Sandboxing & Honest Threat Model**:
  - Wraps `agy --sandbox --disable-slash-commands` in a whitelist `bwrap` namespace (`--unshare-pid`, `--unshare-ipc`, `--unshare-uts`, `--die-with-parent`, `--ro-bind / /`, `--tmpfs /tmp`, `--tmpfs /run` while re-binding `/etc/resolv.conf`'s DNS dir, `--tmpfs $HOME`) plus an explicit environment variable allowlist (stripping `DBUS_*`, `SSH_AUTH_SOCK`, `GPG_*`, `*_TOKEN`, `*_KEY`, `TMUX`). Only read-only toolchains (e.g. `.cargo/bin`, not `.cargo` credentials), the resolved `agy` directory, `~/.gemini/antigravity-cli` session state, the active project directory (read-only in `ask`/`review`, read-write in `work`), and approved `read_dirs` (with sibling `.collab/` masked via `--tmpfs` + `read_file` deny) are mounted. Project `.collab/` and `.git/` (dir or worktree file) are always read-only (workers are instructed not to run `git add`/`git commit`).
  - **Fail-closed without `bwrap`**: If unprivileged user namespaces are unavailable, `work` tickets are rejected by default and a prominent banner appears in the Side Panel unless `--allow-unsandboxed-work` is explicitly passed; runtime `bwrap` failures never silently downgrade.
  - **Zero host `git` calls**: Workspace change detection walks the file tree in pure Python using fast `(size, mtime_ns)` pre-checks and streaming hashes—immune to `.git/config` / `.gitattributes` / filter injection.
  - **Honest host-CLI boundaries**: `agy` requires network access to model APIs (so `DENY_CMDS` entries like `curl`/`wget` are lightweight guardrails, not network isolation) and requires write access to `~/.gemini/antigravity-cli` for runtime/session state. If you need full OS-user isolation, run the worker under a dedicated OS user or a rootless Podman container.
  - **Read-dir whitelist & secret warning**: `validate_allow_read_path` blocks `/tmp`, other users' home directories, hidden dot-paths, and `~/snap`, permits explicit sibling projects without `.collab/`, and pre-scans targets for `.env`/key files before showing approval cards.
  - Wraps ticket bodies in random per-run nonce tags, settles new files before claiming, rejects symlinks, enforces a 32 KiB limit, deduplicates via `O_EXCL`/locked claims, defers rate-limited tickets (`deferred`), blocks `rg --pre` / `git log --output`, and checks `daemon_pid`/`daemon_start_ticks` on recovery.

## Quickstart

### 1. Install `gbx-collab`

```bash
git clone https://github.com/Hsi431/gbx-collab.git ~/gbx-collab
cd ~/gbx-collab
./install.sh --service   # omits --service if you prefer running `gbx collab daemon` manually
gbx collab login         # one-time file-based agy OAuth inside the D-Bus-free bwrap sandbox
```

> Using an AI coding agent? Point your agent at [`AGENTS.md`](AGENTS.md) and it has the full setup & verification contract.

### 2. Start GemBridge on `~/Gemini_Workspace`

Follow [GemBridge](https://github.com/mingzi206-gh/GemBridge) to expose `~/Gemini_Workspace` to Gemini Web/Mobile:

```bash
uvx gembridge up --workspace "$HOME/Gemini_Workspace"
gembridge pair
```

*(If you run GemBridge inside Docker, mount `"$HOME/Gemini_Workspace:/workspace"` with shared read/write group permissions `0770`/`0660`.)*

### 3. Load the Chrome Dual-Pane Side Panel

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `~/gbx-collab/gbx/chrome-ext`.
4. Open Gemini Web (`https://gemini.google.com`) and click the extension icon to open the right-hand AGY monitor.
5. On first launch, run `gbx collab ui-token` in your terminal and paste the token into the unlock bar once.

### 4. Test from Gemini Web or Mobile

In Gemini Web/Mobile (`@GemBridge`), ask Gemini to read `/workspace/COLLAB_PROTOCOL.md` (or `~/Gemini_Workspace/COLLAB_PROTOCOL.md`) and submit a small `mode: ask` ticket to `agy` for a project folder. Watch the steps stream live in the Chrome Side Panel!

## CLI Reference

| Command | Purpose |
| :--- | :--- |
| `gbx collab init <project>` | Initialize `.collab/` directories & `HANDOFF.md` |
| `gbx collab submit <proj> --to gemini "..." --copy` | Create a ticket for Gemini and copy the prompt hint |
| `gbx collab status <project>` | Show ticket statuses in a project |
| `gbx collab daemon` | Run the polling watcher + `127.0.0.1:18789` SSE/UI server |
| `gbx collab run-once [project]` | Process pending `to: agy` tickets once |
| `gbx collab watch [project]` | Tail live AGY tool-call stream in terminal |
| `gbx collab attach <project>` | Resume the latest project `agy` conversation interactively |
| `gbx collab reset-session <project>` | Clear sticky `conversation_id` for a fresh session |
| `gbx collab allow-read <dirs...>` | Grant host-side read-only reference directories |
| `gbx collab revoke-read <dirs...>` | Revoke read-only reference directories |
| `gbx collab allow-cmd <cmds...>` | Add extra allowlisted command prefixes for `work` mode |
| `gbx collab config` | Show host-side collab configuration |
| `gbx collab ui-token [--rotate]` | Print or rotate the local Side Panel Bearer token |
| `gbx collab login [--status]` | Sign in (or check auth) for `agy` inside the D-Bus-free `bwrap` sandbox |
| `gbx collab pause` / `resume` | Emergency kill switch for automatic execution |
| `gbx collab service [--write <path>]` | Print or write `systemd --user` unit file |

Original `gbx` companion commands (`list`, `new`, `chat`, `draft`, `link`, `watch`, `check`, `shell`) are also included in [`gbx/gbx.py`](gbx/gbx.py) for Docker-isolated GemBridge setups.

## Tests

Pure Python stdlib tests (no network calls, uses a mock `agy` binary):

```bash
python3 gbx/test_gbx.py
python3 gbx/test_collab.py
```

## Credits & License

- Built on top of [GemBridge](https://github.com/mingzi206-gh/GemBridge) (MIT).
- See [`docs/AGX_REVIEW.md`](docs/AGX_REVIEW.md) for why `gbx` avoids browser cookie extraction and web UI automation.
- Released under the [MIT License](LICENSE).
