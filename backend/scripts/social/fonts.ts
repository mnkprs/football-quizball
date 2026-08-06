/**
 * Font loader for social card rendering.
 *
 * Cards are rendered in headless Chromium, which has no access to the app's
 * Google Fonts <link>. We fetch each family's woff2 once, cache it under
 * backend/assets/social-fonts/, and inline it as a base64 @font-face so a
 * render is fully deterministic and works offline after the first run.
 */
import * as fs from 'fs';
import * as path from 'path';

const CACHE_DIR = path.join(__dirname, '..', '..', 'assets', 'social-fonts');

/** Chromium UA so the Google Fonts CSS API hands back woff2 rather than ttf. */
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

interface FontSpec {
  /** CSS font-family name used in the templates. */
  family: string;
  weight: number;
  /** Google Fonts `family=` query value, or null when the file ships in-repo. */
  googleQuery: string | null;
  /** Repo-relative source for fonts we already vendor. */
  localSource?: string;
}

const FONTS: FontSpec[] = [
  {
    family: 'Alfa Slab One',
    weight: 400,
    googleQuery: null,
    localSource: path.join(
      __dirname,
      '..',
      '..',
      '..',
      'frontend',
      'public',
      'Alfa_Slab_One',
      'AlfaSlabOne-Regular.ttf',
    ),
  },
  { family: 'Lexend', weight: 400, googleQuery: 'Lexend:wght@400' },
  { family: 'Lexend', weight: 600, googleQuery: 'Lexend:wght@600' },
  { family: 'Lexend', weight: 800, googleQuery: 'Lexend:wght@800' },
  { family: 'Space Grotesk', weight: 700, googleQuery: 'Space+Grotesk:wght@700' },
  { family: 'Inter', weight: 400, googleQuery: 'Inter:wght@400' },
  { family: 'Inter', weight: 600, googleQuery: 'Inter:wght@600' },
];

function cachePath(spec: FontSpec): string {
  const slug = spec.family.toLowerCase().replace(/\s+/g, '-');
  const ext = spec.googleQuery ? 'woff2' : 'ttf';
  return path.join(CACHE_DIR, `${slug}-${spec.weight}.${ext}`);
}

async function fetchGoogleFont(spec: FontSpec): Promise<Buffer> {
  const cssUrl = `https://fonts.googleapis.com/css2?family=${spec.googleQuery}&display=swap`;
  const cssRes = await fetch(cssUrl, { headers: { 'User-Agent': UA } });
  if (!cssRes.ok) {
    throw new Error(`Google Fonts CSS ${cssRes.status} for ${spec.family} ${spec.weight}`);
  }
  const css = await cssRes.text();

  // Prefer the `latin` subset block; Google emits one @font-face per subset.
  const blocks = css.split('/*').filter((b) => b.includes('src:'));
  const latin = blocks.find((b) => b.trimStart().startsWith('latin*')) ?? blocks[blocks.length - 1];
  const match = latin?.match(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/);
  if (!match) throw new Error(`No woff2 URL in Google Fonts CSS for ${spec.family} ${spec.weight}`);

  const fontRes = await fetch(match[1]);
  if (!fontRes.ok) throw new Error(`Font download ${fontRes.status} for ${spec.family}`);
  return Buffer.from(await fontRes.arrayBuffer());
}

/**
 * Ensures every font is cached on disk, then returns a `<style>`-ready block of
 * @font-face rules with the font bytes inlined as data URIs.
 */
export async function buildFontFaceCss(): Promise<string> {
  fs.mkdirSync(CACHE_DIR, { recursive: true });

  const rules: string[] = [];
  for (const spec of FONTS) {
    const dest = cachePath(spec);

    if (!fs.existsSync(dest)) {
      if (spec.googleQuery) {
        process.stderr.write(`  fetching ${spec.family} ${spec.weight}…\n`);
        fs.writeFileSync(dest, await fetchGoogleFont(spec));
      } else {
        if (!spec.localSource || !fs.existsSync(spec.localSource)) {
          throw new Error(`Missing vendored font for ${spec.family}: ${spec.localSource}`);
        }
        fs.copyFileSync(spec.localSource, dest);
      }
    }

    const format = spec.googleQuery ? 'woff2' : 'truetype';
    const mime = spec.googleQuery ? 'font/woff2' : 'font/ttf';
    const b64 = fs.readFileSync(dest).toString('base64');
    rules.push(
      `@font-face{font-family:'${spec.family}';font-style:normal;font-weight:${spec.weight};` +
        `src:url(data:${mime};base64,${b64}) format('${format}');}`,
    );
  }
  return rules.join('\n');
}
