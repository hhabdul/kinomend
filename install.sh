#!/bin/sh
# Kinomend installer for macOS and Linux (Ubuntu, Debian, Fedora and their cousins). Windows uses install.ps1.
#
#   curl -fsSL https://raw.githubusercontent.com/hhabdul/kinomend/main/install.sh | sh
#
# Installs what Kinomend needs (with your OK), puts the newest release in its own folder, keeps it running in the
# background, and adds Kinomend to your apps (Applications on a Mac, the apps menu on Linux).
# Run it again any time to repair or reinstall; your library and settings are kept.
#
# Settings (all optional; each also works with the TAKEONE_ prefix used before version 1.1):
#   KINOMEND_REPO      where to get Kinomend (a git URL or owner/name on GitHub)
#   KINOMEND_REF       a release tag or branch, instead of the newest release
#   KINOMEND_HOME      where to install (default: ~/Library/Application Support/Kinomend on a Mac,
#                      ~/.local/share/kinomend on Linux; an install from before the rename stays where it is)
#   KINOMEND_APPS      where Kinomend.app goes on a Mac (default: ~/Applications)
#   KINOMEND_PORT      the local port (default: 3777)
#   KINOMEND_WINDOW    on Linux: "browser" (default) opens Kinomend as a browser app window, "electron" installs
#                      the desktop app instead
#   KINOMEND_YES=1     answer yes to every question
#   KINOMEND_NO_AGENT=1  don't start it in the background (for testing)
#   KINOMEND_NO_AI=1     don't offer to connect Claude Code or Codex
set -eu

K_REPO="${KINOMEND_REPO:-${TAKEONE_REPO:-}}"
K_REF="${KINOMEND_REF:-${TAKEONE_REF:-}}"
K_HOME="${KINOMEND_HOME:-${TAKEONE_HOME:-}}"
K_APPS="${KINOMEND_APPS:-${TAKEONE_APPS:-}}"
K_WINDOW="${KINOMEND_WINDOW:-${TAKEONE_WINDOW:-}}"
K_YES="${KINOMEND_YES:-${TAKEONE_YES:-}}"
K_NO_AGENT="${KINOMEND_NO_AGENT:-${TAKEONE_NO_AGENT:-}}"
K_NO_AI="${KINOMEND_NO_AI:-${TAKEONE_NO_AI:-}}"

DEFAULT_REPO="hhabdul/kinomend"
PORT="${KINOMEND_PORT:-${TAKEONE_PORT:-3777}}"
URL="http://127.0.0.1:$PORT"

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
say() { printf '  %s\n' "$*"; }
ok() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
die() { printf '\n  \033[31m%s\033[0m\n\n' "$*" >&2; exit 1; }
ask() {
  [ "$K_YES" = 1 ] && return 0
  if [ -r /dev/tty ]; then
    printf '  %s [Y/n] ' "$1" > /dev/tty
    read -r answer < /dev/tty || answer=n
  else
    return 1
  fi
  case "$answer" in [nN]*) return 1 ;; *) return 0 ;; esac
}
# Like ask, but the answer is No unless someone types yes.
ask_no() {
  if [ -r /dev/tty ]; then
    printf '  %s [y/N] ' "$1" > /dev/tty
    read -r answer < /dev/tty || answer=n
  else
    return 1
  fi
  case "$answer" in [yY]*) return 0 ;; *) return 1 ;; esac
}
q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

case "$(uname -s)" in
  Darwin) OS=mac ;;
  Linux) OS=linux ;;
  *) die "This installer is for macOS and Linux. On Windows, run install.ps1 (see the README)." ;;
esac

# Kinomend had another name before version 1.1. An install from then keeps its folder (and so its library) and
# moves over to the new names for its background service, app and menu entry.
if [ "$OS" = mac ]; then
  NEW_HOME="$HOME/Library/Application Support/Kinomend"
  OLD_HOME="$HOME/Library/Application Support/Take One"
  APPS="${K_APPS:-$HOME/Applications}"
  LOG_DIR="$HOME/Library/Logs/Kinomend"
  LABEL="com.kinomend.app"
  OLD_LABEL="com.takeone.app"
else
  DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
  NEW_HOME="$DATA_HOME/kinomend"
  OLD_HOME="$DATA_HOME/take-one"
  APPS="$DATA_HOME/applications"
  UNIT="kinomend.service"
  OLD_UNIT="takeone.service"
fi
if [ -n "$K_HOME" ]; then HOME_DIR="$K_HOME"
elif [ ! -d "$NEW_HOME/data" ] && [ -d "$OLD_HOME/data" ]; then HOME_DIR="$OLD_HOME"
else HOME_DIR="$NEW_HOME"; fi
[ "$OS" = mac ] || LOG_DIR="$HOME_DIR/logs"

echo
bold "Kinomend"
say "A little film studio for your computer."
echo

node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)'
}

# ---------------------------------------------------------------- macOS: Command Line Tools, Homebrew, Node, ffmpeg
if [ "$OS" = mac ]; then
  major="$(sw_vers -productVersion | cut -d. -f1)"
  [ "$major" -ge 13 ] || die "Kinomend needs macOS 13 or newer."

  if ! xcode-select -p >/dev/null 2>&1; then
    say "Kinomend needs Apple's Command Line Tools (git and the Swift compiler)."
    xcode-select --install >/dev/null 2>&1 || true
    die "Finish installing the Command Line Tools in the window that opened, then run this again."
  fi
  ok "Command Line Tools"

  BREW=""
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [ -x "$b" ] && BREW="$b" && break; done
  if [ -z "$BREW" ] && command -v brew >/dev/null 2>&1; then BREW="$(command -v brew)"; fi
  if [ -z "$BREW" ]; then
    say "Homebrew is the Mac's free package manager. Kinomend uses it for Node, ffmpeg and Blender."
    ask "Install Homebrew now?" || die "Install Homebrew from https://brew.sh, then run this again."
    /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" < /dev/tty
    for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [ -x "$b" ] && BREW="$b" && break; done
    [ -n "$BREW" ] || die "Homebrew didn't finish installing. Run this again when it has."
  fi
  eval "$("$BREW" shellenv)"
  ok "Homebrew"

  if ! node_ok; then
    say "Kinomend runs on Node.js 22.13 or newer."
    ask "Install the current Node.js with Homebrew?" || die "Install Node.js 22.13 or newer, then run this again."
    "$BREW" install node
    node_ok || die "Node.js is still older than 22.13. Run: brew upgrade node"
  fi

  if ! command -v ffmpeg >/dev/null 2>&1; then
    say "ffmpeg cuts and joins video. Kinomend needs it for films, edits and action shots."
    if ask "Install ffmpeg with Homebrew?"; then
      "$BREW" install ffmpeg || say "ffmpeg didn't install. Films and edits need it; try later: brew install ffmpeg"
    else say "Skipped. Install it later with: brew install ffmpeg"; fi
  fi
fi

# ---------------------------------------------------------------- Linux: system packages and Node
if [ "$OS" = linux ]; then
  PKG=""
  if command -v apt-get >/dev/null 2>&1; then PKG=apt; elif command -v dnf >/dev/null 2>&1; then PKG=dnf; fi
  SUDO=""
  if [ "$(id -u)" != 0 ]; then SUDO=sudo; fi

  has_pkg() { case "$PKG" in apt) dpkg -s "$1" >/dev/null 2>&1 ;; dnf) rpm -q "$1" >/dev/null 2>&1 ;; *) return 1 ;; esac; }
  # git and curl to fetch Kinomend, libatomic for Node.js, ffmpeg for video, espeak-ng for narration, xz to unpack
  # Blender, and the libraries Blender needs to render without a window.
  if [ "$PKG" = apt ]; then
    WANT="git curl ca-certificates libatomic1 xz-utils ffmpeg espeak-ng libgl1 libegl1 libxi6 libxxf86vm1 libxfixes3 libxrender1 libxkbcommon0 libsm6 libx11-6"
  elif [ "$PKG" = dnf ]; then
    WANT="git curl ca-certificates libatomic xz ffmpeg-free espeak-ng mesa-libGL mesa-libEGL libXi libXxf86vm libXfixes libXrender libxkbcommon libSM libX11"
  else
    WANT=""
  fi
  MISSING=""
  for p in $WANT; do has_pkg "$p" || MISSING="$MISSING $p"; done
  if [ -n "$MISSING" ]; then
    say "Kinomend uses a few standard packages:$MISSING"
    if ask "Install them now (with $PKG${SUDO:+, it asks for your password})?"; then
      case "$PKG" in
        apt) $SUDO apt-get update -qq && $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq $MISSING ;;
        dnf) $SUDO dnf install -y -q $MISSING ;;
      esac || say "Some packages didn't install. Kinomend works without Blender's libraries and the voice; it needs git, curl and ffmpeg."
    else
      say "Skipped. Install them later with: $SUDO $PKG install$MISSING"
    fi
  elif [ -z "$PKG" ]; then
    say "This Linux uses a package manager the installer doesn't know. Make sure git, curl, ffmpeg and espeak-ng are installed."
  fi
  command -v git >/dev/null 2>&1 || die "Kinomend needs git. Install it, then run this again."
  command -v curl >/dev/null 2>&1 || die "Kinomend needs curl. Install it, then run this again."

  # Distributions often ship an older Node, so Kinomend keeps its own copy of the current LTS from nodejs.org
  # (checked against nodejs.org's checksums) when the system's is too old.
  if [ -x "$HOME_DIR/node/bin/node" ]; then PATH="$HOME_DIR/node/bin:$PATH"; export PATH; fi
  if ! node_ok; then
    case "$(uname -m)" in
      x86_64|amd64) NODE_ARCH=x64 ;;
      aarch64|arm64) NODE_ARCH=arm64 ;;
      *) die "Kinomend needs Node.js 22.13 or newer. Install it from nodejs.org, then run this again." ;;
    esac
    say "Kinomend runs on Node.js 22.13 or newer."
    ask "Download the current Node.js LTS from nodejs.org into Kinomend's folder?" || die "Install Node.js 22.13 or newer, then run this again."
    NODE_VER="$(curl -fsSL https://nodejs.org/dist/index.json 2>/dev/null | grep '"version"' | grep -v '"lts":false' | head -1 | sed 's/.*"version":"\(v[0-9.]*\)".*/\1/')"
    case "$NODE_VER" in v[0-9]*) ;; *) die "Couldn't find the current Node.js on nodejs.org. Check the internet connection and try again." ;; esac
    TARBALL="node-$NODE_VER-linux-$NODE_ARCH.tar.gz"
    TMP="$(mktemp -d)"
    curl -fsSL -o "$TMP/$TARBALL" "https://nodejs.org/dist/$NODE_VER/$TARBALL" || die "Node.js didn't download. Try again."
    curl -fsSL -o "$TMP/SHASUMS256.txt" "https://nodejs.org/dist/$NODE_VER/SHASUMS256.txt" || die "Node.js's checksums didn't download. Try again."
    (cd "$TMP" && grep " $TARBALL\$" SHASUMS256.txt | sha256sum -c - >/dev/null) || die "The Node.js download didn't match nodejs.org's checksum. Try again."
    mkdir -p "$HOME_DIR"
    rm -rf "$HOME_DIR/node.new"
    mkdir -p "$HOME_DIR/node.new"
    tar -xzf "$TMP/$TARBALL" -C "$HOME_DIR/node.new" --strip-components=1
    rm -rf "$TMP" "$HOME_DIR/node"
    mv "$HOME_DIR/node.new" "$HOME_DIR/node"
    PATH="$HOME_DIR/node/bin:$PATH"; export PATH
    node_ok || die "Node.js $NODE_VER didn't start here."
  fi
fi

NODE="$(command -v node)"
ok "Node.js $(node -v)"
if command -v ffmpeg >/dev/null 2>&1; then ok "ffmpeg"; fi

# ---------------------------------------------------------------- where Kinomend comes from
REPO="$K_REPO"
# Run from a Kinomend checkout (sh install.sh), install from where that checkout came from.
# Piped from curl, $0 is the shell itself, so this never picks up whatever folder the terminal happens to be in.
if [ -z "$REPO" ] && [ -f "$0" ] && [ "$(basename "$0")" = install.sh ]; then
  here="$(cd "$(dirname "$0")" && pwd)"
  if grep -Eq '"name": *"(kinomend|takeone)"' "$here/package.json" 2>/dev/null && git -C "$here" rev-parse --git-dir >/dev/null 2>&1; then
    REPO="$(git -C "$here" remote get-url origin 2>/dev/null || true)"
  fi
fi
[ -n "$REPO" ] || REPO="$DEFAULT_REPO"
case "$REPO" in
  __*) die "Set KINOMEND_REPO to the Kinomend repository to install from." ;;
  */*:*|/*|http*|git@*|file:*) ;;
  */*) REPO="https://github.com/$REPO.git" ;;
esac

REF="$K_REF"
if [ -z "$REF" ]; then
  err="$(mktemp)"
  tags="$(git ls-remote --tags --refs "$REPO" 'v*' 2>"$err")" || die "Couldn't reach $REPO: $(tail -1 "$err")"
  rm -f "$err"
  REF="$(printf '%s\n' "$tags" | sed -n 's|.*refs/tags/\(v[0-9]*\.[0-9]*\.[0-9]*\)$|\1|p' | sort -t. -k1,1V -k2,2n -k3,3n | tail -1)"
  if [ -z "$REF" ]; then
    REF="$(git ls-remote --symref "$REPO" HEAD 2>/dev/null | sed -n 's|^ref: refs/heads/\([^[:space:]]*\).*|\1|p')"
    [ -n "$REF" ] || die "$REPO has no releases and no main branch to install."
    say "No release yet; installing the newest code on $REF."
  fi
fi

# ---------------------------------------------------------------- the port
# Running under the new service name, or the old one (an install from before the rename).
service_running() {
  if [ "$OS" = mac ]; then
    launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || launchctl print "gui/$(id -u)/$OLD_LABEL" >/dev/null 2>&1
  else
    systemctl --user is-active --quiet "$UNIT" 2>/dev/null || systemctl --user is-active --quiet "$OLD_UNIT" 2>/dev/null
  fi
}
port_busy() { "$NODE" -e "require('net').connect($PORT,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))"; }
if port_busy && ! service_running; then
  die "Something else is using port $PORT (maybe another copy of Kinomend). Stop it, or run this with KINOMEND_PORT=3779."
fi

# ---------------------------------------------------------------- download and build
echo
bold "Installing Kinomend ($REF)"
mkdir -p "$HOME_DIR/data" "$LOG_DIR"
cd "$HOME_DIR"
# A copy already running here stops while it's reinstalled, so it can't take over a half-built one.
if [ "$K_NO_AGENT" != 1 ] && service_running; then
  say "Stopping the running Kinomend while it's reinstalled"
  if [ "$OS" = mac ]; then
    launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
    launchctl bootout "gui/$(id -u)/$OLD_LABEL" >/dev/null 2>&1 || true
  else
    systemctl --user stop "$UNIT" >/dev/null 2>&1 || true
    systemctl --user stop "$OLD_UNIT" >/dev/null 2>&1 || true
  fi
fi
rm -rf app-next
say "Downloading"
git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$REF" "$REPO" app-next || die "Kinomend didn't download from $REPO. Check the internet connection and try again."
cd app-next
VERSION="$(node -p 'require("./package.json").version')"
say "Installing packages (a minute or two)"
npm ci --include=dev --no-audit --no-fund --loglevel=error > "$LOG_DIR/install.log" 2>&1 || die "Installing packages failed. Details: $LOG_DIR/install.log"
say "Building (a minute or two)"
NEXT_TELEMETRY_DISABLED=1 NODE_ENV=production "$NODE" node_modules/next/dist/bin/next build >> "$LOG_DIR/install.log" 2>&1 || die "The build failed. Details: $LOG_DIR/install.log"
ok "Kinomend $VERSION is built"

# ---------------------------------------------------------------- the window
WINDOW="browser"
if [ "$OS" = linux ]; then
  WINDOW="$K_WINDOW"
  if [ -z "$WINDOW" ]; then
    WINDOW=browser
    if [ -x "$HOME_DIR/electron/node_modules/electron/dist/electron" ]; then WINDOW=electron
    elif [ "$K_YES" != 1 ]; then
      say "Kinomend opens in its own window from your browser (Chrome, Edge, Chromium or Brave)."
      if ask_no "Install the Kinomend desktop app instead? (about 100 MB more)"; then WINDOW=electron; fi
    fi
  fi
  if [ "$WINDOW" = electron ]; then
    say "Installing the desktop app"
    mkdir -p "$HOME_DIR/electron"
    if npm install --prefix "$HOME_DIR/electron" --no-save --no-package-lock --no-audit --no-fund --loglevel=error electron@latest >> "$LOG_DIR/install.log" 2>&1; then
      ok "Desktop app"
    else
      say "The desktop app didn't install, so Kinomend opens in your browser instead. Details: $LOG_DIR/install.log"
      WINDOW=browser
    fi
  fi
fi

# ---------------------------------------------------------------- run it in the background
cp scripts/run.sh "$HOME_DIR/run.sh.new" && chmod 755 "$HOME_DIR/run.sh.new" && mv "$HOME_DIR/run.sh.new" "$HOME_DIR/run.sh"
if [ "$OS" = linux ]; then
  cp scripts/linux/open.sh "$HOME_DIR/open.sh.new" && chmod 755 "$HOME_DIR/open.sh.new" && mv "$HOME_DIR/open.sh.new" "$HOME_DIR/open.sh"
fi
{
  echo "# Written by the Kinomend installer. Run the installer again to change it."
  echo "PORT=$PORT"
  echo "NODE=$(q "$NODE")"
  echo "LOG_DIR=$(q "$LOG_DIR")"
  echo "WINDOW=$WINDOW"
  echo "PATH=$(q "$(dirname "$NODE"):$PATH")"
  echo "export PATH"
} > "$HOME_DIR/config.sh"
# kinomend.json, and the same under its name from before the rename (takeone.json), which an older version reads
# after "Go back".
"$NODE" -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ url: process.argv[2], data: process.argv[3], apps: process.argv[4] }, null, 2) + "\n")' \
  "$HOME_DIR/kinomend.json" "$URL" "$HOME_DIR/data" "$APPS"
cp "$HOME_DIR/kinomend.json" "$HOME_DIR/takeone.json"

if [ "$OS" = mac ]; then
  say "Making Kinomend.app"
  NODE="$NODE" sh scripts/mac/build-app.sh "$HOME_DIR/app-next" "$APPS" "$URL" "$VERSION" >> "$LOG_DIR/install.log" 2>&1 || die "Making the app failed. Details: $LOG_DIR/install.log"
  ok "Kinomend.app is in $APPS"
else
  ICONS="$DATA_HOME/icons/hicolor/512x512/apps"
  mkdir -p "$APPS" "$ICONS"
  "$NODE" -e 'require("sharp")(process.argv[1]).resize(512, 512).png().toFile(process.argv[2]).catch(e => { console.error(e.message); process.exit(1) })' \
    assets/brand/kinomend-icon.svg "$ICONS/kinomend.png" >> "$LOG_DIR/install.log" 2>&1 || say "The icon wasn't made; Kinomend still works."
  {
    echo "[Desktop Entry]"
    echo "Type=Application"
    echo "Name=Kinomend"
    echo "Comment=Your own AI film studio"
    echo "Exec=sh \"$HOME_DIR/open.sh\""
    echo "Icon=kinomend"
    echo "Terminal=false"
    echo "Categories=AudioVideo;Video;Graphics;"
    # open.sh reads the window class from this line, so the window and its menu entry always match.
    echo "StartupWMClass=Kinomend"
  } > "$APPS/kinomend.desktop"
  # The menu entry and icon from before the rename.
  rm -f "$APPS/take-one.desktop" "$ICONS/take-one.png"
  if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database "$APPS" >/dev/null 2>&1 || true; fi
  ok "Kinomend is in your apps"
fi
# Last, once everything else is in place: this copy takes over on the next start.
echo "$VERSION" > "$HOME_DIR/app-next/.ready"

wait_until_up() {
  say "Starting"
  i=0
  until curl -fsS -o /dev/null "$URL/api/settings" 2>/dev/null; do
    i=$((i + 1))
    [ "$i" -lt 120 ] || die "Kinomend didn't start. Its log: $LOG_DIR/studio.log"
    sleep 1
  done
  ok "Kinomend is running at $URL"
}

# The background service from before the rename gives way to the new one. It is stopped before the new one starts
# (both would run the same folder), and its files are removed only once the new one is running, so a failed install
# still starts the old one at the next login.
stop_old_service() {
  if [ "$OS" = mac ]; then
    launchctl print "gui/$(id -u)/$OLD_LABEL" >/dev/null 2>&1 || return 0
    launchctl bootout "gui/$(id -u)/$OLD_LABEL" 2>"$LOG_DIR/launchctl.log" || true
    i=0
    while launchctl print "gui/$(id -u)/$OLD_LABEL" >/dev/null 2>&1; do
      i=$((i + 1))
      [ "$i" -lt 20 ] || die "Couldn't stop the older background service ($OLD_LABEL): $(tail -1 "$LOG_DIR/launchctl.log"). Run this again."
      sleep 0.5
    done
  else
    systemctl --user stop "$OLD_UNIT" >/dev/null 2>&1 || true
    if systemctl --user is-active --quiet "$OLD_UNIT" 2>/dev/null; then
      die "Couldn't stop the older background service ($OLD_UNIT). Run: systemctl --user status $OLD_UNIT"
    fi
  fi
}
retire_old_service() {
  if [ "$OS" = mac ]; then
    stop_old_service
    rm -f "$HOME/Library/LaunchAgents/$OLD_LABEL.plist"
  else
    # Wherever the unit was written (the config folder may have moved since), as long as it's in this account.
    OLD_UNIT_FILE="$(systemctl --user show -p FragmentPath --value "$OLD_UNIT" 2>/dev/null || true)"
    [ -n "$OLD_UNIT_FILE" ] || OLD_UNIT_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$OLD_UNIT"
    if [ -f "$OLD_UNIT_FILE" ]; then
      systemctl --user disable --now "$OLD_UNIT" >/dev/null 2>"$LOG_DIR/systemctl.log" || true
      if systemctl --user is-enabled --quiet "$OLD_UNIT" 2>/dev/null || systemctl --user is-active --quiet "$OLD_UNIT" 2>/dev/null; then
        die "Couldn't turn off the older background service ($OLD_UNIT): $(tail -1 "$LOG_DIR/systemctl.log"). Run this again."
      fi
      case "$OLD_UNIT_FILE" in "$HOME"/*) rm -f "$OLD_UNIT_FILE" ;; esac
      systemctl --user daemon-reload >/dev/null 2>&1 || true
    fi
    rm -f "${XDG_CONFIG_HOME:-$HOME/.config}/autostart/take-one-studio.desktop"
  fi
}

if [ "$K_NO_AGENT" = 1 ]; then
  say "Not starting it in the background. Start it with: sh $(q "$HOME_DIR/run.sh")"
elif [ "$OS" = mac ]; then
  stop_old_service
  PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>$HOME_DIR/run.sh</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$LOG_DIR/launchd.log</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/launchd.log</string>
</dict>
</plist>
PLIST
  launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
  # bootout finishes in the background, so the first bootstrap right after it can fail; try a few times.
  i=0
  until launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>"$LOG_DIR/launchctl.log"; do
    i=$((i + 1))
    [ "$i" -lt 5 ] || die "Couldn't start Kinomend in the background: $(tail -1 "$LOG_DIR/launchctl.log"). Run this again."
    sleep 1
  done
  wait_until_up
  retire_old_service
elif systemctl --user show-environment >/dev/null 2>&1; then
  stop_old_service
  # A systemd user service: starts at login, and again whenever it stops (that's how updates take over).
  UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  mkdir -p "$UNIT_DIR"
  {
    echo "[Unit]"
    echo "Description=Kinomend, your AI film studio"
    echo ""
    echo "[Service]"
    echo "ExecStart=/bin/sh \"$HOME_DIR/run.sh\""
    echo "Restart=always"
    echo "RestartSec=2"
    echo ""
    echo "[Install]"
    echo "WantedBy=default.target"
  } > "$UNIT_DIR/$UNIT"
  systemctl --user daemon-reload
  systemctl --user enable "$UNIT" >/dev/null 2>&1 || die "Couldn't set Kinomend to start at login. Run this again."
  systemctl --user restart "$UNIT" || die "Couldn't start Kinomend in the background. Run: systemctl --user status $UNIT"
  wait_until_up
  retire_old_service
else
  # No systemd user session (some minimal systems): keep it running from here, and start it at each login.
  retire_old_service
  {
    echo "#!/bin/sh"
    echo "# Keeps Kinomend running where there's no systemd user service: starts it again whenever it stops."
    echo "cd \"\$(dirname \"\$0\")\" || exit 1"
    echo ". ./config.sh"
    echo "while :; do"
    echo "  if curl -fsS -o /dev/null --max-time 2 \"http://127.0.0.1:\$PORT/api/settings\" 2>/dev/null; then sleep 10; continue; fi"
    echo "  sh ./run.sh"
    echo "  sleep 2"
    echo "done"
  } > "$HOME_DIR/keep.sh"
  chmod 755 "$HOME_DIR/keep.sh"
  AUTOSTART="${XDG_CONFIG_HOME:-$HOME/.config}/autostart"
  mkdir -p "$AUTOSTART"
  printf '[Desktop Entry]\nType=Application\nName=Kinomend studio\nExec=sh "%s"\nNoDisplay=true\nX-GNOME-Autostart-enabled=true\n' "$HOME_DIR/keep.sh" > "$AUTOSTART/kinomend-studio.desktop"
  nohup sh "$HOME_DIR/keep.sh" >> "$LOG_DIR/keep.log" 2>&1 &
  wait_until_up
fi

# ---------------------------------------------------------------- your AI
TSX="$HOME_DIR/app/node_modules/.bin/tsx"
MCP="$HOME_DIR/app/mcp/server.mts"
# Only once Kinomend is in place (with KINOMEND_NO_AGENT it waits in app-next until its first start). A connection made
# before the rename is named take-one; it still works, so it's left as it is.
if [ "$K_NO_AI" != 1 ] && [ -x "$TSX" ] && command -v claude >/dev/null 2>&1 \
  && ! claude mcp get kinomend >/dev/null 2>&1 && ! claude mcp get take-one >/dev/null 2>&1; then
  if ask "Let Claude Code run Kinomend for you (recommended: just ask it to make and edit)?"; then
    if claude mcp add kinomend --scope user -- "$TSX" "$MCP" >/dev/null 2>&1; then ok "Claude Code can use Kinomend"
    else say "Couldn't connect Claude Code. Copy the command from Kinomend's Settings instead."; fi
  fi
fi
if [ "$K_NO_AI" != 1 ] && [ -x "$TSX" ] && command -v codex >/dev/null 2>&1 \
  && ! codex mcp get kinomend >/dev/null 2>&1 && ! codex mcp get take-one >/dev/null 2>&1; then
  if ask "Let Codex run Kinomend for you (recommended)?"; then
    if codex mcp add kinomend -- "$TSX" "$MCP" >/dev/null 2>&1; then ok "Codex can use Kinomend"
    else say "Couldn't connect Codex. Copy the command from Kinomend's Settings instead."; fi
  fi
fi

echo
bold "Kinomend is ready."
if [ "$OS" = mac ]; then say "Open it from Applications, Spotlight or Launchpad. Updates arrive on their own."
else say "Open it from your apps menu (Kinomend). Updates arrive on their own."; fi
say "Blender is optional but worth it: Kinomend will offer to set it up."
say "Recommended: ask your AI to use Kinomend, and watch it work in the studio."
echo
if [ "$K_NO_AGENT" != 1 ]; then
  if [ "$OS" = mac ]; then open "$APPS/Kinomend.app" || true
  elif [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then nohup sh "$HOME_DIR/open.sh" >/dev/null 2>&1 & fi
fi
