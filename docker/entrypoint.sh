#!/usr/bin/env bash
set -euo pipefail

mkdir -p /data /data/.vnc
export DISPLAY="${DISPLAY:-:99}"

if [[ -z "${VNC_PASSWORD:-}" || ${#VNC_PASSWORD} -lt 8 ]]; then
  echo "VNC_PASSWORD must contain at least 8 characters. Set it in .env before starting the server."
  exit 1
fi

Xvfb "$DISPLAY" -screen 0 1600x1000x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
openbox >/tmp/openbox.log 2>&1 &
sleep 1
# Legacy VNC password authentication uses the first 8 characters.
x11vnc -storepasswd "${VNC_PASSWORD:0:8}" /data/.vnc/passwd >/dev/null
x11vnc -display "$DISPLAY" -rfbauth /data/.vnc/passwd -localhost -forever -shared -rfbport 5900 -quiet >/tmp/x11vnc.log 2>&1 &
websockify --web=/usr/share/novnc/ 6080 127.0.0.1:5900 >/tmp/novnc.log 2>&1 &

exec python -m server.main
