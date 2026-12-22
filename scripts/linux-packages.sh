#!/usr/bin/env bash
# Install the system packages needed to build and test JSI Git on Linux.
# Single source of truth: used by setup-dev.sh and by the CI workflows.
set -euo pipefail

if command -v dnf >/dev/null; then
  sudo dnf install -y gcc gcc-c++ make openssl-devel webkit2gtk4.1-devel librsvg2-devel \
    libappindicator-gtk3-devel libxdo-devel git git-lfs xorg-x11-server-Xvfb webkitgtk6.0 dbus-daemon file rpm-build
elif command -v apt-get >/dev/null; then
  sudo apt-get update
  # The WebDriver package was renamed in Ubuntu 26.04.
  webdriver=webkit2gtk-driver
  # Not piped into `grep -q`: with pipefail, closing the pipe early would look like a failure.
  policy=$(apt-cache policy webkitgtk-webdriver)
  if [[ $policy =~ Candidate:\ [0-9] ]]; then
    webdriver=webkitgtk-webdriver
  fi
  sudo apt-get install -y build-essential libssl-dev libwebkit2gtk-4.1-dev librsvg2-dev \
    libayatana-appindicator3-dev libxdo-dev git git-lfs xvfb dbus "$webdriver" curl file rpm
else
  echo "Unsupported distribution. See https://v2.tauri.app/start/prerequisites/" >&2
  exit 1
fi
