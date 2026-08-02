import { Routes } from '@angular/router';
import { authGuard } from './guards/auth.guard';
import { quizUnlockGuard } from './guards/quiz-unlock.guard';
import { isLandingContext } from './core/landing-mode';

const fullRoutes: Routes = [
  {
    path: '',
    loadComponent: () => import('./layout/shell/shell').then(m => m.ShellComponent),
    children: [
      { path: '', loadComponent: () => import('./features/home/home').then(m => m.HomeComponent) },
      { path: 'today', loadComponent: () => import('./features/today/today').then(m => m.TodayComponent) },
      { path: 'quizzes', loadComponent: () => import('./features/quizzes/quizzes').then(m => m.QuizzesComponent) },
      { path: 'shop', loadComponent: () => import('./features/shop/shop').then(m => m.ShopComponent) },
      { path: 'invite', loadComponent: () => import('./features/invite/invite').then(m => m.InviteComponent) },
      { path: 'news', loadComponent: () => import('./features/news-mode/news-mode').then(m => m.NewsModeComponent) },
      { path: 'mayhem', loadComponent: () => import('./_legacy/mayhem-mode/mayhem-mode').then(m => m.MayhemModeComponent) },
      { path: 'solo', loadComponent: () => import('./features/solo/solo').then(m => m.SoloComponent) },
      { path: 'blitz', loadComponent: () => import('./_legacy/blitz/blitz').then(m => m.BlitzComponent) },
      { path: 'logo-quiz', loadComponent: () => import('./features/logo-quiz/logo-quiz').then(m => m.LogoQuizComponent) },
      // Temporary limited-time mode — UEFA Champions League 2025-26.
      // Remove with the rest of the UCL 2026 mode (see features/ucl-2026/ucl-2026.ts teardown note).
      { path: 'ucl2026', data: { quizKey: 'ucl2026' }, canActivate: [quizUnlockGuard], loadComponent: () => import('./features/ucl-2026/ucl-2026').then(m => m.Ucl2026Component) },
      // Temporary limited-time mode — FIFA World Cup 2026.
      // Remove with the rest of the Mundial 2026 mode (see features/mundial-2026/mundial-2026.ts teardown note).
      { path: 'mundial2026', data: { quizKey: 'mundial2026' }, canActivate: [quizUnlockGuard], loadComponent: () => import('./features/mundial-2026/mundial-2026').then(m => m.Mundial2026Component) },
      { path: 'daily', loadComponent: () => import('./features/daily/daily').then(m => m.DailyComponent) },
      { path: 'leaderboard', loadComponent: () => import('./features/leaderboard/leaderboard').then(m => m.LeaderboardComponent) },
      { path: 'profile', loadComponent: () => import('./features/profile/profile').then(m => m.ProfileComponent) },
      // Drilldown routes — MUST precede `profile/:userId`, otherwise the :userId
      // wildcard swallows "achievements" and "history" and they never match.
      { path: 'profile/achievements', loadComponent: () => import('./features/profile-achievements/profile-achievements').then(m => m.ProfileAchievementsComponent), canActivate: [authGuard] },
      { path: 'profile/history', loadComponent: () => import('./features/profile-history/profile-history').then(m => m.ProfileHistoryComponent), canActivate: [authGuard] },
      { path: 'profile/:userId', loadComponent: () => import('./features/profile/profile').then(m => m.ProfileComponent), canActivate: [authGuard] },
      { path: 'duel', loadComponent: () => import('./features/duel/duel-lobby').then(m => m.DuelLobbyComponent) },
      { path: 'battle-royale', loadComponent: () => import('./_legacy/battle-royale/battle-royale-lobby').then(m => m.BattleRoyaleLobbyComponent) },
      { path: 'analytics', canActivate: [authGuard], loadComponent: () => import('./features/analytics/analytics').then(m => m.AnalyticsComponent) },
      // Online 1v1 lobby lives inside the shell so it gets the top-nav + bottom-nav chrome
      // (matches duel/battle-royale lobbies). The actual play route sits outside the shell.
      { path: 'online-game', loadComponent: () => import('./features/online-game/online-lobby').then(m => m.OnlineLobbyComponent) },
      // /game lives INSIDE the shell so the 2-player lobby (setup phase) keeps the bottom-nav
      // for cross-mode navigation. game.ts uses ShellUiService.hideBottomNav to hide the nav
      // once the player kicks off into loading/board/etc. The component drops its own
      // pt-safe/pb-safe — shell-main owns those insets when top-nav is hidden.
      { path: 'game', loadComponent: () => import('./features/game/game').then(m => m.GameComponent) },
    ],
  },
  // /notifications sits OUTSIDE the shell — its <app-lobby-header> already owns
  // safe-area-inset-top. The shell wrapped it and double-padded the notch.
  { path: 'notifications', canActivate: [authGuard], loadComponent: () => import('./features/notifications/notifications').then(m => m.NotificationsComponent) },
  { path: 'online-game/:id', canActivate: [authGuard], loadComponent: () => import('./features/online-game/online-play').then(m => m.OnlinePlayComponent) },
  { path: 'join/:code', loadComponent: () => import('./features/online-game/join-invite').then(m => m.JoinInviteComponent) },
  { path: 'duel/:id', canActivate: [authGuard], loadComponent: () => import('./features/duel/duel-play').then(m => m.DuelPlayComponent) },
  { path: 'battle-royale/:id', canActivate: [authGuard], loadComponent: () => import('./_legacy/battle-royale/battle-royale-play').then(m => m.BattleRoyalePlayComponent) },
  { path: 'match/:id', canActivate: [authGuard], loadComponent: () => import('./features/match-detail/match-detail').then(m => m.MatchDetailComponent) },
  { path: 'login', loadComponent: () => import('./features/login/login').then(m => m.LoginComponent) },
  { path: 'admin', loadComponent: () => import('./features/admin/admin-dashboard').then(m => m.AdminDashboardComponent) },
  { path: 'admin-legacy', loadComponent: () => import('./features/admin/admin-legacy').then(m => m.AdminLegacyComponent) },
  { path: 'dev/ui-gallery', loadComponent: () => import('./features/dev/ui-gallery/ui-gallery').then(m => m.UiGalleryComponent) },
  { path: 'onboarding', loadComponent: () => import('./features/onboarding/onboarding').then(m => m.OnboardingComponent) },
  { path: 'terms', loadComponent: () => import('./features/legal/terms').then(m => m.TermsComponent) },
  { path: 'privacy', loadComponent: () => import('./features/legal/privacy').then(m => m.PrivacyComponent) },
  { path: 'support', loadComponent: () => import('./features/legal/support').then(m => m.SupportComponent) },
  { path: 'delete-account', loadComponent: () => import('./features/legal/delete-account').then(m => m.DeleteAccountComponent) },
  { path: '**', loadComponent: () => import('./features/not-found/not-found').then(m => m.NotFoundComponent) },
];

const landingRoutes: Routes = [
  { path: '', loadComponent: () => import('./features/landing/landing').then(m => m.LandingComponent) },
  { path: 'terms', loadComponent: () => import('./features/legal/terms').then(m => m.TermsComponent) },
  { path: 'privacy', loadComponent: () => import('./features/legal/privacy').then(m => m.PrivacyComponent) },
  { path: 'support', loadComponent: () => import('./features/legal/support').then(m => m.SupportComponent) },
  { path: 'delete-account', loadComponent: () => import('./features/legal/delete-account').then(m => m.DeleteAccountComponent) },
  { path: '**', redirectTo: '' },
];

// Landing context (marketing host like stepover.xyz, or an explicit landing
// build) serves only the slim landing + legal routes — NOT the full app shell,
// which boots root services that call the backend. See core/landing-mode.ts.
export const routes: Routes = isLandingContext() ? landingRoutes : fullRoutes;
