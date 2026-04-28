import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  BarController,
  LineController,
  Title,
  Tooltip,
  Legend,
} from 'chart.js';
import { AnalyticsApiService, AnalyticsSummary, AnalyticsMode } from '../../core/analytics-api.service';
import { ProService } from '../../core/pro.service';
import { AuthService } from '../../core/auth.service';
import { EloTrajectoryComponent } from './widgets/elo-trajectory';
import { CategoryHeatmapComponent } from './widgets/category-heatmap';
import { DifficultyBreakdownComponent } from './widgets/difficulty-breakdown';
import { EraBreakdownComponent } from './widgets/era-breakdown';
import { LeagueTierBreakdownComponent } from './widgets/league-tier-breakdown';
import { CompetitionTypeBreakdownComponent } from './widgets/competition-type-breakdown';
import { ProTeaserComponent } from './widgets/pro-teaser';

// Chart.js scales/controllers/plugins are registered here (not in main.ts) so the
// ~70 KB Chart.js payload only loads when this lazy route is entered.
let chartJsRegistered = false;
function ensureChartJsRegistered(): void {
  if (chartJsRegistered) return;
  ChartJS.register(
    CategoryScale,
    LinearScale,
    PointElement,
    LineElement,
    BarElement,
    BarController,
    LineController,
    Title,
    Tooltip,
    Legend,
  );
  chartJsRegistered = true;
}

@Component({
  selector: 'app-analytics',
  standalone: true,
  imports: [
    CommonModule,
    EloTrajectoryComponent,
    CategoryHeatmapComponent,
    DifficultyBreakdownComponent,
    EraBreakdownComponent,
    LeagueTierBreakdownComponent,
    CompetitionTypeBreakdownComponent,
    ProTeaserComponent,
  ],
  templateUrl: './analytics.html',
  styleUrls: ['./analytics.css'],
})
export class AnalyticsComponent implements OnInit {
  private readonly api = inject(AnalyticsApiService);
  private readonly pro = inject(ProService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  readonly summary = signal<AnalyticsSummary | null>(null);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly isPro = this.pro.isPro;
  readonly mode = signal<AnalyticsMode>('solo');

  constructor() {
    ensureChartJsRegistered();
  }

  async ngOnInit(): Promise<void> {
    if (!this.auth.session()) {
      this.router.navigate(['/login']);
      return;
    }
    await this.pro.ensureLoaded();
    if (!this.pro.isPro()) {
      this.loading.set(false);
      return;
    }
    await this.loadForMode(this.mode());
  }

  async loadForMode(mode: AnalyticsMode): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const data = await this.api.getMySummary(mode);
      this.summary.set(data);
    } catch (e: unknown) {
      this.error.set(e instanceof Error ? e.message : 'Failed to load analytics');
    } finally {
      this.loading.set(false);
    }
  }

  selectMode(m: AnalyticsMode): void {
    if (m === this.mode()) return;
    this.mode.set(m);
    void this.loadForMode(m);
  }
}
