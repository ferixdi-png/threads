#!/bin/bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ID="${1:-}"
if [[ -z "$ID" ]]; then
  read -r -p "Chrome extension ID (chrome://extensions): " ID
fi
if [[ ! "$ID" =~ ^[a-p]{32}$ ]]; then
  echo "Invalid Chrome extension ID" >&2
  exit 1
fi
DEST="$HOME/Library/Application Support/FERIXDI/NativeHost"
MANIFEST="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
mkdir -p "$DEST" "$MANIFEST"
install -m 755 "$HERE/Ferixdi.DeviceHost" "$DEST/Ferixdi.DeviceHost"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
/usr/bin/plutil -create xml1 "$TMP"
/usr/bin/plutil -insert name -string com.ferixdi.device "$TMP"
/usr/bin/plutil -insert description -string "FERIXDI Threads device identity provider" "$TMP"
/usr/bin/plutil -insert path -string "$DEST/Ferixdi.DeviceHost" "$TMP"
/usr/bin/plutil -insert type -string stdio "$TMP"
/usr/bin/plutil -insert allowed_origins -json "[\"chrome-extension://$ID/\"]" "$TMP"
/usr/bin/plutil -convert json -o "$MANIFEST/com.ferixdi.device.json" "$TMP"
echo "Installed. Restart Google Chrome."
