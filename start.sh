#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
python3 -m pip install -q -r requirements.txt
echo "G7 Manager v2 dang chay tai http://localhost:${PORT:-8080}"
exec python3 -m uvicorn server:app --host 0.0.0.0 --port "${PORT:-8080}"
