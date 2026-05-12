/**
 * Public API barrel for <so-game-question> and the canvas-aligned
 * refactor pieces (bodies, extras, types).
 *
 * Consumers should import from this barrel rather than reaching into
 * subfolders, e.g.
 *
 *   import {
 *     BodyMcComponent,
 *     QuestionData,
 *     RevealResult,
 *   } from '...path.../game-question';
 *
 * The shell `<so-game-question>` itself lives one level up — this barrel
 * only re-exports the building blocks. Chrome wiring lives in the
 * separate `shared/question-chrome/` barrel.
 */

/* ─── Types ─────────────────────────────────────────────── */
export * from './game-question.types';

/* ─── Chrome — see <so-question-chrome> in `shared/question-chrome/`.
       Consumers wrap <app-game-question> with <so-question-chrome>
       directly and set [hostsChrome]="true" on the shell. ────────── */

/* ─── Bodies (per-category) ─────────────────────────────── */
export { BodyMcComponent }         from './bodies/body-mc/body-mc.component';
export { BodyClassicComponent }    from './bodies/body-classic/body-classic.component';
export { BodyLogoComponent }       from './bodies/body-logo/body-logo.component';
export { BodyHolComponent }        from './bodies/body-hol/body-hol.component';
export { BodyPlayerIdComponent }   from './bodies/body-player-id/body-player-id.component';
export { BodyGuessScoreComponent } from './bodies/body-guess-score/body-guess-score.component';
export { BodyTop5Component }       from './bodies/body-top-5/body-top-5.component';

/* ─── Extras (shell sub-pieces) ─────────────────────────── */
export { GqFiftyFiftyCtaComponent } from './extras/gq-fifty-fifty-cta.component';
export { GqArmedBannerComponent }   from './extras/gq-armed-banner.component';
export { GqLoadingBodyComponent }   from './extras/gq-loading-body.component';
export { GqReportFooterComponent }  from './extras/gq-report-footer.component';
