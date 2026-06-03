/**
 * Normalize a PEM private key that env-var storage may have mangled.
 *
 * Secret stores and `.env` files routinely strip the newlines out of a
 * multi-line PEM, leaving one of:
 *   - a single glued line:
 *       -----BEGIN PRIVATE KEY-----MIGT...QAB-----END PRIVATE KEY-----
 *   - literal "\n" escape sequences instead of real newlines, and/or
 *   - the whole value wrapped in surrounding quotes.
 *
 * Node's `crypto.createPrivateKey` — used by jsonwebtoken's ES256 signer
 * inside `@apple/app-store-server-library`, and by `jose.importPKCS8` — rejects
 * every one of those shapes with:
 *
 *   "secretOrPrivateKey must be an asymmetric key when using ES256"
 *
 * which surfaces to the user as a failed App Store purchase (the backend can't
 * sign its request to Apple, so receipt validation 400s before it ever runs).
 *
 * This restores a spec-valid PEM (armored header/footer, 64-char base64 body
 * lines). It is idempotent: a correctly-formatted PEM round-trips unchanged in
 * meaning. An unrecognized value is returned untouched so the caller's own
 * validation surfaces a clear error rather than us silently corrupting it.
 */
export function normalizePrivateKeyPem(raw: string): string {
  if (!raw) return raw;

  let key = raw.trim();

  // Strip a single layer of surrounding quotes (common in dashboards / .env).
  if (
    key.length >= 2 &&
    ((key.startsWith('"') && key.endsWith('"')) ||
      (key.startsWith("'") && key.endsWith("'")))
  ) {
    key = key.slice(1, -1).trim();
  }

  // Turn literal escape sequences and CRLF into real newlines.
  key = key
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  // Armored PEM (possibly single-line / glued): pull the label + body back
  // apart and re-wrap. The `\1` backreference forces BEGIN/END labels to match.
  const armored = key.match(
    /-----BEGIN ([A-Z0-9 ]+?)-----([\s\S]*?)-----END \1-----/,
  );
  if (armored) {
    const label = armored[1].trim();
    const body = armored[2].replace(/\s+/g, '');
    return wrapPem(label, body);
  }

  // Bare base64 with no armor — assume a PKCS#8 ".p8" body.
  const bare = key.replace(/\s+/g, '');
  if (bare.length > 0 && /^[A-Za-z0-9+/=]+$/.test(bare)) {
    return wrapPem('PRIVATE KEY', bare);
  }

  // Unrecognized shape — hand it back as-is.
  return raw;
}

function wrapPem(label: string, body: string): string {
  const lines = body.match(/.{1,64}/g) ?? [body];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}
