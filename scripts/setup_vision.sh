#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PYTHON_BIN=""
for candidate in python3.13 python3.12 python3.11 python3; do
  if command -v "$candidate" >/dev/null 2>&1; then
    PYTHON_BIN="$candidate"
    break
  fi
done

if [ -z "$PYTHON_BIN" ]; then
  echo "Error: Python 3.11+ is required for local tracking." >&2
  exit 1
fi

echo "Using $PYTHON_BIN ($($PYTHON_BIN --version))"
if [ ! -x ".venv/bin/python" ]; then
  "$PYTHON_BIN" -m venv .venv
fi

.venv/bin/python -m pip install --upgrade pip
.venv/bin/pip install ultralytics opencv-python-headless sahi lapx

mkdir -p .local-models
if [ ! -f ".local-models/yolo11n.pt" ]; then
  echo "Downloading yolo11n.pt..."
  curl -fSL "https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n.pt" -o .local-models/yolo11n.pt
fi
if [ ! -f ".local-models/yolo-football-ball-detection.pt" ]; then
  echo "Downloading yolo-football-ball-detection.pt..."
  curl -fSL "https://huggingface.co/martinjolif/yolo-football-ball-detection/resolve/main/yolo-football-ball-detection.pt" -o .local-models/yolo-football-ball-detection.pt
fi

echo "Local vision environment ready in .venv/ and .local-models/."
