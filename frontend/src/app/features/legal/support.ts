import { Component, ChangeDetectionStrategy } from '@angular/core';
import { Location } from '@angular/common';
import { RouterLink } from '@angular/router';
import { LobbyHeaderComponent } from '../../shared/lobby-header/lobby-header';
import { environment } from '../../../environments/environment';

/**
 * Public support page — the target of the App Store Connect / Play Console
 * "Support URL" (guideline 1.5). It must resolve on the marketing origin, so
 * `/support` is registered in BOTH the full app routes and the slim landing
 * routes (see app.routes.ts).
 */
@Component({
  selector: 'app-support',
  standalone: true,
  imports: [RouterLink, LobbyHeaderComponent],
  templateUrl: './support.html',
  styleUrl: './legal.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SupportComponent {
  readonly contactEmail = environment.reportEmail;

  constructor(private location: Location) {}
  goBack(): void { this.location.back(); }
}
