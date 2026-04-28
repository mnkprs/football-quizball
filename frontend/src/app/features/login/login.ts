import { Component, inject, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { Router } from '@angular/router';

@Component({
  selector: 'app-login',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [],
  templateUrl: './login.html',
})
export class LoginComponent implements OnInit {
  private router = inject(Router);

  // The auth sheet must only open from explicit user actions (e.g. top-nav
  // login button or a logged-out CTA tap that calls AuthModalService.open()).
  // Previously this route auto-opened the sheet, which caused it to pop up
  // whenever guards or programmatic redirects landed users on /login → home.
  ngOnInit(): void {
    this.router.navigate(['/'], { replaceUrl: true });
  }
}
