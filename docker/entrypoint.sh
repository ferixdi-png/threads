#!/usr/bin/env bash
set -euo pipefail

mkdir -p /data /data/.vnc
export DISPLAY="${DISPLAY:-:99}"
export PORT="${PORT:-6080}"

log() {
  printf '%s %s\n' "$(date -u +%FT%TZ)" "$*"
}

if [[ -z "${VNC_PASSWORD:-}" || ${#VNC_PASSWORD} -lt 8 ]]; then
  log "ERROR: VNC_PASSWORD must contain at least 8 characters."
  exit 1
fi

# Clean up display processes/locks left by an interrupted startup or rolling deploy.
# Render can restart an instance while the previous entrypoint's background children are exiting.
for process in Xvfb openbox x11vnc websockify; do
  pkill -x "$process" 2>/dev/null || true
done
sleep 1
DISPLAY_NUMBER="${DISPLAY#:}"
rm -f "/tmp/.X${DISPLAY_NUMBER}-lock" "/tmp/.X11-unix/X${DISPLAY_NUMBER}"

# Smaller 16-bit framebuffer saves RAM on Render Free while keeping a usable desktop.
log "Starting Xvfb on ${DISPLAY} (1280x800x16)"
Xvfb "$DISPLAY" -screen 0 1280x800x16 -nolisten tcp -noreset >/dev/stdout 2>&1 &
XVFB_PID=$!
openbox >/dev/stdout 2>&1 &
OPENBOX_PID=$!
sleep 1

# Legacy VNC authentication uses the first 8 characters.
x11vnc -storepasswd "${VNC_PASSWORD:0:8}" /data/.vnc/passwd >/dev/null
log "Starting x11vnc on localhost:5900"
x11vnc -display "$DISPLAY" -rfbauth /data/.vnc/passwd -localhost -forever -shared -rfbport 5900 -noxdamage -o /dev/stdout >/dev/stdout 2>&1 &
X11VNC_PID=$!

# Do not expose raw RFB (5900); Render receives only HTTP + WebSocket on $PORT.
# Check the kernel TCP listen table for the RFB socket without opening a fake VNC client connection.
RFB_READY=0
for _ in $(seq 1 30); do
  if python -c 'rows=open("/proc/net/tcp").read().splitlines()[1:]; raise SystemExit(0 if any((r.split()[1].endswith(":170C") and r.split()[3]=="0A" and r.split()[1].startswith("0100007F:")) for r in rows) else 1)' >/dev/null 2>&1; then
    RFB_READY=1
    break
  fi
  if ! kill -0 "$X11VNC_PID" 2>/dev/null; then
    log "ERROR: x11vnc exited before opening port 5900"
    exit 1
  fi
  sleep 1
done
if [[ "$RFB_READY" -ne 1 ]]; then
  log "ERROR: x11vnc did not become ready on 127.0.0.1:5900"
  exit 1
fi
log "x11vnc RFB listener is ready on 127.0.0.1:5900"

log "Starting noVNC/websockify on 0.0.0.0:${PORT}, target 127.0.0.1:5900"
websockify --verbose --heartbeat=30 --timeout=60 --web=/usr/share/novnc/ "0.0.0.0:${PORT}" 127.0.0.1:5900 >/dev/stdout 2>&1 &
WEBSOCKIFY_PID=$!

# Verify an actual HTTP response (not a raw TCP probe that would be forwarded as an RFB client).
PROXY_READY=0
for _ in $(seq 1 20); do
  if python -c 'import os,urllib.request; r=urllib.request.urlopen("http://127.0.0.1:"+os.environ["PORT"]+"/vnc.html", timeout=2); raise SystemExit(0 if r.status == 200 else 1)' >/dev/null 2>&1; then
    PROXY_READY=1
    break
  fi
  if ! kill -0 "$WEBSOCKIFY_PID" 2>/dev/null; then
    log "ERROR: websockify exited before opening port ${PORT}"
    exit 1
  fi
  sleep 1
done
if [[ "$PROXY_READY" -ne 1 ]]; then
  log "ERROR: noVNC HTTP page did not become ready on port ${PORT}"
  exit 1
fi
log "noVNC HTTP endpoint is ready; starting FERIXDI Threads server"

exec python -m server.main
