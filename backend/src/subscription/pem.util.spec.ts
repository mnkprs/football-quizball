import { createPrivateKey, generateKeyPairSync } from 'crypto';
import { normalizePrivateKeyPem } from './pem.util';

/** A fresh, well-formed PKCS#8 EC P-256 private key in PEM form. */
function realPkcs8Pem(): string {
  return generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  }) as string;
}

describe('normalizePrivateKeyPem', () => {
  it('passes a well-formed PKCS#8 PEM through as a loadable key', () => {
    const pem = realPkcs8Pem();
    expect(() => createPrivateKey(normalizePrivateKeyPem(pem))).not.toThrow();
  });

  it('repairs a single-line PEM whose newlines were stripped (the Railway bug)', () => {
    const glued = realPkcs8Pem().replace(/\n/g, '');
    // Sanity: the mangled key is genuinely unloadable before normalization.
    expect(() => createPrivateKey(glued)).toThrow();
    expect(() => createPrivateKey(normalizePrivateKeyPem(glued))).not.toThrow();
  });

  it('repairs literal \\n escape sequences', () => {
    const escaped = realPkcs8Pem().replace(/\n/g, '\\n');
    expect(() => createPrivateKey(escaped)).toThrow();
    expect(() =>
      createPrivateKey(normalizePrivateKeyPem(escaped)),
    ).not.toThrow();
  });

  it('strips surrounding double quotes around an escaped key', () => {
    const quoted = `"${realPkcs8Pem().replace(/\n/g, '\\n')}"`;
    expect(() => createPrivateKey(normalizePrivateKeyPem(quoted))).not.toThrow();
  });

  it('re-armors a bare base64 body (no PEM header)', () => {
    const body = realPkcs8Pem()
      .replace('-----BEGIN PRIVATE KEY-----', '')
      .replace('-----END PRIVATE KEY-----', '')
      .replace(/\s+/g, '');
    const out = normalizePrivateKeyPem(body);
    expect(out).toContain('-----BEGIN PRIVATE KEY-----');
    expect(() => createPrivateKey(out)).not.toThrow();
  });

  it('wraps the base64 body at 64 chars', () => {
    const out = normalizePrivateKeyPem(realPkcs8Pem().replace(/\n/g, ''));
    const bodyLines = out.split('\n').filter((l) => l && !l.includes('-----'));
    expect(bodyLines.length).toBeGreaterThan(0);
    for (const line of bodyLines) {
      expect(line.length).toBeLessThanOrEqual(64);
    }
  });

  it('is idempotent — re-normalizing a normalized key still loads', () => {
    const once = normalizePrivateKeyPem(realPkcs8Pem().replace(/\n/g, ''));
    const twice = normalizePrivateKeyPem(once);
    expect(twice).toBe(once);
    expect(() => createPrivateKey(twice)).not.toThrow();
  });

  it('preserves the SEC1 "EC PRIVATE KEY" label when re-wrapping', () => {
    const sec1 = generateKeyPairSync('ec', {
      namedCurve: 'P-256',
    }).privateKey.export({ type: 'sec1', format: 'pem' }) as string;
    const out = normalizePrivateKeyPem(sec1.replace(/\n/g, ''));
    expect(out).toContain('-----BEGIN EC PRIVATE KEY-----');
    expect(() => createPrivateKey(out)).not.toThrow();
  });

  it('returns an empty string unchanged', () => {
    expect(normalizePrivateKeyPem('')).toBe('');
  });
});
