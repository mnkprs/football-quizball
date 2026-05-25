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
#   - Node.js and CocoaPods are preinstalled on the Xcode Cloud macOS image.
#   - $CI_WORKSPACE is documented as the repo root but is unreliable on newer
#     Xcode Cloud images (macOS Tahoe 26.x). We derive the frontend dir from
#     this script's own location instead — see Apple Developer Forums #744645.

set -e

# Resolve frontend dir from this script's own location, not $CI_WORKSPACE.
# Script lives at: <repo>/frontend/ios/App/ci_scripts/ci_post_clone.sh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
FRONTEND_DIR="$(cd "$SCRIPT_DIR/../../.." && pwd)"

echo "▸ ci_post_clone starting (FRONTEND_DIR=$FRONTEND_DIR, CI_WORKSPACE=$CI_WORKSPACE)"

cd "$FRONTEND_DIR"

echo "▸ Installing npm dependencies (postinstall applies patch-package patches)…"
npm ci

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
