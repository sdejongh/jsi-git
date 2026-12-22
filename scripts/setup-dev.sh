#!/usr/bin/env bash
# Install the development prerequisites for JSI Git on Linux.
set -euo pipefail
cd "$(dirname "$0")/.."

scripts/linux-packages.sh
if command -v dnf >/dev/null; then
  sudo dnf install -y nodejs24
  # Fedora's nodejs24 needs a recent libuv but does not require it explicitly.
  sudo dnf upgrade -y libuv
elif ! command -v node >/dev/null; then
  echo "Install Node.js 24 or later: https://nodejs.org" >&2
fi

if ! command -v cargo >/dev/null && [ ! -x "$HOME/.cargo/bin/cargo" ]; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
fi
export PATH="$HOME/.cargo/bin:$PATH"
command -v tauri-driver >/dev/null || cargo install tauri-driver --locked
if [ -f package-lock.json ]; then npm ci; fi
echo "Ready. Run: npm run tauri dev"
