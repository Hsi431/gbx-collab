---
name: gembridge-collab
description: Collaborate and hand off tasks between Antigravity (agy) and Gemini Web/Mobile via ~/Gemini_Workspace/<project>/.collab/ and `gbx collab`. Use when asked to delegate work to Gemini Web, pick up Gemini tickets, check collab status, or run the host collab watcher.
---

# GemBridge Collab (`agy` <-> Gemini Web/Mobile)

Both `agy` (on the host) and Gemini Web/Mobile (connected via [GemBridge](https://github.com/mingzi206-gh/GemBridge)) share `~/Gemini_Workspace` (`/workspace` when containerized). Coordination happens through plain files under `<project>/.collab/` and the `gbx collab` CLI.

## Protocol & Paths

- Shared workspace: `~/Gemini_Workspace/<project>/`
- Protocol doc readable by Gemini: `~/Gemini_Workspace/COLLAB_PROTOCOL.md`
- Per-project collab directory:
  - `.collab/requests/<id>.md`: YAML frontmatter (`id`, `from`, `to`, `mode`, optional `scope`, `session`) + task body.
  - `.collab/status/<id>.json`: atomic claim & final state (`running`, `done`, `denied`, `failed`, `rejected`).
  - `.collab/responses/<id>.md`: response summary, changed files, and output.
  - `.collab/logs/<id>.jsonl`: per-ticket tool step log.
  - `.collab/session.json`: sticky `conversation_id` for `--resume`.
  - `.collab/HANDOFF.md`: shared progress handoff file.

## Common Commands

- Initialize a project's `.collab/` directory:
  ```bash
  gbx collab init <project>
  ```
- Submit a ticket from `agy` to Gemini Web/Mobile (prints or copies prompt hint):
  ```bash
  gbx collab submit <project> --to gemini --mode work "Task description" --copy
  ```
- Check ticket statuses:
  ```bash
  gbx collab status <project>
  ```
- Process pending `to: agy` tickets once / continuously:
  ```bash
  gbx collab run-once
  gbx collab daemon --max-mode work --max-per-hour 20
  ```
- Manage host-side read-only reference directories, live monitor, and session attach:
  ```bash
  gbx collab allow-read ~/path/to/legacy-repo ~/path/to/notes
  gbx collab watch [project]
  gbx collab attach <project>
  gbx collab reset-session <project>
  ```
- Emergency pause / resume:
  ```bash
  gbx collab pause
  gbx collab resume
  ```
- Chrome Dual-Pane Side Panel: load `<repo>/gbx/chrome-ext` in `chrome://extensions` (Developer mode -> Load unpacked) while `gbx collab daemon` runs on `127.0.0.1:18789`.

## Rules for `agy`

1. Before starting or handing off work in a `~/Gemini_Workspace` project, read `.collab/HANDOFF.md` if present, and update it before finishing.
2. When `gbx collab` runs `agy` automatically, `agy` is jailed with `--sandbox`, `--disable-slash-commands`, and strict project-scoped `--settings`. Keep all edits strictly inside that project directory.
3. Never write secrets, tokens, or credentials into `.collab/` files.
