#!/bin/bash
HERE="$(cd "$(dirname "$0")" && pwd)"
/bin/bash "$HERE/install.sh"
STATUS=$?
if [[ $STATUS -ne 0 ]]; then echo "Installation failed. See the error above."; fi
read -r -p "Press Enter to close..." _
exit "$STATUS"
