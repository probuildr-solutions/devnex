#!/bin/sh
# For CI on Ubuntu: runs a command with a virtual display and an unlocked Secret Service, so the
# app can save passwords the way it does on a Linux desktop. Usage: sh scripts/ci-linux-ui.sh <command>
set -eu
sudo sysctl -q -w kernel.apparmor_restrict_unprivileged_userns=0
command -v gnome-keyring-daemon >/dev/null || { sudo apt-get update -qq && sudo apt-get install -y -qq gnome-keyring; }
# Chromium picks its secret store from the desktop name; without one it falls back to a fixed key.
export XDG_CURRENT_DESKTOP=GNOME
exec dbus-run-session -- sh -c 'printf throwaway | gnome-keyring-daemon --unlock --components=secrets >/dev/null && exec xvfb-run -a "$@"' sh "$@"
