#!/bin/sh
# Starts Kinomend on macOS and Linux. The system runs this at login and again whenever it stops
# (launchd on a Mac, a systemd user service on Linux).
#
# Layout (all in this folder: ~/Library/Application Support/Kinomend on a Mac, ~/.local/share/kinomend on Linux;
# an install from before version 1.1 keeps the folder it already had):
#   app/        the version that runs
#   app-next/   an update, prepared in the background; it takes over here, on the next start
#   app-prev/   the version before, kept so "Go back" (or a failed update) can return to it
#   data/       your library, settings and keys; updates never touch it
#   config.sh   the port, Node and PATH the installer found
#   open.sh     opens the studio in its own window (Linux; the Mac has Kinomend.app)

HOME_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$HOME_DIR" || exit 1
. "$HOME_DIR/config.sh"

say() { echo "[kinomend] $(date '+%Y-%m-%d %H:%M:%S') $*" >> "$LOG_DIR/studio.log"; }
version_of() { sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$1/package.json" | head -1; }
# Goes back to app-prev, and remembers the version it left (and why: "stopped" or "back") in .failed-version,
# so automatic updates don't bring it straight back and Settings can say what happened.
swap_back() {
  [ -d app-prev ] || { say "couldn't go back: there is no earlier version"; return 1; }
  left="$(version_of app)"
  rm -rf app-swap
  mv app app-swap || { say "couldn't go back: couldn't move the current version aside"; return 1; }
  if ! mv app-prev app; then mv app-swap app; say "couldn't go back: couldn't move the earlier version into place"; return 1; fi
  mv app-swap app-prev
  echo "$left $1" > .failed-version
}

# Puts the running version's copy of a script in place (renamed in, so a run reading the old one carries on).
own_copy() {
  [ -f "app/$1" ] || return 0
  cmp -s "app/$1" "$2" && return 0
  cp "app/$1" "$2.new" && chmod 755 "$2.new" && mv "$2.new" "$2" || say "couldn't update $2"
}
# The start script (and on Linux the window opener) belong to the version that runs: after an update or a step back,
# its copies are used from the next start.
use_own_runner() {
  own_copy scripts/run.sh run.sh
  if [ -f open.sh ]; then own_copy scripts/linux/open.sh open.sh; fi
}

mkdir -p "$LOG_DIR" data
# Keeps the last five runs' logs: studio.log is this run, studio.1.log the one before, and so on.
for n in 4 3 2 1; do [ -f "$LOG_DIR/studio.$n.log" ] && mv -f "$LOG_DIR/studio.$n.log" "$LOG_DIR/studio.$((n + 1)).log"; done
[ -f "$LOG_DIR/studio.log" ] && mv -f "$LOG_DIR/studio.log" "$LOG_DIR/studio.1.log"

# A switch between versions that was cut short (a shutdown halfway through) is put right first.
if [ ! -d app ]; then
  if [ -d app-swap ]; then mv app-swap app; elif [ -d app-prev ]; then mv app-prev app; fi
  say "finished an interrupted switch between versions"
elif [ -d app-swap ]; then
  if [ -d app-prev ]; then rm -rf app-swap; else mv app-swap app-prev; fi
fi

# A finished update takes over. The version it replaces stays in app-prev.
if [ -f app-next/.ready ] && [ -f app-next/.next/BUILD_ID ]; then
  rm -rf app-prev
  if [ -d app ] && ! mv app app-prev; then
    say "update skipped: couldn't move the current version aside"
  elif ! mv app-next app; then
    say "update skipped: couldn't move the new version into place"
    [ -d app-prev ] && [ ! -d app ] && mv app-prev app
  else
    rm -f app/.ready .fails .failed-version
    date +%s > .just-updated
    say "updated to $(version_of app)"
    use_own_runner
  fi
fi

# "Go back to the previous version" was pressed.
if [ -f .rollback ]; then
  rm -f .just-updated .fails
  swap_back back && say "went back to the previous version" && use_own_runner
  rm -f .rollback
fi

if [ ! -f app/.next/BUILD_ID ]; then
  say "no built copy of Kinomend in $HOME_DIR/app; run the installer again"
  exit 1
fi

# TAKEONE_HOME too, for a version from before the rename (going back to one reads that name).
export STUDIO_DATA_DIR="$HOME_DIR/data" KINOMEND_HOME="$HOME_DIR" TAKEONE_HOME="$HOME_DIR" NODE_ENV=production
started=$(date +%s)
cd app || exit 1
"$NODE" node_modules/next/dist/bin/next start -H 127.0.0.1 -p "$PORT" >> "$LOG_DIR/studio.log" 2>&1 &
child=$!
trap 'kill -TERM "$child" 2>/dev/null; wait "$child"; exit 0' TERM INT
wait "$child"
code=$?
cd "$HOME_DIR" || exit "$code"

# A new version that keeps stopping within a minute and a half of starting goes back to the one before.
if [ -f .just-updated ] && [ $(( $(date +%s) - started )) -lt 90 ]; then
  fails=$(( $(cat .fails 2>/dev/null || echo 0) + 1 ))
  echo "$fails" > .fails
  if [ "$fails" -ge 3 ] && swap_back stopped; then
    rm -f .just-updated .fails
    use_own_runner
    say "the new version stopped $fails times; went back to the previous version"
  fi
fi
exit "$code"
