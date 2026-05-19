// Vitest global setup — runs once per worker before any spec executes.
// Loads zone.js (matches app runtime which still uses Zone-based change
// detection) and initializes the Angular TestBed for jsdom.

import '@analogjs/vitest-angular/setup-zone';
import { setupTestBed } from '@analogjs/vitest-angular/setup-testbed';

setupTestBed({ zoneless: false });
