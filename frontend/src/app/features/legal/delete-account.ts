import { Component, ChangeDetectionStrategy } from '@angular/core';
import { Location } from '@angular/common';
import { RouterLink } from '@angular/router';
import { LobbyHeaderComponent } from '../../shared/lobby-header/lobby-header';

@Component({
  selector: 'app-delete-account',
  standalone: true,
  imports: [RouterLink, LobbyHeaderComponent],
  templateUrl: './delete-account.html',
  styleUrl: './legal.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DeleteAccountComponent {
  constructor(private location: Location) {}
  goBack(): void { this.location.back(); }
}
