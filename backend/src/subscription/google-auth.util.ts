import { google } from 'googleapis';

/**
 * Build a GoogleAuth client for the Play Developer (androidpublisher) API.
 *
 * Extracted from IapValidationService.getGoogleAuthClient so the Voided
 * Purchases poller can reuse the exact same credential handling instead of
 * duplicating it. `serviceAccountKey` is the raw GOOGLE_SERVICE_ACCOUNT_KEY
 * value: either the service-account JSON itself (env var) or a path to a
 * file containing it.
 *
 * The androidpublisher scope covers receipt validation AND
 * purchases.voidedpurchases.list — no extra Google-side grant is needed.
 */
export async function createGoogleAuth(serviceAccountKey: string) {
  if (!serviceAccountKey) {
    throw new Error('Google service account key not configured');
  }

  let credentials: any;
  try {
    // Try parsing as JSON string first (env var)
    credentials = JSON.parse(serviceAccountKey);
  } catch {
    // If not JSON, treat as file path
    const fs = await import('fs');
    const raw = fs.readFileSync(serviceAccountKey, 'utf-8');
    credentials = JSON.parse(raw);
  }

  return new google.auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/androidpublisher'],
  });
}
