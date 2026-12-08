import { offered, type Powers, type RechargeBundle } from '../api/powers';
import { ApiError } from './api';
import { num } from './format';
import type { Pack, PackId, PackState } from './packs';
import { shopSections, type AppPower } from './power-copy';

// shortcut: mirrors STREAK_FREEZE_COST and STREAK_FREEZE_BANK_CAP in backend/src/cosmetics/cosmetics.constants.ts,
// because no endpoint sends them; the server charges its own price. Read them from the server once one does.
export const STREAK_FREEZE_COST = 150;
export const STREAK_FREEZE_MAX = 2;

/** How long a just-bought look holds before the control is offered again (DESIGN.md 7, Money moments). */
export const BOUGHT_MS = 2000;

/** Thousands separators, the same on every phone: 2800 → "2,800". */
export const amount = num;

/** A pack's second line ("500 + 50 bonus"); null when it has no bonus. */
export const bonusLine = ({ base, bonus }: { base: number; bonus: number }) =>
  bonus > 0 ? `${amount(base)} + ${amount(bonus)} bonus` : null;

/** What a pack row draws (DESIGN.md 5.25). */
export type PackLook =
  /** The store's prices are not in yet: a placeholder in the price slot. */
  | { kind: 'loading' }
  /** The price button. `locked`: another pack is being bought. `problem`: the red-tag line, the button buys again. */
  | { kind: 'price'; locked: boolean; problem: string | null }
  | { kind: 'buying' }
  /** No button, gold edge: the purchase is held or may already be paid. `lead` is drawn bold. */
  | { kind: 'note'; lead: string; text: string }
  | { kind: 'done'; points: number };

/** A pack held by Ask to Buy. */
export const WAITING = { lead: 'Waiting for approval.', text: 'Your Stepover Points arrive when it is approved.' };

/** The first sentence of a store message is its lead. */
function splitReason(reason: string): { lead: string; text: string } {
  const end = reason.indexOf('. ');
  return end < 0 ? { lead: reason, text: '' } : { lead: reason.slice(0, end + 1), text: reason.slice(end + 2) };
}

/**
 * `othersBuying`: another pack's purchase is in progress. `doneOver`: this `done` has been shown its ~2 s,
 * so the price button comes back and the pack can be bought again.
 */
export function packLook(
  catalog: 'loading' | 'ready' | 'unavailable',
  state: PackState,
  othersBuying: boolean,
  doneOver: boolean,
): PackLook {
  switch (state.kind) {
    case 'buying':
      return { kind: 'buying' };
    case 'waiting':
      return { kind: 'note', ...WAITING };
    case 'failed':
      // retry false: the player may already have paid, so nothing may offer buying again.
      if (!state.retry) return { kind: 'note', ...splitReason(state.reason) };
      break;
    case 'done':
      if (!doneOver) return { kind: 'done', points: state.points };
  }
  if (catalog === 'loading') return { kind: 'loading' };
  return { kind: 'price', locked: othersBuying, problem: state.kind === 'failed' ? state.reason : null };
}

/** A pack as `useStore()` gives it. */
type StorePack = Pack & { price: string | null; state: PackState };

/** What the Streak Saver sheet offers when the balance is short (DESIGN.md 5.23): one pack, in the Shop's looks. */
export type SaverOffer = { pack: StorePack; look: Extract<PackLook, { kind: 'price' | 'buying' | 'note' }> };

/**
 * The smallest pack that covers `need`, with its look; null when no pack covers it or the App Store has no price for it.
 * `mine`: the pack this sheet bought. A done or a refused (retry) failed of any other pack is not news here, so it shows
 * at rest; a payment received but not confirmed keeps its note wherever it started, so nothing offers paying twice.
 */
export function saverOffer(
  packs: StorePack[],
  catalog: 'loading' | 'ready' | 'unavailable',
  need: number,
  mine: PackId | null,
): SaverOffer | null {
  const pack = packs.find((p) => p.points >= need);
  if (!pack) return null;
  const stale = pack.id !== mine && (pack.state.kind === 'done' || (pack.state.kind === 'failed' && pack.state.retry));
  // doneOver: a credited pack leaves the sheet short only if it did not cover the need; then it is offered again.
  const look = packLook(catalog, stale ? { kind: 'idle' } : pack.state, packs.some((p) => p !== pack && p.state.kind === 'buying'), true);
  if (look.kind === 'loading' || look.kind === 'done' || (look.kind === 'price' && pack.price === null)) return null;
  if (look.kind === 'note' && pack.state.kind === 'waiting') {
    return { pack, look: { ...look, text: 'Your Stepover Points arrive when it is approved, and stay yours after the 10 minutes.' } };
  }
  return { pack, look };
}

/** Whether a pack gets a row: all five while loading, then only those the App Store priced. */
export const packShown = (catalog: 'loading' | 'ready' | 'unavailable', price: string | null) =>
  catalog === 'loading' || price !== null;

/**
 * The Shop's Power racks (DESIGN.md 5.27): each section with the Powers the catalog offers on its mode, and their
 * 1-charge price. A section with none is left out (a server from before Clue: Letter Reveal alone under Logo Quiz).
 */
export function powerSections(catalog: Powers['catalog']): { tag: string; powers: { power: AppPower; price: number }[] }[] {
  return shopSections
    .map(({ tag, mode, powers }) => ({
      tag,
      powers: powers.flatMap((power) => {
        const price = catalog[power]?.bundles[1];
        return offered(catalog, power, mode) && price !== undefined ? [{ power, price }] : [];
      }),
    }))
    .filter((s) => s.powers.length > 0);
}

/** A sheet option's look (DESIGN.md 5.28): one green at most. */
export type OptionLook = { kind: 'main' } | { kind: 'second' } | { kind: 'short'; need: number };

/** `balance` null (unknown): every option is offered and the server decides. */
export function optionLook(bundle: RechargeBundle, price: number, balance: number | null): OptionLook {
  if (balance !== null && balance < price) return { kind: 'short', need: price - balance };
  return bundle === 1 ? { kind: 'main' } : { kind: 'second' };
}

/** The Streak Freeze control's look (DESIGN.md 5.29). `phase`: a request in flight, or the ~2 s after a buy. */
export type FreezeLook = { kind: 'get' } | { kind: 'short'; need: number } | { kind: 'busy' } | { kind: 'bought' } | { kind: 'full' };

export function freezeLook(held: number, balance: number | null, phase: 'rest' | 'busy' | 'bought'): FreezeLook {
  if (phase !== 'rest') return { kind: phase };
  if (held >= STREAK_FREEZE_MAX) return { kind: 'full' };
  if (balance !== null && balance < STREAK_FREEZE_COST) return { kind: 'short', need: STREAK_FREEZE_COST - balance };
  return { kind: 'get' };
}

/** The Streak Freezes held, from a 409 `bank_full` (the bank is already full); otherwise null. */
export function bankFull(e: unknown): number | null {
  if (!(e instanceof ApiError) || e.code !== 'bank_full') return null;
  const banked = (e.body as { banked?: unknown } | null)?.banked;
  return typeof banked === 'number' ? banked : null;
}
