// Pure, side-effect-free string transforms for propagating the marketing
// version (repo-root MARKETING_VERSION file) into the per-environment and
// per-platform files that would otherwise drift apart.
//
// This module deliberately performs NO file I/O so it can be unit-tested
// directly (see src/app/core/version-sync.spec.ts). scripts/sync-build-info.js
// requires it and owns the actual reads/writes.
//
// Each transform is a surgical regex patch — it rewrites only the single
// version line and preserves everything else in the file (per-env secrets,
// Android versionCode, iOS CURRENT_PROJECT_VERSION, etc.).

/** A marketing version is dotted digits, e.g. "2.3.3". */
const MARKETING_VERSION_RE = /^\d+(?:\.\d+)+$/;

/**
 * @param {string} version
 * @returns {boolean} true when the string looks like a marketing version.
 */
function isValidMarketingVersion(version) {
  return typeof version === 'string' && MARKETING_VERSION_RE.test(version.trim());
}

/**
 * Rewrite the `appVersion: '<old>'` line in an environment.ts source.
 * @param {string} source
 * @param {string} version
 * @returns {string}
 */
function applyEnvVersion(source, version) {
  return source.replace(
    /(appVersion:\s*)'[^']*'/,
    `$1'${version}'`,
  );
}

/**
 * Rewrite the `versionName "<old>"` line in an Android build.gradle source.
 * Leaves `versionCode` (the monotonic CI build counter) untouched.
 * @param {string} source
 * @param {string} version
 * @returns {string}
 */
function applyGradleVersionName(source, version) {
  return source.replace(
    /(versionName\s+)"[^"]*"/,
    `$1"${version}"`,
  );
}

/**
 * Rewrite every `MARKETING_VERSION = <old>;` line in an iOS project.pbxproj
 * source (Debug + Release configs). Leaves `CURRENT_PROJECT_VERSION` (the iOS
 * build counter) untouched.
 * @param {string} source
 * @param {string} version
 * @returns {string}
 */
function applyIosMarketingVersion(source, version) {
  return source.replace(
    /(MARKETING_VERSION\s*=\s*)[^;]+;/g,
    `$1${version};`,
  );
}

/**
 * Read the current marketing version a transform target advertises, so callers
 * can detect drift. Returns null when no version line is present.
 * @param {string} source
 * @param {'env'|'gradle'|'ios'} kind
 * @returns {string | null}
 */
function readVersion(source, kind) {
  const patterns = {
    env: /appVersion:\s*'([^']*)'/,
    gradle: /versionName\s+"([^"]*)"/,
    ios: /MARKETING_VERSION\s*=\s*([^;]+);/,
  };
  const match = source.match(patterns[kind]);
  return match ? match[1].trim() : null;
}

module.exports = {
  isValidMarketingVersion,
  applyEnvVersion,
  applyGradleVersionName,
  applyIosMarketingVersion,
  readVersion,
};
