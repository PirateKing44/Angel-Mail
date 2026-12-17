#!/bin/sh
# Sets up this Mac as an Angel Mail worker (docs/ROADMAP.md M1): an always-on computer that writes
# Draft for me for the iPhone and browsers, the profile and auto triage with Claude Code on your own
# plan. Run it on the Mac that stays on (a Mac mini), in your own clone of this repository:
#
#   ANGEL_MAIL_URL=https://your-angel-mail.example cli/install-worker.sh [--engine codex]
#   cli/install-worker.sh --uninstall
#
# It checks Node and Claude Code, stores the worker token from Settings → AI connections (Keychain),
# writes the LaunchAgent ai.angelmail.worker (starts at login, restarted if it stops, logs in
# _local/logs/worker.log of this clone; one installed before N.1c as dev.sterlingai.worker is unloaded
# and removed, so there is one worker) and, if you say yes, sets the Mac to never sleep and to start
# again after a power cut. Nothing in it is specific to one person or one server.
set -eu

LABEL=ai.angelmail.worker
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
# The label before N.1c (docs/RENAME-INTERNAL.md): removed on install and on --uninstall.
OLD_LABEL=dev.sterlingai.worker
OLD_PLIST="$HOME/Library/LaunchAgents/$OLD_LABEL.plist"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOGS="$ROOT/_local/logs"
ENGINE=claude
DOMAIN="gui/$(id -u)"

say() { printf '%s\n' "$*"; }
die() { printf 'install-worker: %s\n' "$*" >&2; exit 1; }
remove_old() {
  launchctl bootout "$DOMAIN/$OLD_LABEL" 2>/dev/null || true
  rm -f "$OLD_PLIST"
}

case "${1:-}" in
  --uninstall)
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    remove_old
    say "Removed the worker ($LABEL, and $OLD_LABEL if it was there). Its token still works until you revoke it in Settings → AI connections."
    exit 0 ;;
  --engine)
    [ "${2:-}" = claude ] || [ "${2:-}" = codex ] || die "--engine is claude or codex"
    ENGINE="$2" ;;
  "") ;;
  *) die "usage: ANGEL_MAIL_URL=https://… cli/install-worker.sh [--engine codex] | --uninstall" ;;
esac

[ "$(uname)" = Darwin ] || die "this script sets up a Mac (launchd). On Linux, run: node cli/sterling.mjs worker (e.g. as a systemd user service)."
PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

# 1. The server (ANGEL_MAIL_URL, or STERLING_MAIL_URL from before N.1c).
URL="${ANGEL_MAIL_URL:-${STERLING_MAIL_URL:-}}"
if [ -z "$URL" ]; then
  printf 'Your Angel Mail address (https://…): '
  read -r URL
fi
case "$URL" in https://*|http://localhost*|http://127.0.0.1*) ;; *) die "give the address with https://" ;; esac
URL="${URL%/}"

# 2. Node 22 and the engine.
NODE="$(command -v node || true)"
[ -n "$NODE" ] || die "Node 22 isn't installed (brew install node@22)."
"$NODE" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' || die "Node 22 or newer is needed (found $("$NODE" --version))."
if [ "$ENGINE" = claude ]; then
  command -v claude >/dev/null || die "Claude Code isn't installed: https://claude.com/claude-code, then run claude and sign in."
  if claude auth status --json 2>/dev/null | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.exit(JSON.parse(s||"{}").loggedIn?0:1))'; then
    say "Claude Code is signed in."
  else
    die "Claude Code isn't signed in. Run claude, sign in with your plan, then run this again."
  fi
else
  command -v codex >/dev/null || die "Codex isn't installed."
  codex login status 2>/dev/null | grep -qi "logged in" || die "Codex isn't signed in. Run codex login, then run this again."
  say "Codex is signed in."
fi

# 3. The token (Settings → AI connections → Add a worker), checked against the server, kept in the Keychain.
ANGEL_MAIL_URL="$URL" "$NODE" "$ROOT/cli/sterling.mjs" worker login

# 4. The LaunchAgent.
mkdir -p "$LOGS" "$(dirname "$PLIST")"
cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$ROOT/cli/sterling.mjs</string>
    <string>worker</string>
    <string>--engine</string>
    <string>$ENGINE</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>ANGEL_MAIL_URL</key><string>$URL</string>
    <key>PATH</key><string>$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$LOGS/worker.log</string>
  <key>StandardErrorPath</key><string>$LOGS/worker.log</string>
</dict>
</plist>
EOF
remove_old
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST"
launchctl kickstart -k "$DOMAIN/$LABEL"
say "The worker runs now and at every login ($PLIST). Log: $LOGS/worker.log"

# 5. Always on: never sleep, start again after a power cut (asks for your password).
printf 'Keep this Mac awake and have it start again after a power cut? This runs sudo pmset. [y/N] '
read -r yes || yes=n
case "$yes" in
  y|Y|yes)
    sudo pmset -a sleep 0 disksleep 0 autorestart 1 womp 1
    say "Done: sleep off, restart after power failure on, wake for network access on." ;;
  *) say "Skipped. Later: sudo pmset -a sleep 0 disksleep 0 autorestart 1 womp 1" ;;
esac
say ""
say "One more thing for after a power cut: the worker starts when you log in, so turn on"
say "System Settings → Users & Groups → Automatically log in (it isn't offered while FileVault is on;"
say "then log in once after each restart). Check it in Angel Mail → Settings → AI connections."
