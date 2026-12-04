#!/bin/bash
# BTC Signal Desk: install the phone-alert script as a macOS background service.
# It starts at login, restarts itself if it crashes, and keeps the Mac from idle-sleeping.
#
#   curl -fsSL https://raw.githubusercontent.com/gregstav81-collab/btc-signal-desk/main/alerts/install-mac.sh | NTFY_TOPIC=your-topic bash
#
# Optional: TFS=5m,15m (default) · THR=45 · LEAN=1 · SESSIONS=0
# Uninstall:  curl -fsSL .../install-mac.sh | bash -s uninstall
set -euo pipefail

LABEL="com.btcsignaldesk.alerts"
DIR="$HOME/.btc-signal-desk"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/btc-signal-desk.log"
DOMAIN="gui/$(id -u)"

if [ "${1:-}" = "uninstall" ]; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "BTC Signal Desk alerts removed. (Script files remain in $DIR.)"
  exit 0
fi

TOPIC="${NTFY_TOPIC:-}"
if [ -z "$TOPIC" ]; then echo "Set your ntfy topic, e.g.  ... | NTFY_TOPIC=your-topic bash"; exit 1; fi
TFS="${TFS:-5m,15m}"

NODE="$(command -v node || true)"
if [ -z "$NODE" ]; then
  for p in /opt/homebrew/bin/node /usr/local/bin/node; do [ -x "$p" ] && NODE="$p" && break; done
fi
if [ -z "$NODE" ]; then echo "Node.js not found. Install it from https://nodejs.org and run this again."; exit 1; fi

mkdir -p "$DIR" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
curl -fsSL "https://raw.githubusercontent.com/gregstav81-collab/btc-signal-desk/main/alerts/btc-alerts.mjs" -o "$DIR/btc-alerts.mjs"

# Stop an older service and any copy started by hand in Terminal (avoids double alerts).
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
pkill -f "node .*btc-alerts\.mjs" 2>/dev/null || true
sleep 1

extra=""
for v in THR LEAN SESSIONS HEADSUP_MIN; do
  val="${!v:-}"
  if [ -n "$val" ]; then extra="$extra    <key>$v</key><string>$val</string>
"; fi
done

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/caffeinate</string>
    <string>-i</string>
    <string>$NODE</string>
    <string>$DIR/btc-alerts.mjs</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NTFY_TOPIC</key><string>$TOPIC</string>
    <key>TFS</key><string>$TFS</string>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
$extra  </dict>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF

launchctl bootstrap "$DOMAIN" "$PLIST"
sleep 4
if launchctl print "$DOMAIN/$LABEL" 2>/dev/null | grep -q "state = running"; then
  echo "✅ BTC Signal Desk alerts installed and running (watching $TFS)."
  echo "   Starts automatically at login. Your phone should get an 'alerts are on' push now."
else
  echo "⚠️  Installed, but the service is not running yet. Check the log:"
fi
echo "   Log:       tail -f $LOG"
echo "   Uninstall: curl -fsSL https://raw.githubusercontent.com/gregstav81-collab/btc-signal-desk/main/alerts/install-mac.sh | bash -s uninstall"
