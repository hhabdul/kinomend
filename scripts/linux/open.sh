#!/bin/sh
# Opens Kinomend in its own window on Linux. The desktop entry and the installer run this.
#
# With the optional desktop app installed (WINDOW=electron in config.sh), that opens. Otherwise a Chrome-family
# browser opens the studio as an app: its own window with no tabs or address bar, and its own profile, so it keeps
# its size and never mixes with your browsing. Without one, your default browser opens it.

HOME_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$HOME_DIR/config.sh"
URL="http://127.0.0.1:$PORT"

# The studio starts at login; if it isn't up yet (or was stopped), start it and give it a moment.
up() { curl -fsS -o /dev/null --max-time 2 "$URL/api/settings" 2>/dev/null; }
if ! up; then
  # The service's name, or its name from before the rename (an updated install keeps that one). Only the one this
  # install has is started, so its own error is the one shown if the studio still isn't up.
  UNIT=kinomend.service
  systemctl --user cat "$UNIT" >/dev/null 2>&1 || ! systemctl --user cat takeone.service >/dev/null 2>&1 || UNIT=takeone.service
  WHY="$(systemctl --user start "$UNIT" 2>&1)" || true
  i=0
  until up || [ "$i" -ge 60 ]; do i=$((i + 1)); sleep 1; done
  if ! up; then
    MSG="Kinomend didn't start. ${WHY:-Run: systemctl --user status $UNIT}"
    command -v notify-send >/dev/null 2>&1 && notify-send "Kinomend" "$MSG"
    echo "$MSG" >&2
    exit 1
  fi
fi

ELECTRON="$HOME_DIR/electron/node_modules/electron/dist/electron"
if [ "${WINDOW:-browser}" = electron ] && [ -x "$ELECTRON" ] && [ -f "$HOME_DIR/app/electron/main.mjs" ]; then
  exec "$ELECTRON" "$HOME_DIR/app/electron/main.mjs" "--kinomend-url=$URL"
fi

# The window class the menu entry expects (an entry written by an older installer names its own), so the dock shows
# the window under the right icon.
APPS="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
CLASS="$(sed -n 's/^StartupWMClass=//p' "$APPS/kinomend.desktop" "$APPS/take-one.desktop" 2>/dev/null | head -n 1)"
for b in google-chrome-stable google-chrome chromium chromium-browser microsoft-edge-stable microsoft-edge brave-browser vivaldi-stable; do
  if command -v "$b" >/dev/null 2>&1; then
    exec "$b" --app="$URL" --user-data-dir="$HOME_DIR/window" --class="${CLASS:-Kinomend}" --no-first-run --no-default-browser-check
  fi
done
exec xdg-open "$URL"
