#!/usr/bin/env bash
set -euo pipefail

# Converts the built Safari Web Extension (dist/safari) into an Xcode project
# targeting both macOS Safari and iOS/iPadOS Safari.
# Requires macOS with Xcode command-line tools installed.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

npm run build

if ! command -v xcrun >/dev/null 2>&1; then
  echo "Error: xcrun not found. Run this script on macOS with Xcode installed." >&2
  exit 1
fi

OUT_DIR="$ROOT_DIR/dist/safari-xcode"
rm -rf "$OUT_DIR"

xcrun safari-web-extension-converter "$ROOT_DIR/dist/safari" \
  --project-location "$OUT_DIR" \
  --app-name "MultiVox Pimantle" \
  --bundle-identifier "com.xaethyr.multivox-pimantle" \
  --macos-and-ios \
  --no-open

echo ""
echo "Xcode project generated at: $OUT_DIR"
echo "Open the .xcodeproj in Xcode, select your Apple Team for signing, and run on your iPhone/iPad or Mac."
echo "Then enable the extension in iOS Settings -> Safari -> Extensions -> MultiVox Pimantle."
