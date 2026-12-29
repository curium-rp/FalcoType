#!/bin/sh
set -eu

# FalcoType macOS Installer & Uninstaller (curl | sh)
# Install:   curl -fsSL https://raw.githubusercontent.com/curium-rp/FalcoType/main/install.sh | sh
# Uninstall: curl -fsSL https://raw.githubusercontent.com/curium-rp/FalcoType/main/install.sh | sh -s -- --uninstall

APP_NAME="FalcoType"
REPO="curium-rp/FalcoType"
RELEASES_API="https://api.github.com/repos/${REPO}/releases/latest"
BUNDLE_ID="com.curiumrp.falcotype"
APP_BUNDLE_NAME="FalcoType.app"
LAUNCHER_BIN_NAME="FalcoType"
ICON_NAME="FalcoType.icns"

INSTALL_DIR="${FALCOTYPE_INSTALL_DIR:-$HOME/Library/Application Support/FalcoType}"
APP_BUNDLE="${FALCOTYPE_APP_BUNDLE:-$HOME/Applications/$APP_BUNDLE_NAME}"

log() { printf '[FalcoType] %s\n' "$*"; }
err() { printf '[FalcoType] Error: %s\n' "$*" >&2; }

# Parse flags
ACTION="install"
for arg in "$@"; do
  case "$arg" in
    --uninstall|uninstall) ACTION="uninstall" ;;
    -h|--help)
      printf 'Usage:\n'
      printf '  Install:   curl -fsSL https://raw.githubusercontent.com/%s/main/install.sh | sh\n' "$REPO"
      printf '  Uninstall: curl -fsSL https://raw.githubusercontent.com/%s/main/install.sh | sh -s -- --uninstall\n' "$REPO"
      exit 0
      ;;
    *)
      err "Unknown option: $arg (use --uninstall or --help)"
      exit 1
      ;;
  esac
done

# 1. macOS-only gate
OS_NAME="$(uname -s)"
if [ "$OS_NAME" != "Darwin" ]; then
  case "$OS_NAME" in
    Linux*)
      err "install.sh is for macOS only."
      printf 'Linux fresh install is not supported due to distro-specific WebKitGTK/GTK libraries.\n' >&2
      printf 'If you already have a working manual Linux setup, use the in-app Python updater.\n' >&2
      ;;
    MINGW*|MSYS*|CYGWIN*)
      err "install.sh is for macOS only. On Windows, download the Inno Setup .exe installer from GitHub Releases."
      ;;
    *)
      err "install.sh is for macOS only (detected: $OS_NAME)."
      ;;
  esac
  exit 1
fi

ARCH="$(uname -m)"
case "$ARCH" in
  arm64|aarch64) UV_ARCH="aarch64-apple-darwin" ;;
  x86_64)        UV_ARCH="x86_64-apple-darwin" ;;
  *)
    err "Unsupported macOS architecture: $ARCH"
    exit 1
    ;;
esac

# Refuse dangerous/system install roots before rsync --delete or uninstall
case "$INSTALL_DIR" in
  ""|"/"|"$HOME"|"$HOME/"|"/Applications"|"/Applications/"|"/System"|"/System/"*|"/Library"|"/Library/"|"/Users"|"/Users/"|"/usr"|"/usr/"*|"/bin"|"/bin/"*|"/sbin"|"/sbin/"*|"/etc"|"/etc/"*|"/var"|"/var/"*|"/tmp"|"/tmp/"*)
    err "Refusing to modify restricted path: $INSTALL_DIR"
    exit 1
    ;;
esac
case "$APP_BUNDLE" in
  ""|"/"|"$HOME"|"$HOME/"|"/Applications"|"/Applications/"|"$HOME/Applications"|"$HOME/Applications/")
    err "Refusing to modify restricted app path: $APP_BUNDLE"
    exit 1
    ;;
esac

if [ "$ACTION" = "uninstall" ]; then
  LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
  if [ -e "$APP_BUNDLE" ]; then
    if [ -x "$LSREGISTER" ]; then
      "$LSREGISTER" -u "$APP_BUNDLE" >/dev/null 2>&1 || true
    fi
    log "Removing app launcher: $APP_BUNDLE"
    rm -rf "$APP_BUNDLE"
  fi
  if [ -e "$INSTALL_DIR" ]; then
    log "Removing application folder: $INSTALL_DIR"
    rm -rf "$INSTALL_DIR"
  fi
  log "${APP_NAME} has been uninstalled."
  printf '\nNote: "uv" was kept in case you use it for other projects.\n'
  printf 'To uninstall uv too: https://docs.astral.sh/uv/getting-started/installation/#uninstallation\n\n'
  exit 0
fi

for tool in curl unzip tar rsync awk mktemp find; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    err "Required tool '$tool' was not found."
    exit 1
  fi
done

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/falcotype-install.XXXXXX")"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Helpers: BSD-awk-safe JSON & config parsers (handles both pretty-printed and compact JSON)
json_first_string() {
  awk -v key="$1" '
    {
      s = $0
      pat = "\"" key "\"[[:space:]]*:[[:space:]]*\"[^\"]*\""
      if (match(s, pat)) {
        seg = substr(s, RSTART, RLENGTH)
        sub(/^"[^"]*"[[:space:]]*:[[:space:]]*"/, "", seg)
        sub(/"$/, "", seg)
        print seg
        exit
      }
    }
  ' "$2"
}

read_py_const() {
  awk -v var="$1" -v sq="'" '
    $0 ~ "^[[:space:]]*" var "[[:space:]]*=" {
      s = $0
      if (match(s, /"[^"]*"/)) { print substr(s, RSTART + 1, RLENGTH - 2); exit }
      if (match(s, sq "[^" sq "]*" sq)) { print substr(s, RSTART + 1, RLENGTH - 2); exit }
    }
  ' "$2" 2>/dev/null || true
}

extract_version_num() {
  printf '%s\n' "$1" | awk 'match($0, /[0-9]+(\.[0-9]+)*/) { print substr($0, RSTART, RLENGTH); exit }'
}

# Pick compatible attached .zip asset from GitHub release JSON, or fall back to zipball_url
pick_zip_from_release_json() {
  awk '
    function scan_urls(s, pat, mode,    seg, u, low) {
      while (match(s, pat)) {
        seg = substr(s, RSTART, RLENGTH)
        s = substr(s, RSTART + RLENGTH)
        sub(/^"[^"]*"[[:space:]]*:[[:space:]]*"/, "", seg)
        sub(/"$/, "", seg)
        u = seg
        low = tolower(u)
        if (mode == "asset") {
          if (u ~ /^https:\/\/github\.com\// && low ~ /\.zip$/ && low !~ /(win32|win64|windows|linux)/) {
            if (low ~ /(macos|darwin|osx)/) {
              if (mac_zip == "") mac_zip = u
            } else if (generic_zip == "") {
              generic_zip = u
            }
          }
        } else if (mode == "zipball") {
          if (zipball == "" && u ~ /^https:\/\/(api\.)?github\.com\//) zipball = u
        }
      }
    }
    {
      scan_urls($0, "\"browser_download_url\"[[:space:]]*:[[:space:]]*\"[^\"]*\"", "asset")
      scan_urls($0, "\"zipball_url\"[[:space:]]*:[[:space:]]*\"[^\"]*\"", "zipball")
    }
    END {
      if (generic_zip != "") print generic_zip
      else if (mac_zip != "") print mac_zip
      else if (zipball != "") print zipball
    }
  ' "$1"
}

# 2. Resolve latest GitHub release .zip asset or zipball (or use FALCOTYPE_ZIP_URL override)
RELEASE_TAG=""
ZIP_URL="${FALCOTYPE_ZIP_URL:-}"
if [ -z "$ZIP_URL" ]; then
  log "Checking latest release from GitHub (${REPO})..."
  RELEASE_JSON="$TMP_DIR/release.json"
  if ! curl -fsSL --retry 2 --connect-timeout 20 \
    -H "Accept: application/vnd.github+json" \
    -H "User-Agent: $APP_NAME" \
    "$RELEASES_API" -o "$RELEASE_JSON"; then
    err "Failed to fetch release metadata from $RELEASES_API"
    exit 1
  fi

  RELEASE_TAG="$(json_first_string tag_name "$RELEASE_JSON")"
  ZIP_URL="$(pick_zip_from_release_json "$RELEASE_JSON")"

  if [ -z "$ZIP_URL" ]; then
    err "No release .zip or zipball was found on the latest GitHub release (${RELEASE_TAG:-unknown})."
    exit 1
  fi
fi

# 3. Download and extract release .zip
log "Downloading ${RELEASE_TAG:-latest release}..."
ZIP_FILE="$TMP_DIR/release.zip"
curl -fL --retry 2 --connect-timeout 20 --progress-bar \
  -H "User-Agent: $APP_NAME" \
  "$ZIP_URL" -o "$ZIP_FILE"

EXTRACT_DIR="$TMP_DIR/extracted"
mkdir -p "$EXTRACT_DIR"
log "Extracting archive..."
unzip -q "$ZIP_FILE" -d "$EXTRACT_DIR"

ANCHOR_FILE="$(find "$EXTRACT_DIR" -maxdepth 4 -type f -path '*/falcodist/falcotype_app.py' | head -n 1 || true)"
if [ -z "$ANCHOR_FILE" ]; then
  err "Release archive does not contain falcodist/falcotype_app.py"
  exit 1
fi
SRC_ROOT="$(dirname "$(dirname "$ANCHOR_FILE")")"

# 3b. If the FalcoType zip left the LocalReader-Plus submodule empty (e.g. GitHub zipball),
# fetch the pinned LocalReader-Plus release from GitHub and populate LocalReader-Plus/dist/.
if [ ! -f "$SRC_ROOT/LocalReader-Plus/dist/shared_files.json" ]; then
  READER_REPO="curium-rp/LocalReader-Plus"
  READER_PIN="$(read_py_const READER_PINNED_VERSION "$SRC_ROOT/falcodist/app/config.py")"
  READER_PIN_CLEAN="$(extract_version_num "$READER_PIN")"

  READER_ZIP_URL="${LOCALREADER_ZIP_URL:-}"
  READER_TAG=""
  if [ -z "$READER_ZIP_URL" ]; then
    READER_JSON="$TMP_DIR/reader-release.json"
    READER_FETCHED=0
    if [ -n "$READER_PIN_CLEAN" ]; then
      for try_tag in "v${READER_PIN_CLEAN}" "v-${READER_PIN_CLEAN}" "${READER_PIN_CLEAN}"; do
        if curl -fsSL --retry 2 --connect-timeout 20 \
          -H "Accept: application/vnd.github+json" \
          -H "User-Agent: $APP_NAME" \
          "https://api.github.com/repos/${READER_REPO}/releases/tags/${try_tag}" -o "$READER_JSON" 2>/dev/null; then
          READER_FETCHED=1
          break
        fi
      done
      if [ "$READER_FETCHED" -eq 0 ]; then
        err "Failed to fetch pinned LocalReader-Plus release (v${READER_PIN_CLEAN}) from ${READER_REPO}"
        exit 1
      fi
    else
      if ! curl -fsSL --retry 2 --connect-timeout 20 \
        -H "Accept: application/vnd.github+json" \
        -H "User-Agent: $APP_NAME" \
        "https://api.github.com/repos/${READER_REPO}/releases/latest" -o "$READER_JSON"; then
        err "Failed to fetch LocalReader-Plus release metadata from ${READER_REPO}"
        exit 1
      fi
    fi
    READER_TAG="$(json_first_string tag_name "$READER_JSON")"
    READER_ZIP_URL="$(pick_zip_from_release_json "$READER_JSON")"
    if [ -z "$READER_ZIP_URL" ]; then
      err "No release .zip or zipball was found for ${READER_REPO} (${READER_TAG:-unknown})."
      exit 1
    fi
  fi

  log "Downloading bundled LocalReader Plus (${READER_TAG:-${READER_PIN:-latest}})..."
  READER_ZIP="$TMP_DIR/localreader.zip"
  curl -fL --retry 2 --connect-timeout 20 --progress-bar \
    -H "User-Agent: $APP_NAME" \
    "$READER_ZIP_URL" -o "$READER_ZIP"

  READER_EXTRACT="$TMP_DIR/reader-extracted"
  mkdir -p "$READER_EXTRACT"
  log "Extracting LocalReader Plus..."
  unzip -q "$READER_ZIP" -d "$READER_EXTRACT"

  READER_ANCHOR="$(find "$READER_EXTRACT" -maxdepth 4 -type f -name 'shared_files.json' | while IFS= read -r f; do
    if [ -f "$(dirname "$f")/app/config.py" ]; then
      printf '%s\n' "$f"
      break
    fi
  done)"
  if [ -z "$READER_ANCHOR" ]; then
    err "LocalReader Plus archive does not contain shared_files.json alongside app/config.py"
    exit 1
  fi
  READER_SRC_ROOT="$(dirname "$READER_ANCHOR")"
  rm -rf "$SRC_ROOT/LocalReader-Plus/dist"
  mkdir -p "$SRC_ROOT/LocalReader-Plus/dist"
  cp -R "$READER_SRC_ROOT/." "$SRC_ROOT/LocalReader-Plus/dist/"
fi

if [ ! -f "$SRC_ROOT/LocalReader-Plus/dist/shared_files.json" ]; then
  err "Release archive is missing LocalReader-Plus/dist/shared_files.json."
  exit 1
fi

# 4. Sync code into install folder (strictly preserving .venv, userdata, models, webview_data)
log "Syncing application files to: $INSTALL_DIR"
mkdir -p "$INSTALL_DIR"
set -- \
  --exclude='.git' \
  --exclude='__pycache__' \
  --exclude='/falcodist/.venv' \
  --exclude='/falcodist/userdata' \
  --exclude='/falcodist/webview_data' \
  --exclude='/falcodist/app/models' \
  --exclude='/falcodist/app/devtool.py' \
  --exclude='/falcodist/error.log' \
  --exclude='/LocalReader-Plus/dist/.venv' \
  --exclude='/LocalReader-Plus/dist/userdata' \
  --exclude='/LocalReader-Plus/dist/webview_data' \
  --exclude='/LocalReader-Plus/dist/app/models' \
  --exclude='/LocalReader-Plus/dist/app/devtool.py' \
  --exclude='/LocalReader-Plus/dist/Audio files' \
  --exclude='/LocalReader-Plus/dist/bin' \
  --exclude='/LocalReader-Plus/dist/error.log'
if [ ! -d "$SRC_ROOT/falcodist/falcotype_icons" ]; then
  set -- "$@" --exclude='/falcodist/falcotype_icons'
fi
if [ ! -d "$SRC_ROOT/LocalReader-Plus/dist/localreader_icons" ]; then
  set -- "$@" --exclude='/LocalReader-Plus/dist/localreader_icons'
fi
rsync -a --delete "$@" "$SRC_ROOT/" "$INSTALL_DIR/"

# 5. Ensure uv >= 0.9.17 (required by uv.toml relative exclude-newer)
uv_version_ok() {
  ver_str="$("$1" --version 2>/dev/null || true)"
  [ -n "$ver_str" ] || return 1
  printf '%s\n' "$ver_str" | awk '
    match($0, /[0-9]+\.[0-9]+\.[0-9]+/) {
      split(substr($0, RSTART, RLENGTH), v, ".")
      maj = v[1] + 0; min = v[2] + 0; pat = v[3] + 0
      if (maj > 0 || (maj == 0 && (min > 9 || (min == 9 && pat >= 17)))) exit 0
    }
    { exit 1 }
  '
}

find_uv() {
  for cand in \
    "$HOME/.local/bin/uv" \
    "$HOME/.cargo/bin/uv" \
    "/opt/homebrew/bin/uv" \
    "/usr/local/bin/uv"; do
    if [ -x "$cand" ]; then
      printf '%s\n' "$cand"
      return 0
    fi
  done
  command -v uv 2>/dev/null || true
}

UV_BIN="$(find_uv)"
if [ -n "$UV_BIN" ]; then
  if ! uv_version_ok "$UV_BIN"; then
    log "Updating existing uv..."
    "$UV_BIN" self update >/dev/null 2>&1 || true
    if ! uv_version_ok "$UV_BIN"; then
      UV_BIN=""
    fi
  fi
fi

if [ -z "$UV_BIN" ]; then
  log "Installing uv ($UV_ARCH) into $HOME/.local/bin..."
  mkdir -p "$HOME/.local/bin"
  UV_TAR="$TMP_DIR/uv.tar.gz"
  curl -fsSL --retry 2 --connect-timeout 20 \
    "https://github.com/astral-sh/uv/releases/latest/download/uv-${UV_ARCH}.tar.gz" \
    -o "$UV_TAR"
  UV_EXTRACT="$TMP_DIR/uv-extract"
  mkdir -p "$UV_EXTRACT"
  tar -xzf "$UV_TAR" -C "$UV_EXTRACT"
  FOUND_UV="$(find "$UV_EXTRACT" -type f -name uv | head -n 1 || true)"
  if [ -z "$FOUND_UV" ]; then
    err "Failed to extract uv binary."
    exit 1
  fi
  cp "$FOUND_UV" "$HOME/.local/bin/uv"
  chmod +x "$HOME/.local/bin/uv"
  FOUND_UVX="$(dirname "$FOUND_UV")/uvx"
  if [ -f "$FOUND_UVX" ]; then
    cp "$FOUND_UVX" "$HOME/.local/bin/uvx"
    chmod +x "$HOME/.local/bin/uvx"
  fi
  UV_BIN="$HOME/.local/bin/uv"
fi

# 6. Create .venv if missing and install dependencies (--no-cache)
VENV_ROOT="$INSTALL_DIR/falcodist"
cd "$VENV_ROOT"
if [ ! -x ".venv/bin/python" ]; then
  log "Creating Python 3.13 virtual environment (.venv)..."
  "$UV_BIN" venv --clear --python 3.13
fi

log "Installing Python dependencies via uv (--no-cache)..."
"$UV_BIN" pip install --python ".venv/bin/python" --no-cache --only-binary PyMuPDF --upgrade -r requirements.txt

# 7. Ad-hoc sign bundled .dylib files for Apple Silicon
if command -v codesign >/dev/null 2>&1; then
  find "$INSTALL_DIR" -path '*/.venv' -prune -o -type f -name '*.dylib' -print | while IFS= read -r dylib; do
    codesign --force --sign - "$dylib" >/dev/null 2>&1 || true
  done
fi

# 8. Generate local ~/Applications/FalcoType.app launcher (no Gatekeeper quarantine)
APP_VERSION="$(extract_version_num "$RELEASE_TAG")"
if [ -z "$APP_VERSION" ]; then
  APP_VERSION="$(extract_version_num "$(read_py_const APP_VERSION "$VENV_ROOT/app/config.py")")"
fi
if [ -z "$APP_VERSION" ]; then
  APP_VERSION="1.0.0"
fi

log "Creating macOS app launcher: $APP_BUNDLE"
mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources"

ICON_SRC="$VENV_ROOT/falcotype_icons/macos/$ICON_NAME"
if [ -f "$ICON_SRC" ]; then
  cp "$ICON_SRC" "$APP_BUNDLE/Contents/Resources/$ICON_NAME"
fi

cat > "$APP_BUNDLE/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleExecutable</key>
  <string>${LAUNCHER_BIN_NAME}</string>
  <key>CFBundleIconFile</key>
  <string>${ICON_NAME}</string>
  <key>CFBundleIdentifier</key>
  <string>${BUNDLE_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${APP_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${APP_VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${APP_VERSION}</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
EOF

# Escape single quotes for safe literal embedding in the generated /bin/sh launcher
sh_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

{
  printf '#!/bin/sh\n'
  printf 'APP_NAME=%s\n' "$(sh_quote "$APP_NAME")"
  printf 'APP_DIR=%s\n' "$(sh_quote "$VENV_ROOT")"
  printf 'ENTRY_SCRIPT=%s\n' "$(sh_quote "falcotype_app.py")"
  cat <<'LAUNCHER_EOF'
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
LOG_FILE="$APP_DIR/error.log"

show_crash_alert() {
  exit_code="$1"
  if [ -s "$LOG_FILE" ]; then
    log_tail="$(tail -n 15 "$LOG_FILE" 2>/dev/null || true)"
  else
    log_tail="No output was captured in error.log."
  fi
  if command -v osascript >/dev/null 2>&1; then
    choice="$(osascript - "$APP_NAME" "$exit_code" "$log_tail" <<'APPLESCRIPT' 2>/dev/null || true
on run argv
  set appTitle to item 1 of argv
  set codeStr to item 2 of argv
  set logTail to item 3 of argv
  activate
  set res to display alert (appTitle & " exited unexpectedly (code " & codeStr & ")") message logTail as critical buttons {"Open Log", "OK"} default button "OK"
  return button returned of res
end run
APPLESCRIPT
)"
    if [ "$choice" = "Open Log" ]; then
      open -t "$LOG_FILE" >/dev/null 2>&1 || open "$LOG_FILE" >/dev/null 2>&1 || true
    fi
  fi
}

if ! cd "$APP_DIR"; then
  LOG_FILE="${TMPDIR:-/tmp}/falcotype-launch-error.log"
  printf '[LAUNCHER] Application directory not found: %s\n' "$APP_DIR" > "$LOG_FILE" 2>/dev/null || true
  show_crash_alert 1
  exit 1
fi

PYTHON_BIN="$APP_DIR/.venv/bin/python"
if [ ! -x "$PYTHON_BIN" ]; then
  printf '[LAUNCHER] Python environment not found: %s\nRe-run install.sh to repair the installation.\n' "$PYTHON_BIN" > "$LOG_FILE"
  show_crash_alert 2
  exit 2
fi

"$PYTHON_BIN" -B -u "$APP_DIR/$ENTRY_SCRIPT" > "$LOG_FILE" 2>&1
EXIT_CODE=$?

if [ "$EXIT_CODE" -ne 0 ]; then
  # Skip blocking alert on normal terminal interrupt or OS logout SIGTERM
  if [ "$EXIT_CODE" -ne 130 ] && [ "$EXIT_CODE" -ne 143 ]; then
    show_crash_alert "$EXIT_CODE"
  fi
  exit "$EXIT_CODE"
fi

rm -f "$LOG_FILE"
exit 0
LAUNCHER_EOF
} > "$APP_BUNDLE/Contents/MacOS/$LAUNCHER_BIN_NAME"
chmod +x "$APP_BUNDLE/Contents/MacOS/$LAUNCHER_BIN_NAME"

# Touch bundle root and register with LaunchServices so Finder/Spotlight pick up the app & icon immediately.
touch "$APP_BUNDLE"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ -x "$LSREGISTER" ]; then
  "$LSREGISTER" -f "$APP_BUNDLE" >/dev/null 2>&1 || true
fi

log "Done! ${APP_NAME} (${RELEASE_TAG:-v$APP_VERSION}) installed."
printf '\n  App launcher : %s\n' "$APP_BUNDLE"
printf '  App files    : %s\n' "$INSTALL_DIR"
printf '  Launch now   : open "%s"\n\n' "$APP_BUNDLE"
