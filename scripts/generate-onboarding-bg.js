#!/usr/bin/env node
/* eslint-env node */
/**
 * Generate the onboarding lobby background image with Vertex AI Imagen.
 *
 * Reuses the same Vertex AI credentials as backend/src/llm/llm.service.ts
 * (VERTEX_AI_KEY or GOOGLE_CLOUD_PROJECT + GOOGLE_APPLICATION_CREDENTIALS).
 *
 * Usage:
 *   node scripts/generate-onboarding-bg.js
 *   node scripts/generate-onboarding-bg.js --variant=victory
 */
const fs = require('fs');
const path = require('path');
const { GoogleGenAI, PersonGeneration, SafetyFilterLevel } = require(
  path.resolve(__dirname, '..', 'backend', 'node_modules', '@google', 'genai'),
);

require(path.resolve(__dirname, '..', 'backend', 'node_modules', 'dotenv'))
  .config({ path: path.resolve(__dirname, '..', 'backend', '.env') });

const VARIANT = (process.argv.find(a => a.startsWith('--variant=')) || '').split('=')[1] || 'lobby';

const PROMPTS = {
  lobby: `Photorealistic cinematic editorial poster for a premium football trivia app, vertical 9:16 portrait composition.
A moody collage layered with deep cinematic lighting:
— A floodlit professional football stadium at night as the dominant backdrop, viewed from a low angle near the pitch, with bright stadium lights cutting through atmospheric haze and a glowing pitch in the distance.
— Subtly composited in the foreground: a faded vintage world map with small location pins suggesting global football geography; a stylised tactical chalkboard with arrows and formations; a vintage scoreboard showing match-style numbers; abstract generic football crest shield silhouettes (no real-world club logos or trademarks).
— Silhouettes of generic football players celebrating in the mid-ground, lit from behind by floodlights, faces obscured.
Color palette: deep navy, midnight black, charcoal, with a single iOS-blue accent glow (#007AFF) cutting through the haze.
Cinematic depth of field, 35mm film grain, sports documentary photography style. Premium, intense, competitive mood — the moment before a high-stakes match.
Strictly: no text, no words, no logos of real brands or real teams, no cartoon style, no illustration, no AI gradient blobs.`,

  daily: `Cinematic vintage / archival editorial poster for a daily football trivia, vertical 9:16 portrait composition.
Style: 1960s–1980s sports photojournalism aesthetic, warm sepia and amber tones with deep blacks, visible 35mm film grain, slightly faded edges as if from a printed newspaper or archival match programme.
Subject: an evocative, atmospheric "on this day in football history" tableau —
— A vintage football stadium photographed from the terraces, dim floodlights cutting through low fog, the pitch glowing in the distance.
— Subtly composited in the foreground: the corner of an old leather match-day football, a worn black-and-white printed programme with date columns (numbers blurred / illegible, no readable text), a vintage stopwatch, faint silhouettes of generic football players from a different era.
— A soft sepia haze lifting from the pitch, evoking memory and history.
Color palette: deep charcoal black, midnight navy, warm amber and sepia accents, with one cool iOS-blue glint (#007AFF) catching a metallic edge in the foreground.
Cinematic depth of field, slight vignette, archival photography mood. Premium, nostalgic, prestigious — the feeling of opening a museum archive of football history.
Strictly: no readable text or numbers, no real club crests or team names, no real player faces, no cartoon style, no illustration, no AI gradient blobs.`,

  victory: `Photorealistic cinematic editorial poster, vertical 9:16 portrait composition.
A football stadium at night fully lit with bright floodlights, dramatic light flares cutting through atmospheric haze and confetti drifting in the air.
Silhouettes of generic football players celebrating victory in the mid-ground, arms raised, lit from behind so faces are obscured.
A glowing pitch dominates the lower third; the upper half is sky lit by floodlights with subtle blue glow.
Color palette: deep navy, midnight black, with a single iOS-blue accent glow (#007AFF) and a hint of warm gold from the floodlights.
Cinematic depth of field, 35mm film grain, sports documentary photography style. Triumphant, prestigious mood — the moment of victory.
Strictly: no text, no words, no logos of real brands or real teams, no cartoon style.`,
};

async function main() {
  const vertexKey = process.env.VERTEX_AI_KEY;
  const project = process.env.GOOGLE_CLOUD_PROJECT;
  const location = process.env.GOOGLE_CLOUD_LOCATION || 'us-central1';

  let ai;
  if (vertexKey) {
    ai = new GoogleGenAI({ vertexai: true, apiKey: vertexKey });
    console.log('Using Vertex AI (API key)');
  } else if (project) {
    ai = new GoogleGenAI({ vertexai: true, project, location });
    console.log(`Using Vertex AI (${project}/${location}) [ADC]`);
  } else {
    console.error('No Vertex AI credentials — set VERTEX_AI_KEY or GOOGLE_CLOUD_PROJECT in backend/.env');
    process.exit(1);
  }

  const prompt = PROMPTS[VARIANT];
  if (!prompt) {
    console.error(`Unknown variant: ${VARIANT}. Use lobby, victory, or daily.`);
    process.exit(1);
  }

  console.log(`Generating "${VARIANT}" background…`);

  const res = await ai.models.generateImages({
    model: 'imagen-4.0-generate-001',
    prompt,
    config: {
      numberOfImages: 1,
      aspectRatio: '9:16',
      personGeneration: PersonGeneration.ALLOW_ADULT,
      safetyFilterLevel: SafetyFilterLevel.BLOCK_LOW_AND_ABOVE,
    },
  });

  const img = res.generatedImages?.[0];
  if (!img?.image?.imageBytes) {
    console.error('No image returned. Full response:', JSON.stringify(res, null, 2));
    process.exit(1);
  }

  // The "daily" variant lives at frontend/public/daily-lobby-bg.jpg so that
  // the daily lobby template can reference a stable filename. Other variants
  // continue to use the onboarding-<variant>-bg.jpg pattern.
  const outFilename =
    VARIANT === 'daily' ? 'daily-lobby-bg.jpg' : `onboarding-${VARIANT}-bg.jpg`;
  const outPath = path.resolve(
    __dirname,
    '..',
    'frontend',
    'public',
    outFilename,
  );
  fs.writeFileSync(outPath, Buffer.from(img.image.imageBytes, 'base64'));
  const sizeKb = Math.round(fs.statSync(outPath).size / 1024);
  console.log(`Saved: ${outPath} (${sizeKb} KB)`);
}

main().catch(err => {
  console.error('Generation failed:', err?.message || err);
  if (err?.stack) console.error(err.stack);
  process.exit(1);
});
