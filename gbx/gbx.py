#!/usr/bin/env python3
"""GBX – local companion for manual Gemini Web use."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path.home() / "Gemini_Workspace"
STATE = Path.home() / ".local/share/gbx"
BASE = "https://gemini.google.com/app"
CHAT = re.compile(re.escape(BASE) + r"/[A-Za-z0-9_-]+")
HANDOFF = "請檢查 Git 狀態和實際修改，更新專案內 HANDOFF.md，保留未解決事項，寫下已完成工作、驗證結果、下一步。勿記錄密鑰。"


def project(name, create=False):
    if not re.fullmatch(r"[\w-][\w. -]{0,79}", name) or name.startswith("-"):
        raise ValueError("請使用單層專案名稱，可含中文、英數字、底線、空格與連字號。")
    path = ROOT / name
    if ROOT.is_symlink() or path.is_symlink():
        raise ValueError("工作區及專案不可為符號連結。")
    if create:
        path.mkdir(mode=0o770)
    if not path.is_dir():
        raise ValueError(f"專案不存在，請先執行 gbx new '{name}'")
    return path


def session_path(name):
    return STATE / (name + ".json")


def resume(name):
    f = session_path(name)
    if not f.exists():
        return BASE
    url = json.loads(f.read_text())["url"]
    if not CHAT.fullmatch(url):
        raise ValueError("無效的 Gemini 對話網址。")
    return url


def remember(name, url):
    url = url.split("?")[0].split("#")[0]
    if not CHAT.fullmatch(url):
        raise ValueError("只接受 https://gemini.google.com/app/ 對話網址。")
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    f = session_path(name)
    tmp = f.with_suffix(".tmp")
    tmp.write_text(json.dumps({"url": url}))
    tmp.replace(f)


def shell(name, cmd):
    flags = "-it" if sys.stdin.isatty() and sys.stdout.isatty() else "-i"
    return subprocess.call(["docker", "exec", flags, "-u", "1000:1000", "-w",
                            "/workspace/" + name, "gembridge-power-bridge-1",
                            *(cmd or ["bash"])])


def clean(text):
    return re.sub(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]", "", text)


CONTAINER = "gembridge-power-bridge-1"
LOG = "/state/logs/task_gateway_audit.jsonl"


def event(line, name):
    try:
        data = json.loads(line)
    except json.JSONDecodeError:
        return
    endpoint = data.get("path", "")
    detail = data.get("detail") or {}
    if not endpoint.startswith("/v1/"):
        return
    target = detail.get("cwd") or detail.get("path") or ""
    if not isinstance(target, str):
        return
    target = target.removeprefix("/workspace/").removeprefix("./")
    if target != name and not target.startswith(name + "/"):
        return
    title = endpoint[4:].replace("/", "_")
    if title == "shell":
        title = "shell_exec"
    fields = [f"{key}={detail[key]}" for key in ("count", "bytes", "rc", "elapsed_s")
              if isinstance(detail.get(key), (float, int))]
    return clean(" ".join([data["ts"], title, target, f"HTTP {data['status']}", *fields]))


def watch(name):
    print(f"監看 {name} 有路徑記錄的操作，Ctrl+C 結束。授權和回覆請看網頁。", flush=True)
    # Stop the container reader on stdin EOF, even when the CLI exits abruptly.
    reader = """import os, select, sys
path = sys.argv[1]
with open(path) as f:
    f.seek(0, 2)
    while not select.select([sys.stdin], [], [], 0.4)[0]:
        for line in f:
            print(line, end='', flush=True)
        if os.stat(path).st_ino != os.fstat(f.fileno()).st_ino:
            break
"""
    with subprocess.Popen(["docker", "exec", "-i", "-u", "60001", CONTAINER,
                           "python", "-I", "-c", reader, LOG],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                          start_new_session=True) as proc:
        try:
            for line in proc.stdout:
                summary = event(line, name)
                if summary:
                    print(summary, flush=True)
        finally:
            proc.stdin.close()
    raise ValueError("監看已中斷，請用 gbx check 檢查容器，再重新啟動監看。")


def draft(name, prompt):
    if not prompt.strip():
        raise ValueError("請輸入任務。")
    return (f"請用繁體中文，透過 Gembridge 只處理 /workspace/{name}。"
            "接手時先核對現有交接文件和 Git 狀態。修改後驗證，未經要求不提交或部署。\n"
            + prompt.strip())


def _load_collab():
    import importlib.util
    mod_path = Path(__file__).resolve().parent / "collab.py"
    spec = importlib.util.spec_from_file_location("gbx_collab", mod_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"無法載入協作模組: {mod_path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "collab":
        return _load_collab().cli(sys.argv[2:])
    parser = argparse.ArgumentParser(description="GBX 本機助手。訊息與授權由你在 Gemini 網頁操作。")
    sub = parser.add_subparsers(dest="op", required=True)
    sub.add_parser("collab", help="Gemini 與 Antigravity 協作橋接工具")
    sub.add_parser("list", help="列出工作區專案")
    sub.add_parser("check", help="只檢查本機容器與稽核檔")
    sub.add_parser("new", help="建立專案").add_argument("name")
    sh = sub.add_parser("shell", help="進入容器或執行指令")
    sh.add_argument("name")
    sh.add_argument("cmd", nargs=argparse.REMAINDER)
    sub.add_parser("watch", help="監看本機專案操作").add_argument("name")
    link = sub.add_parser("link", help="手動記住專案的 Gemini 對話網址")
    link.add_argument("name")
    link.add_argument("url")
    for op, desc in [("chat", "開啟一般瀏覽器並監看本機操作"), ("draft", "準備多行草稿，不開網頁")]:
        item = sub.add_parser(op, help=desc)
        item.add_argument("name")
        item.add_argument("prompt", nargs="?")
        item.add_argument("--copy", action="store_true", help="把草稿放到系統剪貼簿")
        if op == "chat":
            item.add_argument("--new", action="store_true", help="開啟空白對話")
    args = parser.parse_args()
    if args.op == "check":
        subprocess.run(["docker", "exec", "-u", "60001", CONTAINER, "test", "-r", LOG], check=True)
        print("GemBridge 容器執行中，稽核檔可讀。未連線 Google。")
        return
    if args.op == "list":
        for p in sorted(ROOT.iterdir()):
            if not p.is_symlink() and p.is_dir():
                print(clean(p.name))
        return
    name = args.name
    project(name, args.op == "new")
    if args.op == "new":
        print(f"已建立 {name}，執行 gbx chat '{name}' 開始。")
    elif args.op == "shell":
        return shell(name, args.cmd)
    elif args.op == "link":
        remember(name, args.url)
        print("對話網址已保存於本機。")
    elif args.op == "watch":
        watch(name)
    else:
        prompt = args.prompt
        if prompt is None and (args.op == "draft" or args.copy):
            if sys.stdin.isatty():
                print("請輸入或貼上多行任務，最後在空行按 Ctrl+D。", file=sys.stderr)
            prompt = sys.stdin.read()
        if prompt is not None:
            text = draft(name, HANDOFF if prompt == "/handoff" else prompt)
            if args.copy:
                subprocess.run(["xclip", "-selection", "clipboard", "-in"], input=text,
                               text=True, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                print("草稿已複製，尚未送出。")
            else:
                print(clean(text))
        if args.op == "chat":
            print("請在網頁用 @ 選取 Gembridge，手動輸入或貼上任務並送出。", flush=True)
            subprocess.run(["xdg-open", BASE if args.new else resume(name)], check=True)
            watch(name)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.CalledProcessError) as exc:
        sys.exit("GBX " + clean(str(exc).splitlines()[0]))
    except KeyboardInterrupt:
        sys.exit(130)
