import { createContext, use, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import { getLedger } from '../api/points';
import { getPowers, type PowerKey, type Powers } from '../api/powers';
import { getStreakFreezes } from '../api/streak';
import { useSession } from './session';
import { api } from './supabase';

/** null: not loaded yet, or the read failed. Never shown as 0. */
type Wallet = {
  /** The Stepover Points balance. */
  points: number | null;
  /** Charges held; a Power missing from the record has 0. */
  charges: Partial<Record<PowerKey, number>> | null;
  /** Each Power's recharge prices. */
  catalog: Powers['catalog'] | null;
  /** Streak Freezes held (0 to 2). */
  freezes: number | null;
  /** The missed day (UTC, YYYY-MM-DD) the last Streak Freeze covered. Null: none used yet, or unknown. */
  freezeUsedOn: string | null;
};

/** What a server reply said. A charge of -1 (from POST /api/powers/use) means unknown and triggers a re-read. */
export type MoneyUpdate = { points?: number; charges?: Partial<Record<PowerKey, number>>; freezes?: number };

type Money = Wallet & {
  /** False only when the server's feature flags switch Powers off (powers.normal). */
  powersOn: boolean;
  /** Re-reads the balance, charges and Streak Freezes. */
  refresh: () => void;
  update: (reply: MoneyUpdate) => void;
};

const unknown: Wallet = { points: null, charges: null, catalog: null, freezes: null, freezeUsedOn: null };

/** The wallet and the player it belongs to (unset until that player's first read lands). */
type OwnedWallet = Wallet & { userId?: string };

/** A reply applied to `owner`'s wallet. A reply for another player (it landed after a sign-out or switch) changes nothing. */
export function withReply(prev: OwnedWallet, owner: string | undefined, { points, charges, freezes }: MoneyUpdate): OwnedWallet {
  if (!owner || prev.userId !== owner) return prev;
  const known = Object.entries(charges ?? {}).filter(([, n]) => n >= 0);
  return {
    ...prev,
    points: points ?? prev.points,
    // Without a full set to merge into, one count would make the others read as 0.
    charges: prev.charges ? { ...prev.charges, ...Object.fromEntries(known) } : null,
    freezes: freezes ?? prev.freezes,
  };
}

/**
 * Whether a fresh read must follow a reply: replies can land out of order (a pack credit and a Shop spend in flight
 * together, or two uses of one Power), so the server's read has the last word. A charge of -1 also needs one.
 */
export const readAfter = ({ points, charges }: MoneyUpdate) => points !== undefined || Object.keys(charges ?? {}).length > 0;

const MoneyContext = createContext<Money>({ ...unknown, powersOn: true, refresh: () => {}, update: () => {} });

export const useMoney = () => use(MoneyContext);

/** The one source of the player's Stepover Points, Power charges and Streak Freezes. Values change only from server replies. */
export function MoneyProvider({ children }: { children: ReactNode }) {
  const userId = useSession().session?.user.id;
  const [wallet, setWallet] = useState<OwnedWallet>(unknown);
  const [powersOn, setPowersOn] = useState(true);
  const [reads, setReads] = useState(0);
  // Bumped by every update: a read that started before a newer reply is dropped and read again.
  const updates = useRef(0);

  useEffect(() => {
    api<{ powers?: { normal?: boolean } }>('/api/config/feature-flags').then(
      (flags) => setPowersOn(flags.powers?.normal !== false),
      () => {},
    );
  }, []);

  useEffect(() => {
    if (!userId) return;
    let live = true;
    const started = updates.current;
    const settle = <T,>(p: Promise<T>) => p.catch(() => null);
    // GET /api/powers also writes the starter charges, so they exist before the first use.
    Promise.all([settle(getLedger(1)), settle(getPowers()), settle(getStreakFreezes(userId))]).then(
      ([ledger, powers, freezes]) => {
        if (!live) return;
        if (updates.current !== started) return setReads((n) => n + 1);
        setWallet((prev) => {
          // A failed read keeps what this player's last good read said; a new player starts unknown.
          const old = prev.userId === userId ? prev : unknown;
          return {
            userId,
            points: ledger?.balance ?? old.points,
            charges: powers?.charges ?? old.charges,
            catalog: powers?.catalog ?? old.catalog,
            freezes: freezes?.banked ?? old.freezes,
            freezeUsedOn: freezes ? freezes.last_freeze_used_on : old.freezeUsedOn,
          };
        });
      },
    );
    return () => {
      live = false;
    };
  }, [userId, reads]);

  // Stable, so a screen can list it in a useFocusEffect callback's deps.
  const refresh = useCallback(() => setReads((n) => n + 1), []);

  // Bound to this render's player: a caller keeps the `update` of the render it sent its request from.
  const update = (reply: MoneyUpdate) => {
    updates.current += 1;
    setWallet((prev) => withReply(prev, userId, reply));
    if (readAfter(reply)) refresh();
  };

  // Another player's values never show (sign-out starts a new Guest).
  const { userId: owner, ...values } = wallet;
  const current = owner === userId ? values : unknown;

  return <MoneyContext value={{ ...current, powersOn, refresh, update }}>{children}</MoneyContext>;
}
