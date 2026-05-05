/**
 * Generate the iOS splash image (Splash.imageset) by:
 *   1. Asking Vertex Imagen for a "Floodlit Arena" atmospheric background
 *   2. Compositing the canonical StepOver brand mark (white silhouette) on top
 *   3. Writing 2732×2732 PNG into all three Splash.imageset slots
 *
 * Run:
 *   cd backend && npx ts-node -r tsconfig-paths/register scripts/generate-ios-splash.ts
 *
 * After running: `cd frontend && npx cap sync ios` to pick up the new asset.
 */
import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { GoogleGenAI } from '@google/genai';

const PROJECT = process.env.GOOGLE_CLOUD_PROJECT;
const API_KEY = process.env.VERTEX_AI_KEY;
const LOCATION = 'us-central1';
const MODEL = 'imagen-3.0-generate-002';

const REPO = path.resolve(__dirname, '..', '..');
const LOGO_PATH = path.join(REPO, 'frontend/public/stepover-logo-master.png');
const SPLASH_DIR = path.join(
  REPO,
  'frontend/ios/App/App/Assets.xcassets/Splash.imageset',
);
const PREVIEW_DIR = path.join(
  __dirname,
  '_splash-output',
  new Date().toISOString().replace(/[:.]/g, '-'),
);

const CANVAS = 2732;
const LOGO_SIZE = 760; // ~28% of canvas — readable at small launch sizes too

// Floodlit Arena atmosphere — backdrop only, no objects, no text. Logo composited locally.
const PROMPT = `
Premium app splash screen background for an iOS sports app. Dark moody nighttime football stadium atmosphere from a low cinematic angle, deep matte black gradient that softens into very dark indigo at the top edges. Soft volumetric floodlight glow from the upper-center fading down, single subtle iOS blue (#007AFF) rim light kissing the upper edge, faint atmospheric haze and lens depth. Clean, generous blank center area with no objects. Photographic, editorial, premium, cinematic. Inspired by the loading screens of Apple's premium first-party sports content.
`.trim();

const NEGATIVE_PROMPT =
  'green pitch, players, soccer ball, crowd, jerseys, goalpost, text, letters, words, numbers, typography, logo, watermark, signature, neon signs, cartoon, low quality, bright daylight, lime green, yellow, rainbow, pride flag';

interface ImagenImage {
  imageBytes?: string;
  mimeType?: string;
  image?: { imageBytes?: string; mimeType?: string };
}

function extractBytes(img: ImagenImage): string | null {
  return img.imageBytes ?? img.image?.imageBytes ?? null;
}

async function buildBackground(ai: GoogleGenAI): Promise<Buffer> {
  console.log(`Requesting backdrop via ${MODEL}…`);
  const response = await ai.models.generateImages({
    model: MODEL,
    prompt: PROMPT,
    config: {
      numberOfImages: 1,
      aspectRatio: '1:1',
      negativePrompt: NEGATIVE_PROMPT,
      personGeneration: 'dont_allow',
      safetyFilterLevel: 'block_only_high',
      addWatermark: false,
    } as Record<string, unknown>,
  });

  const images = (response?.generatedImages ?? []) as ImagenImage[];
  const b64 = images[0] ? extractBytes(images[0]) : null;
  if (!b64) {
    throw new Error(
      'Vertex returned no image bytes — check quota and prompt safety.',
    );
  }

  // Resize to canvas, slight darken multiply so the white logo always reads.
  return sharp(Buffer.from(b64, 'base64'))
    .resize(CANVAS, CANVAS, { fit: 'cover', position: 'center' })
    .modulate({ brightness: 0.85 })
    .png()
    .toBuffer();
}

/**
 * Convert the canonical brand mark (black silhouette on white) into a
 * white-on-transparent PNG sized to LOGO_SIZE.
 *
 * Trick: negate the grayscale of the source — the silhouette becomes white
 * and the white background becomes black — then use that as the alpha
 * channel of a pure-white RGB layer.
 */
async function buildWhiteLogo(): Promise<Buffer> {
  const alpha = await sharp(LOGO_PATH)
    .resize(LOGO_SIZE, LOGO_SIZE, {
      fit: 'contain',
      background: { r: 255, g: 255, b: 255, alpha: 1 },
    })
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .greyscale()
    .negate()
    .raw()
    .toBuffer();

  return sharp({
    create: {
      width: LOGO_SIZE,
      height: LOGO_SIZE,
      channels: 3,
      background: { r: 255, g: 255, b: 255 },
    },
  })
    .joinChannel(alpha, {
      raw: { width: LOGO_SIZE, height: LOGO_SIZE, channels: 1 },
    })
    .png()
    .toBuffer();
}

async function main(): Promise<void> {
  if (!API_KEY && !PROJECT) {
    throw new Error(
      'Set VERTEX_AI_KEY or GOOGLE_CLOUD_PROJECT in backend/.env',
    );
  }
  if (!fs.existsSync(LOGO_PATH)) {
    throw new Error(`Brand mark missing: ${LOGO_PATH}`);
  }
  if (!fs.existsSync(SPLASH_DIR)) {
    throw new Error(`Splash imageset missing: ${SPLASH_DIR}`);
  }

  const ai = API_KEY
    ? new GoogleGenAI({ vertexai: true, apiKey: API_KEY })
    : new GoogleGenAI({ vertexai: true, project: PROJECT, location: LOCATION });

  const [bg, logo] = await Promise.all([buildBackground(ai), buildWhiteLogo()]);

  const splash = await sharp(bg)
    .composite([{ input: logo, gravity: 'center' }])
    .png({ compressionLevel: 9 })
    .toBuffer();

  // Preview copy for the diff/review trail.
  fs.mkdirSync(PREVIEW_DIR, { recursive: true });
  fs.writeFileSync(path.join(PREVIEW_DIR, 'splash.png'), splash);
  fs.writeFileSync(
    path.join(PREVIEW_DIR, 'prompt.txt'),
    `${PROMPT}\n\n--- NEGATIVE ---\n${NEGATIVE_PROMPT}`,
  );

  // Splash.imageset declares three @1x/@2x/@3x slots — Capacitor scaleAspectFills
  // a single 2732² source for all of them; writing the same bytes is fine.
  for (const name of [
    'splash-2732x2732.png',
    'splash-2732x2732-1.png',
    'splash-2732x2732-2.png',
  ]) {
    fs.writeFileSync(path.join(SPLASH_DIR, name), splash);
    console.log(`  ✓ wrote ${name}`);
  }

  console.log(`\nDone. Preview: ${PREVIEW_DIR}/splash.png`);
  console.log('Next: cd frontend && npx cap sync ios');
}

main().catch((e: Error) => {
  console.error('Fatal:', e.message);
  process.exit(1);
});
