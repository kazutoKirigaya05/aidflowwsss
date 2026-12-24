#!/bin/sh
# Starts the AidFlow API on http://localhost:8000 (docs at /docs).
# First run: makes a virtualenv, installs dependencies, and writes .env with a
# fresh coordinator key and secret.
set -e
cd "$(dirname "$0")"

# .venv/.installed is written only after a complete install, so an interrupted
# first run is picked up again, and a changed requirements.txt is reinstalled.
if [ ! -f .venv/.installed ] || [ requirements.txt -nt .venv/.installed ] || [ requirements-server.txt -nt .venv/.installed ]; then
  echo "Installing Python packages. The first time takes a few minutes (PyTorch is large)..."
  [ -x .venv/bin/python ] || python3 -m venv .venv
  .venv/bin/python -m pip install -q --upgrade pip
  .venv/bin/python -m pip install -q -r requirements.txt
  touch .venv/.installed
fi

if [ ! -f .env ]; then
  KEY=$(.venv/bin/python -c 'import secrets; print(secrets.token_urlsafe(32))')
  SECRET=$(.venv/bin/python -c 'import secrets; print(secrets.token_urlsafe(32))')
  sed -e "s|^AIDFLOW_COORDINATOR_KEY=.*|AIDFLOW_COORDINATOR_KEY=$KEY|" \
      -e "s|^AIDFLOW_SECRET=.*|AIDFLOW_SECRET=$SECRET|" .env.example > .env
  echo "Wrote backend/.env. Your coordinator key is in it (AIDFLOW_COORDINATOR_KEY)."
fi

# Rebuild the coordinator dashboard when its source is newer than the build.
DASH=../dashboard
if [ -d "$DASH" ]; then
  [ -x "$HOME/.local/node/bin/node" ] && PATH="$HOME/.local/node/bin:$PATH"
  if command -v npm >/dev/null 2>&1; then
    if [ ! -f "$DASH/dist/index.html" ] || [ -n "$(find "$DASH/src" "$DASH/index.html" "$DASH/package.json" -newer "$DASH/dist/index.html" 2>/dev/null | head -1)" ]; then
      echo "Building the coordinator dashboard..."
      [ -d "$DASH/node_modules" ] || (cd "$DASH" && npm ci --no-audit --no-fund)
      (cd "$DASH" && npm run build) || echo "Dashboard build failed; serving the previous build if there is one."
    fi
  elif [ ! -f "$DASH/dist/index.html" ]; then
    echo "Node isn't installed, so the dashboard can't be built. The API still runs. See BACKEND.md."
  fi
fi

IP=$(.venv/bin/python -c 'from app.routes.dashboard import lan_address; print(lan_address() or "")' 2>/dev/null || true)
echo ""
echo "AidFlow is starting."
echo "  On this computer:      http://localhost:${PORT:-8000}"
[ -n "$IP" ] && echo "  On a phone, same Wi-Fi: http://$IP:${PORT:-8000}/get-help"
echo ""

exec .venv/bin/uvicorn app.main:app --host "${HOST:-0.0.0.0}" --port "${PORT:-8000}" "$@"
