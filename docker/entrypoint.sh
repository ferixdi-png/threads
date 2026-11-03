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

# Clean up desktop processes and stale X locks after interrupted starts/rolling deploys.
for process in Xtigervnc openbox websockify; do
  pkill -x "$process" 2>/dev/null || true
done
sleep 1
DISPLAY_NUMBER="${DISPLAY#:}"
rm -f "/tmp/.X${DISPLAY_NUMBER}-lock" "/tmp/.X11-unix/X${DISPLAY_NUMBER}"

# TigerVNC provides a standard RFB server; websockify alone handles browser WebSockets.
# VNC authentication uses the first 8 characters, as required by VncAuth.
printf '%s\n' "${VNC_PASSWORD:0:8}" | tigervncpasswd -f > /data/.vnc/passwd
chmod 600 /data/.vnc/passwd

log "Starting TigerVNC on ${DISPLAY} (1280x800x16), localhost:5900"
Xtigervnc "$DISPLAY" \
  -geometry 1280x800 \
  -depth 16 \
  -rfbport 5900 \
  -localhost=1 \
  -SecurityTypes VncAuth \
  -UseBlacklist=0 \
  -PasswordFile /data/.vnc/passwd \
  -desktop "FERIXDI Threads" >/dev/stdout 2>&1 &
VNC_PID=$!

# Wait for the actual loopback RFB listener without opening a fake client connection.
RFB_READY=0
for _ in $(seq 1 30); do
  if python -c 'rows=open("/proc/net/tcp").read().splitlines()[1:]; raise SystemExit(0 if any((r.split()[1].endswith(":170C") and r.split()[3]=="0A" and r.split()[1].startswith("0100007F:")) for r in rows) else 1)' >/dev/null 2>&1; then
    RFB_READY=1
    break
  fi
  if ! kill -0 "$VNC_PID" 2>/dev/null; then
    log "ERROR: Xtigervnc exited before opening port 5900"
    exit 1
  fi
  sleep 1
done
if [[ "$RFB_READY" -ne 1 ]]; then
  log "ERROR: TigerVNC did not become ready on 127.0.0.1:5900"
  exit 1
fi
log "TigerVNC RFB listener is ready"

openbox >/dev/stdout 2>&1 &
OPENBOX_PID=$!
sleep 1

log "Starting noVNC/websockify on 0.0.0.0:${PORT}, target 127.0.0.1:5900"
websockify --verbose --heartbeat=30 --timeout=60 --web=/usr/share/novnc/ "0.0.0.0:${PORT}" 127.0.0.1:5900 >/dev/stdout 2>&1 &
WEBSOCKIFY_PID=$!

# Verify an actual HTTP response from the noVNC web server.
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
