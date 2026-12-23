#!/bin/bash
set -euo pipefail
export PORT="${PORT:-10000}"
# Default mode is a read-only, headless extension test. No remote desktop is exposed.
if [[ -z "${BROWSER_ACCESS_PASSWORD:-}" ]]; then
  exec python /app/probe.py
fi
if [[ ${#BROWSER_ACCESS_PASSWORD} -lt 24 || ${#BROWSER_ACCESS_PASSWORD} -gt 64 ]]; then
  echo "Remote desktop disabled: choose a separate random 24-64 character access password."
  exit 1
fi
BROWSER_ACCESS_HASH="$(caddy hash-password --plaintext "$BROWSER_ACCESS_PASSWORD")"
[[ -n "$BROWSER_ACCESS_HASH" ]]
export BROWSER_ACCESS_HASH
VNC_PASSFILE="$(mktemp)"
x11vnc -storepasswd "${BROWSER_ACCESS_PASSWORD:0:8}" "$VNC_PASSFILE" >/dev/null 2>&1
chmod 600 "$VNC_PASSFILE"
unset BROWSER_ACCESS_PASSWORD
export DISPLAY=:99
export XDG_RUNTIME_DIR="$(mktemp -d)"
chmod 700 "$XDG_RUNTIME_DIR"
Xvfb :99 -screen 0 800x600x16 -nolisten tcp -noreset >/dev/null 2>&1 &
XVFB_PID=$!
for i in $(seq 1 20); do
  [[ -S /tmp/.X11-unix/X99 ]] && break
  sleep 1
done
[[ -S /tmp/.X11-unix/X99 ]]
openbox --sm-disable >/dev/null 2>&1 &
x11vnc -display :99 -localhost -rfbauth "$VNC_PASSFILE" -forever -shared -wait 100 -defer 100 -nap -rfbport 5900 >/dev/null 2>&1 &
websockify --web=/usr/share/novnc/ 127.0.0.1:6080 127.0.0.1:5900 >/dev/null 2>&1 &
# Never expose the VNC port or unauthenticated websocket to the internet.
env -u BROWSER_ACCESS_HASH INTERACTIVE_BROWSER=1 python /app/probe.py &
export GOMEMLIMIT=64MiB
exec caddy run --config /app/Caddyfile --adapter caddyfile
