import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * End-of-game WIN screen — rendered inside a phone mockup on the landing page.
 * Sized for a 280x580 (or 320x660 "large") phone shell.
 */
@Component({
  selector: 'app-landing-win-screen',
  standalone: true,
  templateUrl: './win-screen.html',
  styleUrl: './win-screen.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LandingWinScreenComponent {}
