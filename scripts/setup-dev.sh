#!/usr/bin/env bash
# Install the development prerequisites for JSI Git on Linux.
set -euo pipefail
cd "$(dirname "$0")/.."

if command -v dnf >/dev/null; then
  sudo dnf install -y gcc gcc-c++ make openssl-devel webkit2gtk4.1-devel librsvg2-devel \
    libappindicator-gtk3-devel libxdo-devel nodejs24 git git-lfs xorg-x11-server-Xvfb webkitgtk6.0 file
  # Fedora's nodejs24 needs a recent libuv but does not require it explicitly.
  sudo dnf upgrade -y libuv
elif command -v apt-get >/dev/null; then
  sudo apt-get update
  sudo apt-get install -y build-essential libssl-dev libwebkit2gtk-4.1-dev librsvg2-dev \
    libayatana-appindicator3-dev libxdo-dev git git-lfs xvfb webkit2gtk-driver curl file
  command -v node >/dev/null || echo "Install Node.js 24 or later: https://nodejs.org" >&2
else
  echo "Unsupported distribution. See https://v2.tauri.app/start/prerequisites/" >&2
  exit 1
fi

if ! command -v cargo >/dev/null && [ ! -x "$HOME/.cargo/bin/cargo" ]; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
fi
export PATH="$HOME/.cargo/bin:$PATH"
command -v tauri-driver >/dev/null || cargo install tauri-driver --locked
if [ -f package-lock.json ]; then npm ci; fi
echo "Ready. Run: npm run tauri dev"
