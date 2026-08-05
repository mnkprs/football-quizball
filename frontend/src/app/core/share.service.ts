import { Injectable } from '@angular/core';

export type ShareMode = 'duel' | 'game' | 'battle-royale' | 'invite';

interface SharePayload {
  title: string;
  text: string;
  url: string;
}

const DEEP_LINK_SCHEME = 'stepovr://';

@Injectable({ providedIn: 'root' })
export class ShareService {
  // Share + Clipboard are user-action-only — keep them out of the initial
  // bundle until a share/copy actually fires. Promise cached so concurrent
  // taps share a single dynamic import.
  private shareModule?: Promise<typeof import('@capacitor/share')>;
  private clipboardModule?: Promise<typeof import('@capacitor/clipboard')>;
  private loadShare() {
    return (this.shareModule ??= import('@capacitor/share'));
  }
  private loadClipboard() {
    return (this.clipboardModule ??= import('@capacitor/clipboard'));
  }

  async shareCode(mode: ShareMode, code: string): Promise<void> {
    const payload = this.buildPayload(mode, code);
    try {
      const { Share } = await this.loadShare();
      // Note: only `text` is passed (not `url`) — the deep link is already
      // embedded in `text`. Passing both causes WhatsApp/iMessage to show the
      // URL twice (once in body, once as appended URL preview).
      await Share.share({
        title: payload.title,
        text: payload.text,
        dialogTitle: payload.title,
      });
    } catch (err: unknown) {
      if (this.isUserCancelled(err)) return;
      await this.copyText(payload.text);
    }
  }

  private isUserCancelled(err: unknown): boolean {
    const message = (err as Error)?.message?.toLowerCase() ?? '';
    const name = (err as Error)?.name ?? '';
    return name === 'AbortError'
      || message.includes('cancel')
      || message.includes('dismiss');
  }

  async copyCode(code: string): Promise<boolean> {
    try {
      const { Clipboard } = await this.loadClipboard();
      await Clipboard.write({ string: code });
      return true;
    } catch {
      return false;
    }
  }

  private async copyText(text: string): Promise<void> {
    try {
      const { Clipboard } = await this.loadClipboard();
      await Clipboard.write({ string: text });
    } catch {
      // final fallback: swallow silently — share sheet already handled primary path
    }
  }

  private buildPayload(mode: ShareMode, code: string): SharePayload {
    switch (mode) {
      case 'duel':
        return {
          title: 'Stepover Duel',
          text: `⚔️ I'm challenging you to a Stepover duel!\nTap: ${DEEP_LINK_SCHEME}duel/${code}\nOr use code ${code} in the app.`,
          url: `${DEEP_LINK_SCHEME}duel/${code}`,
        };
      case 'game':
        return {
          title: 'Stepover 1v1',
          text: `🎮 Join my Stepover game!\nTap: ${DEEP_LINK_SCHEME}game/${code}\nOr use code ${code} in the app.`,
          url: `${DEEP_LINK_SCHEME}game/${code}`,
        };
      case 'battle-royale':
        return {
          title: 'Stepover Battle Royale',
          text: `👑 Join my Battle Royale on Stepover!\nTap: ${DEEP_LINK_SCHEME}br/${code}\nOr use code ${code} in the app.`,
          url: `${DEEP_LINK_SCHEME}br/${code}`,
        };
      case 'invite':
        return {
          title: 'Stepover',
          text: `⚽ Come play Stepover with me!\nTap: ${DEEP_LINK_SCHEME}invite\nOr sign up and I'll find you.`,
          url: `${DEEP_LINK_SCHEME}invite`,
        };
    }
  }
}
