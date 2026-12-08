#!/bin/sh
# imperfect: install or update on macOS or Linux (on Windows, inside WSL).
#   curl -fsSL https://imperfect.computer/install.sh | sh
# Puts the code in ~/imperfect, Node 22+ beside it if the computer has none, starts the server at login, and prints
# the page's address. Run it again to update. IMPERFECT_DIR, IMPERFECT_REPO, IMPERFECT_HOME and IMPERFECT_V2_PORT change
# the defaults.
set -eu
# All of it in one function, read whole before it runs: piped into sh, a command that reads its input (npm, git)
# would otherwise swallow the rest of the script.
main() {

repo=${IMPERFECT_REPO:-https://github.com/imperfect-computer/imperfect.git}
dir=${IMPERFECT_DIR:-$HOME/imperfect}
port=${IMPERFECT_V2_PORT:-5070}
data=${IMPERFECT_HOME:-$HOME/.imperfect/v2}
say() { printf '%s\n' "$*"; }
die() { printf 'imperfect: %s\n' "$*" >&2; exit 1; }

case $(uname -s) in
  Darwin) os=mac ;;
  Linux) os=linux ;;
  *) die "this installs on macOS and Linux. On Windows, run it inside WSL (wsl --install, then open Ubuntu)." ;;
esac
case $(uname -m) in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) die "no Node.js build for $(uname -m)" ;;
esac

command -v git >/dev/null || {
  [ $os = mac ] && die "git is missing: run  xcode-select --install  then this again."
  die "git is missing: install it (sudo apt install git, sudo dnf install git, sudo pacman -S git), then run this again."
}

# Node 22 or newer: the computer's own, else an official build kept in ~/.imperfect/node.
node_ok() { "$1" -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' 2>/dev/null; }
node=$(command -v node || true)
if [ -z "$node" ] || ! node_ok "$node"; then
  node="$HOME/.imperfect/node/bin/node"
  if ! node_ok "$node"; then
    say "Getting Node.js 22..."
    platform=$([ $os = mac ] && echo darwin || echo linux)
    base=https://nodejs.org/dist/latest-v22.x
    file=$(curl -fsSL "$base/SHASUMS256.txt" | awk -v p="-$platform-$arch.tar.gz" 'index($2, p) { print $2; exit }')
    [ -n "$file" ] || die "could not find Node.js for $platform-$arch"
    tmp=$(mktemp -d)
    curl -fsSL "$base/$file" -o "$tmp/node.tar.gz"
    want=$(curl -fsSL "$base/SHASUMS256.txt" | awk -v f="$file" '$2 == f { print $1 }')
    have=$( (command -v sha256sum >/dev/null && sha256sum "$tmp/node.tar.gz" || shasum -a 256 "$tmp/node.tar.gz") | cut -d' ' -f1)
    [ "$want" = "$have" ] || die "the Node.js download did not match its checksum"
    rm -rf "$HOME/.imperfect/node" && mkdir -p "$HOME/.imperfect/node"
    tar -xzf "$tmp/node.tar.gz" -C "$HOME/.imperfect/node" --strip-components=1 --no-same-owner
    rm -rf "$tmp"
  fi
fi
nodebin=$(dirname "$node")
export PATH="$nodebin:$PATH"

# The code.
if [ -d "$dir/.git" ]; then
  say "Updating $dir..."
  git -C "$dir" pull --ff-only -q || die "could not update $dir (changes of your own? commit them, then run this again)"
else
  [ -e "$dir" ] && die "$dir is there and is not imperfect: move it, or set IMPERFECT_DIR"
  say "Getting imperfect into $dir..."
  git clone -q "$repo" "$dir"
fi
cd "$dir"
npm install --no-audit --no-fund --no-update-notifier --loglevel=error

# Start at login. Harnesses are found on this PATH (Claude Code, Codex and Grok Build install into these places).
path="$nodebin:$HOME/.local/bin:$HOME/.local/share/mise/shims:$HOME/.npm-global/bin:$(npm prefix -g)/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
started=
if [ $os = mac ]; then
  plist="$HOME/Library/LaunchAgents/computer.imperfect.plist"
  mkdir -p "$(dirname "$plist")" "$HOME/Library/Logs"
  cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>computer.imperfect</string>
  <key>ProgramArguments</key><array><string>$node</string><string>$dir/server.mjs</string></array>
  <key>WorkingDirectory</key><string>$dir</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$path</string><key>IMPERFECT_V2_PORT</key><string>$port</string><key>IMPERFECT_HOME</key><string>$data</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/imperfect.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/imperfect.log</string>
</dict></plist>
EOF
  launchctl bootout "gui/$(id -u)/computer.imperfect" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$plist" && started=launchd
elif systemctl --user show-environment >/dev/null 2>&1; then
  unit="$HOME/.config/systemd/user/imperfect.service"
  mkdir -p "$(dirname "$unit")"
  cat > "$unit" <<EOF
[Unit]
Description=imperfect
After=network-online.target

[Service]
WorkingDirectory=$dir
Environment=PATH=$path
Environment=IMPERFECT_V2_PORT=$port
Environment=IMPERFECT_HOME=$data
ExecStart=$node $dir/server.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable --quiet imperfect.service
  systemctl --user restart imperfect.service && started=systemd
fi

if [ -z "$started" ]; then
  say "This system has no user services (WSL without systemd?): imperfect will not start by itself."
  say "Start it now and after each restart with:  cd $dir && $node server.mjs"
  say "(In WSL, systemd=true under [boot] in /etc/wsl.conf, then wsl --shutdown, lets this script set that up.)"
  exit 0
fi

# Wait for it, then the address with its secret.
i=0
until curl -fs "http://127.0.0.1:$port/health" >/dev/null 2>&1 && [ -s "$data/secret" ]; do
  i=$((i + 1)); [ $i -gt 60 ] && die "it did not start; see $([ $os = mac ] && echo "~/Library/Logs/imperfect.log" || echo "journalctl --user -u imperfect")"
  sleep 0.5
done
found=
for h in claude codex grok agy; do PATH=$path command -v $h >/dev/null 2>&1 && found="$found $h"; done
say ""
say "imperfect is running and starts when you log in."
say "Open:  http://127.0.0.1:$port/#$(cat "$data/secret")"
say "(Anyone with that link can use imperfect: keep it to yourself.)"
if [ -z "$found" ]; then
  say ""
  say "No harness found yet. Install at least one, then run this again (sign in there, or later in Settings):"
  say "  Claude Code:  npm install -g @anthropic-ai/claude-code   then  claude"
  say "  Codex:        npm install -g @openai/codex   then  codex login"
  say "  Grok Build:   curl -fsSL https://x.ai/cli/unified/install.sh | bash   then  grok login"
  say "  Antigravity:  curl -fsSL https://antigravity.google/cli/install.sh | bash   then  agy acp --login"
else
  say "Harnesses found:$found"
fi
say "The desk window:  cd $dir/shell/desk && npm install && npm start"
}
main "$@"
