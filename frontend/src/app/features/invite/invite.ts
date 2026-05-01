import { Component, inject, signal, ChangeDetectionStrategy, DestroyRef } from '@angular/core';
import { LanguageService } from '../../core/language.service';
import { ShareService } from '../../core/share.service';

const INVITE_URL = 'stepovr://invite';
const COPIED_RESET_MS = 2000;

@Component({
  selector: 'app-invite',
  standalone: true,
  imports: [],
  templateUrl: './invite.html',
  styleUrl: './invite.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InviteComponent {
  lang = inject(LanguageService);
  private shareService = inject(ShareService);
  private destroyRef = inject(DestroyRef);
  private copiedTimer?: ReturnType<typeof setTimeout>;

  copied = signal(false);

  constructor() {
    this.destroyRef.onDestroy(() => {
      if (this.copiedTimer !== undefined) clearTimeout(this.copiedTimer);
    });
  }

  async copyLink(): Promise<void> {
    const ok = await this.shareService.copyCode(INVITE_URL);
    if (!ok) return;
    this.copied.set(true);
    if (this.copiedTimer !== undefined) clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => this.copied.set(false), COPIED_RESET_MS);
  }

  async share(): Promise<void> {
    await this.shareService.shareCode('invite', '');
  }
}
