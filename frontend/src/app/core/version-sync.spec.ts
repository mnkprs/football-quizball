import { describe, it, expect } from 'vitest';

// The pure transforms live in the build script so sync-build-info.js can reuse
// them at prebuild time. The module is side-effect-free CJS; we exercise the
// exact same code the pipeline runs. Path: src/app/core -> ../../../ is the
// frontend root, then scripts/version-sync.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const versionSync = require('../../../scripts/version-sync');

describe('version-sync (marketing version propagation)', () => {
  describe('isValidMarketingVersion', () => {
    it('accepts dotted-digit marketing versions', () => {
      expect(versionSync.isValidMarketingVersion('2.3.3')).toBe(true);
      expect(versionSync.isValidMarketingVersion('10.0')).toBe(true);
      expect(versionSync.isValidMarketingVersion(' 1.2.3 ')).toBe(true);
    });

    it('rejects malformed or non-string values', () => {
      expect(versionSync.isValidMarketingVersion('2')).toBe(false);
      expect(versionSync.isValidMarketingVersion('v2.3.3')).toBe(false);
      expect(versionSync.isValidMarketingVersion('2.3.x')).toBe(false);
      expect(versionSync.isValidMarketingVersion('')).toBe(false);
      expect(versionSync.isValidMarketingVersion(undefined)).toBe(false);
    });
  });

  describe('applyEnvVersion', () => {
    it('rewrites appVersion to the given version and preserves siblings', () => {
      const source = [
        'export const environment = {',
        '  production: true,',
        "  appVersion: '2.2.3',",
        "  apiUrl: 'https://example.com',",
        '};',
      ].join('\n');

      const next = versionSync.applyEnvVersion(source, '2.3.3');

      expect(versionSync.readVersion(next, 'env')).toBe('2.3.3');
      expect(next).toContain("appVersion: '2.3.3'");
      // Surgical: every other line is untouched.
      expect(next).toContain('  production: true,');
      expect(next).toContain("  apiUrl: 'https://example.com',");
      expect(next).not.toContain('2.2.3');
    });

    it('is idempotent — re-applying the same version is a no-op', () => {
      const source = "  appVersion: '2.3.3',";
      expect(versionSync.applyEnvVersion(source, '2.3.3')).toBe(source);
    });
  });

  describe('applyGradleVersionName', () => {
    it('rewrites versionName but leaves versionCode untouched', () => {
      const source = [
        '    defaultConfig {',
        '        versionCode 37',
        '        versionName "2.3.3"',
        '    }',
      ].join('\n');

      const next = versionSync.applyGradleVersionName(source, '2.4.0');

      expect(versionSync.readVersion(next, 'gradle')).toBe('2.4.0');
      expect(next).toContain('versionName "2.4.0"');
      // versionCode (the monotonic CI build counter) must never change.
      expect(next).toContain('versionCode 37');
    });
  });

  describe('applyIosMarketingVersion', () => {
    it('rewrites every MARKETING_VERSION but leaves CURRENT_PROJECT_VERSION', () => {
      const source = [
        '\t\t\t\tCURRENT_PROJECT_VERSION = 30;',
        '\t\t\t\tMARKETING_VERSION = 2.3.3;',
        '\t\t\t\tCURRENT_PROJECT_VERSION = 30;',
        '\t\t\t\tMARKETING_VERSION = 2.3.3;',
      ].join('\n');

      const next = versionSync.applyIosMarketingVersion(source, '2.4.0');

      // Both Debug + Release occurrences are patched.
      expect((next.match(/MARKETING_VERSION = 2\.4\.0;/g) || []).length).toBe(2);
      expect(next).not.toContain('MARKETING_VERSION = 2.3.3;');
      // iOS build counter (analogous to Android versionCode) is preserved.
      expect((next.match(/CURRENT_PROJECT_VERSION = 30;/g) || []).length).toBe(2);
    });
  });

  describe('drift detection', () => {
    it('flags a mismatch between the canonical version and a target file', () => {
      const canonical = '2.3.3';
      const drifted = "  appVersion: '2.2.3',"; // shipped env laggard
      const current = versionSync.readVersion(drifted, 'env');

      expect(current).not.toBe(canonical);

      // After propagation the drift is gone.
      const fixed = versionSync.applyEnvVersion(drifted, canonical);
      expect(versionSync.readVersion(fixed, 'env')).toBe(canonical);
    });
  });
});
