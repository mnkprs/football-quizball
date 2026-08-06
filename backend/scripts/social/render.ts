/**
 * Renders slide HTML to PNG via headless Chromium.
 *
 * One browser + one page is reused across a whole batch; fonts are inlined so
 * the only network traffic is remote crest images (public Supabase Storage).
 */
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { chromium, type Browser, type Page } from 'playwright';
import { buildFontFaceCss } from './fonts';
import { DIMENSIONS, type Format, type RenderContext } from './templates';

const LOGO_SRC = path.join(
  __dirname,
  '..',
  '..',
  '..',
  'frontend',
  'public',
  'stepover-logo-master.png',
);
const LOGO_CACHE = path.join(__dirname, '..', '..', 'assets', 'social-fonts', 'mark-white.png');

/**
 * The master logomark is black-on-white with heavy padding. Cards are dark, so
 * we trim it and rebuild it as white-on-transparent: the negated luminance of
 * the source becomes the alpha channel, which keeps the mark's antialiasing.
 */
async function buildWhiteMark(): Promise<Buffer> {
  if (fs.existsSync(LOGO_CACHE)) return fs.readFileSync(LOGO_CACHE);

  const trimmed = await sharp(LOGO_SRC).trim().png().toBuffer();
  const { width, height } = await sharp(trimmed).metadata();
  if (!width || !height) throw new Error('Could not read logomark dimensions');

  const alpha = await sharp(trimmed).greyscale().negate().raw().toBuffer();
  const out = await sharp({
    create: { width, height, channels: 3, background: { r: 255, g: 255, b: 255 } },
  })
    .joinChannel(alpha, { raw: { width, height, channels: 1 } })
    .png()
    .toBuffer();

  fs.mkdirSync(path.dirname(LOGO_CACHE), { recursive: true });
  fs.writeFileSync(LOGO_CACHE, out);
  return out;
}

export async function createRenderContext(format: Format): Promise<RenderContext> {
  const fontFaceCss = await buildFontFaceCss();
  const mark = await buildWhiteMark();
  return {
    format,
    fontFaceCss,
    emblemDataUri: `data:image/png;base64,${mark.toString('base64')}`,
  };
}

export class SlideRenderer {
  private browser!: Browser;
  private page!: Page;

  constructor(private readonly format: Format) {}

  async start(): Promise<void> {
    const { width, height } = DIMENSIONS[this.format];
    this.browser = await chromium.launch();
    this.page = await this.browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
  }

  /** Renders one slide and writes it to `outPath`. */
  async render(html: string, outPath: string): Promise<void> {
    await this.page.setContent(html, { waitUntil: 'load' });

    // Fonts are inlined, but decoding still needs a tick; crests come off the CDN.
    await this.page.evaluate(async () => {
      await (document as any).fonts.ready;
      const images = Array.from(document.images);
      await Promise.all(
        images.map((img) =>
          img.complete
            ? img.decode().catch(() => undefined)
            : new Promise<void>((resolve) => {
                img.onload = () => resolve();
                img.onerror = () => resolve();
              }),
        ),
      );
    });

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    await this.page.screenshot({ path: outPath, type: 'png' });
  }

  async stop(): Promise<void> {
    await this.page?.close();
    await this.browser?.close();
  }
}
