#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKSPACE="${GEMINI_WORKSPACE:-$HOME/Gemini_Workspace}"
BIN_DIR="${HOME}/.local/bin"
SKILL_DIR="${HOME}/.agents/skills/gembridge-collab"
INSTALL_SERVICE=0

for arg in "$@"; do
  case "$arg" in
    --service) INSTALL_SERVICE=1 ;;
    -h|--help)
      echo "Usage: ./install.sh [--service]"
      echo "  Installs gbx CLI symlink, ~/Gemini_Workspace/COLLAB_PROTOCOL.md, and agent skill."
      echo "  --service  Also writes and enables systemd --user gbx-collab.service."
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

if ! python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)'; then
  echo "Error: Python 3.11+ is required (found $(python3 --version 2>&1))." >&2
  exit 1
fi

mkdir -p "$WORKSPACE" "$BIN_DIR" "$SKILL_DIR"
chmod 0770 "$WORKSPACE" 2>/dev/null || true

ln -sf "$REPO_DIR/gbx/gbx.py" "$BIN_DIR/gbx"
chmod +x "$REPO_DIR/gbx/gbx.py"

install -m 0660 "$REPO_DIR/docs/COLLAB_PROTOCOL.md" "$WORKSPACE/COLLAB_PROTOCOL.md"
install -m 0644 "$REPO_DIR/skills/gembridge-collab/SKILL.md" "$SKILL_DIR/SKILL.md"

echo "Installed:"
echo "  CLI:      $BIN_DIR/gbx -> $REPO_DIR/gbx/gbx.py"
echo "  Protocol: $WORKSPACE/COLLAB_PROTOCOL.md"
echo "  Skill:    $SKILL_DIR/SKILL.md"

if [ "$INSTALL_SERVICE" -eq 1 ]; then
  "$BIN_DIR/gbx" collab service --write "$HOME/.config/systemd/user/gbx-collab.service"
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user daemon-reload
    systemctl --user enable --now gbx-collab.service
    echo "  Service:  gbx-collab.service enabled & started"
  else
    echo "  Service unit written (systemctl not found; run 'gbx collab daemon' manually)."
  fi
fi

echo ""
echo "Next steps:"
echo "  1. Ensure ~/.local/bin is in your PATH."
echo "  2. Run GemBridge pointing at $WORKSPACE (see README.md)."
echo "  3. Load Chrome Side Panel from: $REPO_DIR/gbx/chrome-ext"
