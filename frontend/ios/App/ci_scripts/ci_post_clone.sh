#!/bin/sh

# ci_post_clone.sh — Xcode Cloud build preparation for StepOvr (football-quizball).
#
# The iOS app is a Capacitor shell. Its web assets (Angular dist/) and CocoaPods
# are intentionally NOT committed, so a fresh clone cannot build until they are
# regenerated. This reproduces the local `npm run cap:sync` pipeline:
#
#   npm ci  ->  Angular production build  ->  cap sync ios  ->  Podfile patch  ->  pod install
#
# Runtime context (per Apple's "Writing custom build scripts" docs):
#   - Xcode Cloud runs this from the ci_scripts/ directory.
#   - Homebrew IS preinstalled, but Node.js and CocoaPods are NOT on the
#     newer macOS Tahoe 26.x images. We install both via brew below.
#   - $CI_WORKSPACE is documented as the repo root but is unreliable on newer
#     Xcode Cloud images (macOS Tahoe 26.x). We derive the frontend dir from
#     this script's own location instead — see Apple Developer Forums #744645.

set -e

# Resolve frontend dir from this script's own location, not $CI_WORKSPACE.
# Script lives at: <repo>/frontend/ios/App/ci_scripts/ci_post_clone.sh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
FRONTEND_DIR="$(cd "$SCRIPT_DIR/../../.." && pwd)"

echo "▸ ci_post_clone starting (FRONTEND_DIR=$FRONTEND_DIR, CI_WORKSPACE=$CI_WORKSPACE)"

# Ensure Homebrew's bin dir is on PATH (Apple Silicon: /opt/homebrew/bin,
# Intel fallback: /usr/local/bin). Xcode Cloud's CI shell doesn't include
# either by default.
if [ -d /opt/homebrew/bin ]; then
  export PATH="/opt/homebrew/bin:$PATH"
fi
if [ -d /usr/local/bin ]; then
  export PATH="/usr/local/bin:$PATH"
fi

echo "▸ Installing Node.js and CocoaPods via Homebrew (not preinstalled on Tahoe 26.x)…"
brew install node cocoapods

echo "▸ Tool versions: node=$(node --version), npm=$(npm --version), pod=$(pod --version)"

cd "$FRONTEND_DIR"

echo "▸ Installing npm dependencies with --ignore-scripts…"
# Why --ignore-scripts: @capacitor/assets transitively depends on sharp@0.32.6,
# whose postinstall tries to download a prebuilt libvips binary from
# release-assets.githubusercontent.com — unreachable from Xcode Cloud's network
# (DNS ENOTFOUND). Sharp is only used by @capacitor/assets to regenerate
# iOS/Android icons locally; the generated icons are already committed, so
# sharp is never invoked at iOS build time and a failed sharp install is fine.
npm ci --ignore-scripts

echo "▸ Applying patch-package patches manually (would normally run via postinstall)…"
npx patch-package

echo "▸ Building Angular production web bundle…"
# The `prebuild` hook (scripts/sync-build-info.js) runs automatically and reads
# the repo-root /VERSION file. Angular's defaultConfiguration is already
# production; we pass it explicitly to match the local cap:sync flow exactly.
npm run build -- --configuration production

echo "▸ Syncing web assets and Capacitor plugins into the iOS project…"
npx cap sync ios

echo "▸ Re-applying CapacitorFirebaseAnalytics subspec fix (cap sync resets it)…"
sed -i.bak "s|pod 'CapacitorFirebaseAnalytics'|pod 'CapacitorFirebaseAnalytics/Analytics'|" ios/App/Podfile
rm ios/App/Podfile.bak

echo "▸ Installing CocoaPods (versions pinned by committed Podfile.lock)…"
cd ios/App
pod install

echo "▸ ci_post_clone complete."
