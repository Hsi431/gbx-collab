#!/usr/bin/env python3
"""Loopback-only HTTP + SSE monitor server for gbx collab Chrome Side Panel."""
from __future__ import annotations

from datetime import datetime, timezone
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
from pathlib import Path
import threading
import time
from urllib.parse import parse_qs, urlparse


def _load_collab():
    mod_path = Path(__file__).resolve().parent / "collab.py"
    spec = importlib.util.spec_from_file_location("gbx_collab", mod_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"無法載入 collab 模組: {mod_path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


collab = _load_collab()
EXT_DIR = Path(__file__).resolve().parent / "chrome-ext"
MAX_BODY_BYTES = 65536
MAX_THREAD_ITEMS = 60
UNBOUND = "__unbound__"
_RESP_MARKER = "\n## 回覆內容\n"


class CollabHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(
        self,
        server_address,
        handler_cls,
        *,
        root: Path,
        state_dir: Path,
        browse_base: Path | None = None,
        ui_token: str | None = None,
        allow_unsandboxed_work: bool = False,
    ):
        self.root = root
        self.state_dir = state_dir
        self.browse_base = browse_base
        self.allow_unsandboxed_work = allow_unsandboxed_work
        self.discovered_models: dict = {"models": [], "default_model": ""}
        self.ui_token = ui_token if ui_token is not None else collab.ensure_ui_token(state_dir)
        super().__init__(server_address, handler_cls)


def _read_steps(collab_dir: Path, ticket_id: str) -> list[dict]:
    log_path = collab_dir / "logs" / f"{ticket_id}.jsonl"
    if not log_path.is_file() or log_path.is_symlink():
        return []
    raw: list[dict] = []
    for line in log_path.read_text(encoding="utf-8", errors="replace").splitlines()[-600:]:
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict):
            raw.append(obj)
    return collab.dedupe_steps(raw)[-200:]


def _safe_read(path: Path, limit: int = 262144) -> str:
    if not path.is_file() or path.is_symlink():
        return ""
    try:
        return path.read_text(encoding="utf-8", errors="replace")[:limit]
    except OSError:
        return ""


def _mtime_iso(path: Path) -> str:
    try:
        return datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except OSError:
        return ""


def _row_time(cdir: Path, row: dict) -> str:
    return str(row.get("started_at") or row.get("finished_at") or _mtime_iso(cdir / "requests" / f"{row['id']}.md"))


def _row_cid(row: dict) -> str:
    cid = row.get("conversation_id")
    return cid if isinstance(cid, str) and collab.VALID_CID.fullmatch(cid) else ""


def _request_body(cdir: Path, tid: str) -> str:
    req_f = cdir / "requests" / f"{tid}.md"
    try:
        return collab.parse_ticket(req_f)["body"]
    except (OSError, ValueError):
        return _safe_read(req_f, 8192)


def _response_body(cdir: Path, row: dict) -> str:
    txt = row.get("response_text")
    if isinstance(txt, str) and txt:
        return txt
    raw = _safe_read(cdir / "responses" / f"{row['id']}.md")
    idx = raw.find(_RESP_MARKER)
    if idx >= 0:
        return raw[idx + len(_RESP_MARKER):].strip()
    return raw.strip()


def _title(text: str) -> str:
    for line in (text or "").splitlines():
        t = line.strip().lstrip("#>*- ").strip()
        if t:
            return t[:60]
    return ""


def summarize_conversations(proj: Path, rows: list[dict]) -> tuple[list[dict], int]:
    cdir = proj / ".collab"
    convs: dict[str, dict] = {}
    unbound = 0
    for row in rows:
        cid = _row_cid(row)
        if not cid:
            unbound += 1
            continue
        at = _row_time(cdir, row)
        c = convs.get(cid)
        if c is None:
            c = convs[cid] = {"cid": cid, "count": 0, "first_at": at, "last_at": at, "_first_id": row["id"]}
        c["count"] += 1
        if at and (not c["first_at"] or at < c["first_at"]):
            c["first_at"] = at
            c["_first_id"] = row["id"]
        if at > c["last_at"]:
            c["last_at"] = at
    out = sorted(convs.values(), key=lambda c: c["last_at"], reverse=True)[:20]
    for c in out:
        c["title"] = _title(_request_body(cdir, c.pop("_first_id")))
    return out, unbound


def _thread_item(cdir: Path, row: dict) -> dict:
    tid = str(row["id"])
    state = str(row.get("state") or "pending")
    to = str(row.get("to") or "-")
    denied = row.get("denied_actions") if isinstance(row.get("denied_actions"), list) else []
    changed = row.get("changed_files") if isinstance(row.get("changed_files"), list) else []
    has_answer = state not in ("pending", "running", "deferred", "awaiting_approval") or to == "gemini"
    return {
        "id": tid,
        "from": str(row.get("from") or "-"),
        "to": to,
        "mode": str(row.get("mode") or "-"),
        "state": state,
        "at": _row_time(cdir, row),
        "started_at": row.get("started_at"),
        "finished_at": row.get("finished_at"),
        "request_body": _request_body(cdir, tid)[:32768],
        "response_body": _response_body(cdir, row) if has_answer else "",
        "steps": _read_steps(cdir, tid),
        "usage": row.get("usage") if isinstance(row.get("usage"), dict) else None,
        "changed_files": [str(x) for x in changed][:200],
        "denied_count": len(denied),
        "summary": str(row.get("summary") or ""),
        "error": str(row.get("error") or row.get("parse_error") or ""),
        "model": str(row.get("model") or ""),
        "requested_model": str(row.get("requested_model") or ""),
        "conversation_id": _row_cid(row) or None,
    }


def build_thread_payload(proj: Path, cid: str) -> dict:
    """依 conversation_id 串出一條對話。"""
    cdir = proj / ".collab"
    rows = collab.project_status(proj)
    sess = collab.read_project_session(proj)
    current = sess.get("conversation_id") if sess else None
    want_unbound = cid == UNBOUND
    bound = [r for r in rows if cid and not want_unbound and _row_cid(r) == cid]
    thread_start = min((_row_time(cdir, r) for r in bound), default="")
    picked: list[dict] = []
    for row in rows:
        rcid = _row_cid(row)
        if want_unbound:
            keep = not rcid
        elif rcid:
            keep = rcid == cid
        else:
            keep = (not cid or cid == current) and _row_time(cdir, row) >= thread_start
        if keep:
            picked.append(row)
    items = [_thread_item(cdir, r) for r in picked]
    items.sort(key=lambda x: (x["at"], x["id"]))
    return {"project": proj.name, "cid": cid, "current_cid": current, "items": items[-MAX_THREAD_ITEMS:]}


def build_state_payload(
    root: Path,
    state_dir: Path,
    port: int,
    *,
    allow_unsandboxed_work: bool = False,
    discovered_models: dict | None = None,
) -> dict:
    paused = (state_dir / "collab.paused").exists()
    cfg = collab.load_config(state_dir)
    global_dirs = [
        str(p) for p in collab.effective_read_dirs(
            "", {"read_dirs": cfg.get("read_dirs", []), "project_read_dirs": {}}, workspace_root=root,
        )
    ]
    projects: list[dict] = []
    agy_models: list[str] = []
    seen_models: set[str] = set()
    for m in (discovered_models or {}).get("models") or []:
        if isinstance(m, str) and m and m not in seen_models:
            seen_models.add(m)
            agy_models.append(m)
    if root.is_dir() and not root.is_symlink():
        for entry in sorted(root.iterdir()):
            if entry.name.startswith((".", "-")) or entry.is_symlink() or not entry.is_dir():
                continue
            if not collab.VALID_PROJECT.fullmatch(entry.name):
                continue
            tickets = collab.project_status(entry)
            conversations, unbound = summarize_conversations(entry, tickets)
            sess = collab.read_project_session(entry)
            if sess and isinstance(sess.get("model"), str) and sess["model"] and sess["model"] not in seen_models:
                seen_models.add(sess["model"])
                agy_models.append(sess["model"])
            for t in tickets:
                t.pop("response_text", None)
                tm = str(t.get("model") or "")
                if tm and not tm.startswith("codex/") and tm not in seen_models:
                    seen_models.add(tm)
                    agy_models.append(tm)
            def _ticket_sort_key(r: dict):
                st = str(r.get("state") or "")
                prio = 2 if st == "running" else (1 if st in ("pending", "deferred", "awaiting_approval") else 0)
                return (prio, str(r.get("started_at") or ""), float(r.get("mtime") or 0.0), str(r.get("id") or ""))
            tickets.sort(key=_ticket_sort_key, reverse=True)
            tickets = tickets[:30]
            for t in tickets:
                if t.get("state") == "running" and collab.VALID_ID.fullmatch(str(t.get("id", ""))):
                    t["recent_steps"] = _read_steps(entry / ".collab", str(t["id"]))[-12:]
            projects.append({
                "name": entry.name,
                "session": sess,
                "read_dirs": [str(p) for p in collab.effective_read_dirs(entry.name, cfg, workspace_root=root)],
                "global_read_dirs": global_dirs,
                "tickets": tickets,
                "conversations": conversations,
                "unbound_count": unbound,
            })
    return {
        "paused": paused,
        "port": port,
        "root": str(root),
        "isolation": collab.isolation_status(allow_unsandboxed_work=allow_unsandboxed_work),
        "config": cfg,
        "approvals": collab.load_approvals(state_dir),
        "models": {
            "agy": agy_models,
            "agy_default": str((discovered_models or {}).get("default_model") or ""),
            "codex": list(collab.VALID_CODEX_MODELS),
        },
        "projects": projects,
    }


class CollabUIHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        return

    def _port(self) -> int:
        return int(self.server.server_address[1])

    def _allowed_origin(self) -> tuple[bool, str | None]:
        origin = self.headers.get("Origin")
        if not origin:
            return True, None
        p = self._port()
        if origin.startswith("chrome-extension://"):
            allowed_ids = collab.load_config(self.server.state_dir).get("allowed_ext_ids") or []
            if allowed_ids:
                ext_id = origin.removeprefix("chrome-extension://").rstrip("/")
                if ext_id not in allowed_ids:
                    return False, origin
            return True, origin
        if origin in (f"http://127.0.0.1:{p}", f"http://localhost:{p}"):
            return True, origin
        return False, origin

    def _check_security(self) -> str | None:
        host = (self.headers.get("Host") or "").strip().lower()
        p = self._port()
        if host not in (f"127.0.0.1:{p}", f"localhost:{p}"):
            self._send_json(403, {"error": "forbidden host"}, origin=None)
            return None
        ok, origin = self._allowed_origin()
        if not ok:
            self._send_json(403, {"error": "forbidden origin"}, origin=None)
            return None
        return origin or ""

    def _check_auth(self, origin: str, *, allow_query_token: bool = False) -> bool:
        expected = self.server.ui_token
        auth_hdr = (self.headers.get("Authorization") or "").strip()
        candidate = ""
        if auth_hdr.lower().startswith("bearer "):
            candidate = auth_hdr[7:].strip()
        elif allow_query_token:
            qs = parse_qs(urlparse(self.path).query)
            candidate = (qs.get("token") or [""])[0].strip()
        if not candidate or not hmac.compare_digest(candidate, expected):
            self._send_json(401, {"error": "unauthorized"}, origin=origin or None)
            return False
        return True

    def _send_cors(self, origin: str | None) -> None:
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")

    def _send_json(self, status: int, data: dict, *, origin: str | None) -> None:
        raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self._send_cors(origin)
        self.end_headers()
        self.wfile.write(raw)

    def _send_static(self, filename: str, content_type: str, *, origin: str) -> None:
        target = EXT_DIR / filename
        if not target.is_file() or target.is_symlink():
            self._send_json(404, {"error": "not found"}, origin=origin or None)
            return
        raw = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self._send_cors(origin or None)
        self.end_headers()
        self.wfile.write(raw)

    def _read_json_body(self) -> dict | None:
        try:
            length = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            return None
        if length <= 0 or length > MAX_BODY_BYTES:
            return None
        raw = self.rfile.read(length)
        try:
            obj = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None
        return obj if isinstance(obj, dict) else None

    def do_OPTIONS(self) -> None:
        origin = self._check_security()
        if origin is None:
            return
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self._send_cors(origin or None)
        self.end_headers()

    def do_GET(self) -> None:
        origin = self._check_security()
        if origin is None:
            return
        parsed = urlparse(self.path)
        path = parsed.path
        if path == "/":
            self._send_static("panel.html", "text/html; charset=utf-8", origin=origin)
            return
        if path == "/panel.css":
            self._send_static("panel.css", "text/css; charset=utf-8", origin=origin)
            return
        if path in ("/panel.js", "/md.js"):
            self._send_static(path[1:], "application/javascript; charset=utf-8", origin=origin)
            return
        if path == "/api/state":
            if not self._check_auth(origin):
                return
            payload = build_state_payload(
                self.server.root,
                self.server.state_dir,
                self._port(),
                allow_unsandboxed_work=self.server.allow_unsandboxed_work,
                discovered_models=getattr(self.server, "discovered_models", None),
            )
            self._send_json(200, payload, origin=origin or None)
            return
        if path == "/api/ticket":
            if not self._check_auth(origin):
                return
            qs = parse_qs(parsed.query)
            proj_name = (qs.get("project") or [""])[0]
            tid = (qs.get("id") or [""])[0]
            try:
                proj = collab.safe_project_dir(proj_name, root=self.server.root)
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)}, origin=origin or None)
                return
            if not collab.VALID_ID.fullmatch(tid):
                self._send_json(400, {"error": "無效的工單 id"}, origin=origin or None)
                return
            cdir = proj / ".collab"
            req_f = cdir / "requests" / f"{tid}.md"
            st_f = cdir / "status" / f"{tid}.json"
            resp_f = cdir / "responses" / f"{tid}.md"
            req_text = req_f.read_text(encoding="utf-8", errors="replace") if req_f.is_file() and not req_f.is_symlink() else ""
            resp_text = resp_f.read_text(encoding="utf-8", errors="replace") if resp_f.is_file() and not resp_f.is_symlink() else ""
            st_data = None
            if st_f.is_file() and not st_f.is_symlink():
                try:
                    st_data = json.loads(st_f.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError):
                    st_data = None
            self._send_json(200, {
                "project": proj_name,
                "id": tid,
                "request": req_text,
                "status": st_data,
                "response": resp_text,
                "steps": _read_steps(cdir, tid),
            }, origin=origin or None)
            return
        if path == "/api/thread":
            if not self._check_auth(origin):
                return
            qs = parse_qs(parsed.query)
            proj_name = (qs.get("project") or [""])[0]
            cid = (qs.get("cid") or [""])[0]
            try:
                proj = collab.safe_project_dir(proj_name, root=self.server.root)
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)}, origin=origin or None)
                return
            if cid and cid != UNBOUND and not collab.VALID_CID.fullmatch(cid):
                self._send_json(400, {"error": "無效的對話 id"}, origin=origin or None)
                return
            self._send_json(200, build_thread_payload(proj, cid), origin=origin or None)
            return
        if path == "/api/browse":
            if not self._check_auth(origin):
                return
            qs = parse_qs(parsed.query)
            proj_name = (qs.get("project") or [""])[0]
            try:
                collab.safe_project_dir(proj_name, root=self.server.root)
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)}, origin=origin or None)
                return
            dirs = collab.list_browsable_dirs(
                proj_name,
                root=self.server.root,
                state_dir=self.server.state_dir,
                base_dir=self.server.browse_base,
            )
            self._send_json(200, {"project": proj_name, "dirs": dirs}, origin=origin or None)
            return
        if path == "/api/stream":
            if not self._check_auth(origin, allow_query_token=True):
                return
            self._handle_sse(origin=origin or None)
            return
        self._send_json(404, {"error": "not found"}, origin=origin or None)

    @staticmethod
    def _with_replay_flag(raw_line: str) -> str:
        try:
            obj = json.loads(raw_line)
        except json.JSONDecodeError:
            return raw_line
        if isinstance(obj, dict):
            obj["replay"] = True
            return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
        return raw_line

    def _handle_sse(self, *, origin: str | None) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self._send_cors(origin)
        self.end_headers()

        stream_path = self.server.state_dir / "collab-stream.jsonl"
        pos = 0
        ino = None
        next_id = 1
        try:
            last_id_raw = (self.headers.get("Last-Event-ID") or "").strip()
            last_id = int(last_id_raw) if last_id_raw.isdigit() else 0
        except ValueError:
            last_id = 0
        try:
            if stream_path.is_file():
                lines = stream_path.read_text(encoding="utf-8", errors="replace").splitlines()
                total = len(lines)
                start_idx = last_id if 0 < last_id <= total else max(0, total - 40)
                for idx in range(start_idx, total):
                    s = lines[idx].strip()
                    if s:
                        payload = self._with_replay_flag(s)
                        self.wfile.write(f"id: {idx + 1}\ndata: {payload}\n\n".encode("utf-8"))
                next_id = total + 1
                st = stream_path.stat()
                pos = st.st_size
                ino = st.st_ino
            self.wfile.write(b": connected\n\n")
            self.wfile.flush()

            last_ping = time.monotonic()
            while True:
                sent = False
                if stream_path.is_file():
                    st = stream_path.stat()
                    if ino is None:
                        ino = st.st_ino
                        pos = 0
                    elif ino != st.st_ino or st.st_size < pos:
                        pos = st.st_size
                        ino = st.st_ino
                    if st.st_size > pos:
                        with stream_path.open("r", encoding="utf-8", errors="replace") as fh:
                            fh.seek(pos)
                            for line in fh:
                                s = line.strip()
                                if s:
                                    self.wfile.write(f"id: {next_id}\ndata: {s}\n\n".encode("utf-8"))
                                    next_id += 1
                                    sent = True
                            pos = fh.tell()
                now = time.monotonic()
                if now - last_ping >= 15.0:
                    self.wfile.write(b": keepalive\n\n")
                    sent = True
                    last_ping = now
                if sent:
                    self.wfile.flush()
                time.sleep(0.3)
        except (BrokenPipeError, ConnectionResetError, OSError):
            return

    def do_POST(self) -> None:
        origin = self._check_security()
        if origin is None:
            return
        if not self._check_auth(origin):
            return
        path = urlparse(self.path).path
        sdir = self.server.state_dir
        if path == "/api/pause":
            sdir.mkdir(parents=True, exist_ok=True, mode=0o700)
            (sdir / "collab.paused").write_text(collab._now_iso() + "\n", encoding="utf-8")
            collab.append_stream(sdir, {"event": "daemon_state", "paused": True})
            self._send_json(200, {"paused": True}, origin=origin or None)
            return
        if path == "/api/resume":
            (sdir / "collab.paused").unlink(missing_ok=True)
            collab.append_stream(sdir, {"event": "daemon_state", "paused": False})
            self._send_json(200, {"paused": False}, origin=origin or None)
            return
        body = self._read_json_body()
        if body is None:
            self._send_json(400, {"error": "無效的 JSON 內容"}, origin=origin or None)
            return
        if path == "/api/reset-session":
            proj_name = str(body.get("project") or "")
            try:
                proj = collab.safe_project_dir(proj_name, root=self.server.root)
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)}, origin=origin or None)
                return
            collab.clear_project_session(proj)
            self._send_json(200, {"ok": True, "project": proj_name}, origin=origin or None)
            return
        if path == "/api/submit":
            proj_name = str(body.get("project") or "")
            to = str(body.get("to") or "agy")
            mode = str(body.get("mode") or "work")
            text = str(body.get("body") or "")
            scope = str(body.get("scope") or "")
            session = str(body.get("session") or "")
            model_name = str(body.get("model") or "")
            try:
                proj = collab.safe_project_dir(proj_name, root=self.server.root)
                tid, _ = collab.submit_ticket(
                    proj, to=to, sender="human", mode=mode, body=text, scope=scope, session=session, model=model_name,
                )
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)}, origin=origin or None)
                return
            gemini_prompt = ""
            if to == "gemini":
                gemini_prompt = (
                    f"請透過 Gembridge 讀取 /workspace/{proj_name}/.collab/requests/{tid}.md 與 "
                    f"/workspace/{proj_name}/.collab/HANDOFF.md，完成後把結果寫回 "
                    f"/workspace/{proj_name}/.collab/responses/{tid}.md 並更新 HANDOFF.md。"
                )
            self._send_json(200, {"ok": True, "id": tid, "gemini_prompt": gemini_prompt}, origin=origin or None)
            return
        if path == "/api/approve":
            approval_id = str(body.get("id") or "")
            action = str(body.get("action") or "")
            retry = bool(body.get("retry", False))
            try:
                res = collab.resolve_approval(
                    approval_id,
                    action=action,
                    retry=retry,
                    root=self.server.root,
                    state_dir=sdir,
                )
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)}, origin=origin or None)
                return
            self._send_json(200, res, origin=origin or None)
            return
        if path == "/api/read-dirs":
            proj_name = str(body.get("project") or "")
            action = str(body.get("action") or "")
            raw_path = str(body.get("path") or "")
            try:
                collab.safe_project_dir(proj_name, root=self.server.root)
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)}, origin=origin or None)
                return
            if action not in ("add", "remove"):
                self._send_json(400, {"error": "action 必須是 add 或 remove"}, origin=origin or None)
                return
            cfg = collab.load_config(sdir)
            if action == "add":
                try:
                    valid = str(collab.validate_allow_read_path(raw_path, workspace_root=self.server.root))
                except ValueError as exc:
                    self._send_json(400, {"error": str(exc)}, origin=origin or None)
                    return
                plist = cfg["project_read_dirs"].setdefault(proj_name, [])
                if valid not in plist:
                    plist.append(valid)
            else:
                targets = {raw_path}
                try:
                    targets.add(str(collab.Path(raw_path).expanduser().resolve()))
                except OSError:
                    pass
                plist = cfg["project_read_dirs"].get(proj_name, [])
                if not any(x in targets for x in plist) and any(x in targets for x in cfg.get("read_dirs", [])):
                    self._send_json(400, {"error": "此目錄為全域唯讀設定，請用 gbx collab revoke-read 移除以免影響其他專案。"}, origin=origin or None)
                    return
                cfg["project_read_dirs"][proj_name] = [x for x in plist if x not in targets]
                if not cfg["project_read_dirs"][proj_name]:
                    cfg["project_read_dirs"].pop(proj_name, None)
            collab.save_config(cfg, sdir)
            collab.append_stream(sdir, {"event": "config_updated", "project": proj_name})
            eff = [str(p) for p in collab.effective_read_dirs(proj_name, cfg, workspace_root=self.server.root)]
            self._send_json(200, {"ok": True, "read_dirs": eff}, origin=origin or None)
            return
        self._send_json(404, {"error": "not found"}, origin=origin or None)


def start_server(
    root: Path | None = None,
    state_dir: Path | None = None,
    port: int = collab.DEFAULT_UI_PORT,
    browse_base: Path | None = None,
    ui_token: str | None = None,
    allow_unsandboxed_work: bool = False,
) -> tuple[CollabHTTPServer, threading.Thread]:
    base = collab.ROOT if root is None else root
    sdir = collab.STATE if state_dir is None else state_dir
    httpd = CollabHTTPServer(
        ("127.0.0.1", port), CollabUIHandler,
        root=base, state_dir=sdir, browse_base=browse_base, ui_token=ui_token,
        allow_unsandboxed_work=allow_unsandboxed_work,
    )
    thread = threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.25}, daemon=True)
    thread.start()
    return httpd, thread
