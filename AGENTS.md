# Agent Setup Contract (`gbx-collab`)

If a user asked you (Antigravity, Claude Code, Codex, Cursor, or another coding agent) to install and configure `gbx-collab` on their machine, follow these steps in order.

## 1. Prerequisites & Ask Before Expanding Scope

Check what is present on the machine:
- Python 3.11+ (`python3 --version`)
- Antigravity CLI (`agy --version`) if auto-executing `to: agy` tickets on this host
- Upstream [GemBridge](https://github.com/mingzi206-gh/GemBridge) (`uvx gembridge` or `gembridge`) to expose `~/Gemini_Workspace` to Gemini Web/Mobile via Custom MCP

Ask the user before doing either of these:
1. **Whether they want `gbx-collab.service` (`systemd --user`) enabled automatically** (or prefer running `gbx collab daemon` manually).
2. **Which host folders (if any) to expose read-only** via `gbx collab allow-read <dirs...>`. Never add `~`, `/`, `/etc`, `~/.ssh`, `~/.gemini`, `~/.claude`, or `~/.codex`.

## 2. Install & Verify

Run from the root of this repository:

```bash
chmod +x install.sh
./install.sh
```

Or with the background watcher enabled on Linux `systemd --user`:

```bash
./install.sh --service
```

Run the built-in test suites (pure stdlib, no external network or real `agy` calls):

```bash
python3 gbx/test_gbx.py
python3 gbx/test_collab.py
gbx collab --help
gbx collab config
```

All tests and commands must exit with code `0`.

## 3. Connect Upstream GemBridge

Point GemBridge at `~/Gemini_Workspace` (the shared root that `gbx collab` monitors):

```bash
uvx gembridge up --workspace "$HOME/Gemini_Workspace"
```

- Or if running GemBridge inside an isolated Docker container (as described in upstream GemBridge docs), bind-mount `"$HOME/Gemini_Workspace:/workspace"` with matching host UID/GID or group ACL (`0770`/`0660`) so both the container and host `gbx collab` can read and write `.collab/` files.
- Follow upstream GemBridge's pairing instructions (`gembridge pair`) to connect Gemini Web/Mobile via Custom MCP. **Never** print or copy `TASK_GATEWAY_TOKEN` into chat logs, and **never** add browser automation or cookie-scraping scripts for Gemini Web.

## 4. Chrome Dual-Pane Side Panel

Instruct the user to load the unpacked Chrome extension manually:
1. Ensure `gbx collab daemon` (or `gbx-collab.service`) is running on `127.0.0.1:18789`.
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `<repo>/gbx/chrome-ext`.
3. Open Gemini Web (`https://gemini.google.com`) and click the extension icon to open the right-hand live AGY monitor.
4. Instruct the user to run `gbx collab ui-token` privately in their terminal and paste the token into the Side Panel unlock bar once (**never** echo the token into chat logs).

## 5. Optional Host Read-Only References

If the user specifies legacy code or notes folders to share read-only with `agy`:

```bash
gbx collab allow-read /path/to/legacy-repo /path/to/notes
```

Verify with `gbx collab config`.
