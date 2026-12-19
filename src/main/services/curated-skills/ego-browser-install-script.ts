export const EGO_BROWSER_MACOS_INSTALL_SCRIPT = `#!/bin/sh
#v1.5 2026.06.04 17:16

set -eu

# Default package URL and installation paths.
DMG_URL_ARM64="https://cdn.ego.app/setup/macos/arm64/egolite-fHoqgZ74bOEM.dmg"
DMG_URL_X64="https://cdn.ego.app/setup/macos/x64/egolite-fHoqgZ74bOEM.dmg"
APP_NAME="ego lite"
APP_BUNDLE_NAME="$APP_NAME.app"
APP_PATH="/Applications/$APP_BUNDLE_NAME"
USER_APP_PATH="$HOME/Applications/$APP_BUNDLE_NAME"
EGO_BROWSER_HELPER_NAME="ego-browser"

# Temporary directories created when mounting the DMG; cleaned up on exit.
TEMP_DIR=""
MOUNT_DIR=""
DMG_ATTACHED=""

log() {
\tprintf '%s\\n' "$*" >&2
}

die() {
\tlog "error: $*"
\texit 1
}

require_command() {
\tcommand -v "$1" >/dev/null 2>&1 || die "missing required command: $1"
}

select_dmg_url() {
\tif [ "$(uname -m)" = "arm64" ]; then
\t\tprintf '%s\\n' "$DMG_URL_ARM64"
\telse
\t\tprintf '%s\\n' "$DMG_URL_X64"
\tfi
}

run_with_sudo_if_needed() {
\t# Try without elevated privileges first; fall back to sudo to avoid unnecessary prompts.
\tif "$@"; then
\t\treturn 0
\tfi

\tif [ "$(id -u)" -eq 0 ]; then
\t\treturn 1
\tfi

\trequire_command sudo
\tsudo "$@"
}

cleanup() {
\t# Detach the DMG and remove the temp directory on success, failure, or Ctrl+C.
\tif [ "$DMG_ATTACHED" = "1" ]; then
\t\tif ! hdiutil detach "$MOUNT_DIR" -quiet >/dev/null 2>&1; then
\t\t\tlog "warning: failed to detach $MOUNT_DIR"
\t\tfi
\t\tDMG_ATTACHED=""
\tfi

\tif [ -n "$TEMP_DIR" ] && [ -d "$TEMP_DIR" ]; then
\t\trm -rf "$TEMP_DIR" >/dev/null 2>&1 ||
\t\t\tlog "warning: failed to remove temporary directory: $TEMP_DIR"
\tfi
}

strip_quarantine_attributes() {
\tapp_path="$1"
\trun_with_sudo_if_needed xattr -dr com.apple.quarantine "$app_path" \\
\t\t>/dev/null 2>&1 || true
}

trap cleanup EXIT HUP INT TERM

find_ego_browser_in_app() {
\tapp_path="$1"

\t[ -d "$app_path/Contents" ] || return 1

\t# A Chromium app bundle may contain multiple versions; prefer the one under Current.
\tfor candidate in "$app_path"/Contents/Frameworks/*.framework/Versions/Current/Helpers/"$EGO_BROWSER_HELPER_NAME"; do
\t\tif [ -x "$candidate" ]; then
\t\t\tprintf '%s\\n' "$candidate"
\t\t\treturn 0
\t\tfi
\tdone

\t# ego-browser may live in various locations inside the bundle; search under Contents.
\tbrowser_path=$(
\t\tfind "$app_path/Contents" -type f -name "$EGO_BROWSER_HELPER_NAME" 2>/dev/null |
\t\t\twhile IFS= read -r candidate; do
\t\t\t\tif [ -x "$candidate" ]; then
\t\t\t\t\tprintf '%s\\n' "$candidate"
\t\t\t\t\tbreak
\t\t\t\tfi
\t\t\tdone
\t)

\tif [ -n "$browser_path" ]; then
\t\tprintf '%s\\n' "$browser_path"
\t\treturn 0
\tfi

\treturn 1
}

is_ego_lite_app() {
\tapp_path="$1"

\t# The directory exists and contains a working ego-browser — ego lite is considered installed.
\t[ -d "$app_path" ] || return 1
\tfind_ego_browser_in_app "$app_path" >/dev/null
}

find_ego_lite_app() {
\tfor app_path in "$APP_PATH" "$USER_APP_PATH"; do
\t\tif is_ego_lite_app "$app_path"; then
\t\t\tprintf '%s\\n' "$app_path"
\t\t\treturn 0
\t\tfi
\tdone

\tfor apps_dir in "$(dirname "$APP_PATH")" "$(dirname "$USER_APP_PATH")"; do
\t\t[ -d "$apps_dir" ] || continue

\t\tapp_path=$(
\t\t\tfind "$apps_dir" -maxdepth 1 -type d -iname "$APP_BUNDLE_NAME" 2>/dev/null |
\t\t\t\twhile IFS= read -r candidate; do
\t\t\t\t\tif is_ego_lite_app "$candidate"; then
\t\t\t\t\t\tprintf '%s\\n' "$candidate"
\t\t\t\t\t\tbreak
\t\t\t\t\tfi
\t\t\t\tdone
\t\t)
\t\tif [ -n "$app_path" ]; then
\t\t\tprintf '%s\\n' "$app_path"
\t\t\treturn 0
\t\tfi
\tdone

\treturn 1
}

install_ego_lite() {
\trequire_command curl
\trequire_command hdiutil

\t# Download and mount the DMG in an isolated temp directory to avoid polluting the CWD.
\ttemp_base_dir=\${TMPDIR:-/tmp}
\ttemp_base_dir=\${temp_base_dir%/}
\tTEMP_DIR=$(mktemp -d "$temp_base_dir/ego-lite-install.XXXXXX")
\tMOUNT_DIR="$TEMP_DIR/mount"
\tdmg_path="$TEMP_DIR/egolite.dmg"
\tdmg_url=$(select_dmg_url)
\tmkdir -p "$MOUNT_DIR"

\tlog "$APP_NAME is not installed. Downloading $dmg_url ..."
\tcurl -fL --retry 3 --output "$dmg_path" "$dmg_url" ||
\t\tdie "failed to download $APP_NAME from $dmg_url"

\tlog "Mounting installer ..."
\thdiutil attach "$dmg_path" -nobrowse -readonly -mountpoint "$MOUNT_DIR" \\
\t\t>/dev/null
\tDMG_ATTACHED="1"

\t# Handle DMGs that contain the app bundle directly.
\tapp_in_dmg=$(
\t\tfind "$MOUNT_DIR" -maxdepth 2 \\
\t\t\t-type d -iname "$APP_BUNDLE_NAME" |
\t\t\thead -n 1
\t)

\tif [ -n "$app_in_dmg" ]; then
\t\tstaged_app="$TEMP_DIR/$APP_BUNDLE_NAME"

\t\tlog "Installing $APP_NAME to $APP_PATH ..."
\t\tditto "$app_in_dmg" "$staged_app" ||
\t\t\tdie "failed to stage $APP_NAME from installer"
\t\tfind_ego_browser_in_app "$staged_app" >/dev/null ||
\t\t\tdie "installed $APP_NAME does not contain $EGO_BROWSER_HELPER_NAME"

\t\t# Strip quarantine attributes to prevent Gatekeeper from blocking the first launch.
\t\tlog "Removing quarantine attributes from $APP_NAME ..."
\t\txattr -dr com.apple.quarantine "$staged_app" \\
\t\t\t>/dev/null 2>&1 || true

\t\tif [ -d "$APP_PATH" ]; then
\t\t\trun_with_sudo_if_needed rm -rf "$APP_PATH" ||
\t\t\t\tdie "failed to replace existing $APP_PATH"
\t\tfi
\t\trun_with_sudo_if_needed mv "$staged_app" "$APP_PATH" ||
\t\t\tdie "failed to move $APP_NAME to $APP_PATH"
\t\treturn 0
\tfi

\t# Fall back to pkg installer if the DMG contains a .pkg instead of an app bundle.
\tpkg_in_dmg=$(
\t\tfind "$MOUNT_DIR" -maxdepth 2 -type f -name "*.pkg" |
\t\t\thead -n 1
\t)

\tif [ -n "$pkg_in_dmg" ]; then
\t\tlog "Installing $APP_NAME package ..."
\t\trun_with_sudo_if_needed installer -pkg "$pkg_in_dmg" -target / ||
\t\t\tdie "failed to install $APP_NAME package"
\t\treturn 0
\tfi

\tdie "cannot find $APP_NAME app or pkg in mounted DMG"
}

main() {
\t[ "$(uname -s)" = "Darwin" ] || die "this script only supports macOS; on Windows and other platforms install from https://lite.ego.app/"

\t# Install first if not present; otherwise use the ego-browser bundled inside the app.
\tinstalled_app_path=$(find_ego_lite_app || true)
\tif [ -z "$installed_app_path" ]; then
\t\tinstall_ego_lite
\t\tinstalled_app_path=$(find_ego_lite_app || true)
\t\t[ -n "$installed_app_path" ] ||
\t\t\tdie "$APP_NAME install completed, but app was not found"
\tfi

\tstrip_quarantine_attributes "$installed_app_path"
\tcleanup

\tlog "Launching $APP_NAME ..."
\texec open "$installed_app_path"
}

main
`
