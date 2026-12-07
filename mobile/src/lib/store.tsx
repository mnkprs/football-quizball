import { createPurchaseFlow, useIAP, type Product, type Purchase, type PurchaseFlow, type PurchaseFlowOutcome } from 'expo-iap';
import { createContext, use, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { creditPack, type PackCredit } from '../api/iap';
import { track } from './analytics';
import { useMoney } from './money';
import { PACKS, isEarlierPurchase, isPack, packConfirmation, packState, retryWait, storeErrorState, type Pack, type PackId, type PackState } from './packs';
import { useSession } from './session';

type Store = {
  /** The five packs, cheapest first. `price` is the App Store's text; null while loading, or when the store did not return that pack. */
  packs: (Pack & { price: string | null; state: PackState })[];
  /** `unavailable`: the App Store gave none of the packs (a simulator, no connection, a failed load). */
  catalog: 'loading' | 'ready' | 'unavailable';
  /** Starts the App Store purchase of one pack. Ignored while that pack is already being bought. */
  buy: (productId: PackId) => void;
  /** Loads the packs from the App Store again, and retries crediting any purchase the server has not confirmed yet. */
  reload: () => void;
};

const idle: PackState = { kind: 'idle' };
const PACK_IDS = PACKS.map((p) => p.id);
// Bounds the timed retries of a purchase the server has not confirmed yet; reload, a return to the app and the next launch retry it again.
const MAX_RETRIES = 5;

const StoreContext = createContext<Store>({
  packs: PACKS.map((p) => ({ ...p, price: null, state: idle })),
  catalog: 'loading',
  buy: () => {},
  reload: () => {},
});

export const useStore = () => use(StoreContext);

/** The App Store connection and the Stepover Points pack purchases. Credits only through the server, and finishes a purchase only after it. */
export function StoreProvider({ children }: { children: ReactNode }) {
  const userId = useSession().session?.user.id;
  const { update } = useMoney();
  const [flow, setFlow] = useState<PurchaseFlow<Purchase> | null>(null);
  const [states, setStates] = useState<Partial<Record<PackId, PackState>>>({});
  const [loaded, setLoaded] = useState(false);
  const [loads, setLoads] = useState(0);
  // Packs with a purchase sheet open, and when it was opened; read synchronously so a second tap is refused before a render.
  const busy = useRef(new Map<string, number>());
  // The server's reply per transaction id, from confirming it to the flow publishing the outcome.
  const credits = useRef(new Map<string, PackCredit>());
  // Transaction ids already shown credited: a later "in progress" on a finish retry keeps that look.
  const credited = useRef(new Set<string>());
  const retry = useRef<{ timer?: ReturnType<typeof setTimeout>; tries: number }>({ tries: 0 });
  // The App Store's products, with the price and currency the Shop does not show, for the purchase event.
  const storeProducts = useRef<Product[]>([]);

  const settle = (id: PackId, state: PackState) => {
    busy.current.delete(id);
    setStates((s) => ({ ...s, [id]: state }));
  };

  const onPurchaseFlowOutcome = ({ purchase, status }: PurchaseFlowOutcome<Purchase>) => {
    const pack = PACKS.find((p) => p.id === purchase.productId);
    if (!pack) return;
    const credit = credits.current.get(purchase.id);
    credits.current.delete(purchase.id);
    const wait = retryWait(status);
    if (status.status === 'entitled' && credit) {
      // A finish that keeps failing stays within the bounded retries.
      if (wait === null) retry.current.tries = 0;
      update({ points: credit.remaining_points });
      credited.current.add(purchase.id);
    }
    if (wait !== null && flow && !retry.current.timer && retry.current.tries < MAX_RETRIES) {
      retry.current.tries += 1;
      retry.current.timer = setTimeout(() => {
        retry.current.timer = undefined;
        flow.recoverPurchases().catch(() => {});
      }, wait);
    }
    const startedAt = busy.current.get(pack.id);
    // An older purchase of this pack must not settle the one whose sheet is open now.
    if (startedAt !== undefined && isEarlierPurchase(purchase.transactionDate, startedAt)) return;
    const next = packState(pack, status, credit, credited.current.has(purchase.id));
    if (next) settle(pack.id, next);
  };

  const onPurchaseError = (error: { productId?: string }) => {
    const id = error.productId;
    if (id && isPack(id) && busy.current.has(id)) settle(id, storeErrorState(error));
  };

  const { connected, products, fetchProducts, requestPurchase, reconnect } = useIAP({
    purchaseFlow: flow ?? undefined,
    onPurchaseFlowOutcome,
    onPurchaseError,
    onError: () => {
      if (!connected) setLoaded(true);
    },
  });

  useEffect(() => {
    storeProducts.current = products;
  }, [products]);

  // One flow per player: it confirms with this player's session, and recovers unfinished purchases once the store connects.
  useEffect(() => {
    if (!userId) return;
    const next = createPurchaseFlow({
      isConsumable: isPack,
      confirmWithBackend: async (purchase) => {
        if (!isPack(purchase.productId)) throw new Error('Not a Stepover Points pack');
        // The server does not check refunds, and Apple's refund notice cannot claw back a pack never credited: finish it uncredited.
        if ('revocationDateIOS' in purchase && purchase.revocationDateIOS != null) return { status: 'invalid', reason: 'revoked' };
        // On iOS a purchase's id is its StoreKit transaction id.
        const answer = await creditPack(purchase.productId, purchase.id).then(
          (credit) => ({ credit }),
          (error: unknown) => ({ error }),
        );
        if ('credit' in answer) {
          credits.current.set(purchase.id, answer.credit);
          // Only a first credit is a purchase: a replay was logged when it was new. With no known price (a purchase
          // recovered before the packs loaded) there is no event, rather than a wrong one.
          const pack = PACKS.find((p) => p.id === purchase.productId);
          const product = storeProducts.current.find((p) => p.id === purchase.productId);
          if (pack && answer.credit.idempotent === false && typeof product?.price === 'number' && product.currency) {
            const item = { item_id: pack.id, item_name: `${pack.points} Stepover Points`, price: product.price, quantity: 1 as const };
            track('purchase', { transaction_id: purchase.id, value: product.price, currency: product.currency, items: [item] });
          }
        }
        return packConfirmation(answer);
      },
    });
    setFlow(next);
    const retries = retry.current;
    return () => {
      next.dispose();
      setFlow((f) => (f === next ? null : f));
      clearTimeout(retries.timer);
      retries.timer = undefined;
      retries.tries = 0;
    };
  }, [userId]);

  // iOS can keep the app suspended for days; coming back retries what the server has not confirmed.
  useEffect(() => {
    if (!flow) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      retry.current.tries = 0;
      flow.recoverPurchases().catch(() => {});
    });
    return () => sub.remove();
  }, [flow]);

  useEffect(() => {
    if (!connected) return;
    fetchProducts({ skus: PACK_IDS, type: 'in-app' })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, [connected, fetchProducts, loads]);

  const reload = () => {
    retry.current.tries = 0;
    flow?.recoverPurchases().catch(() => {});
    setLoaded(false);
    if (connected) setLoads((n) => n + 1);
    // Reconnecting sets `connected`, which loads the packs.
    else reconnect().then((ok) => !ok && setLoaded(true));
  };

  const buy = (id: PackId) => {
    if (!isPack(id) || busy.current.has(id)) return;
    if (!flow) return settle(id, { kind: 'failed', reason: 'Your Stepover account is not ready yet.', retry: true });
    busy.current.set(id, Date.now());
    retry.current.tries = 0;
    setStates((s) => ({ ...s, [id]: { kind: 'buying' } }));
    requestPurchase({ request: { apple: { sku: id } }, type: 'in-app' }).then(
      // No purchase and no error: the App Store is holding it (Ask to Buy).
      (purchase) => !purchase && busy.current.has(id) && settle(id, { kind: 'waiting' }),
      (error: unknown) => busy.current.has(id) && settle(id, storeErrorState(error)),
    );
  };

  const packs = PACKS.map((p) => ({
    ...p,
    price: products.find((product) => product.id === p.id)?.displayPrice ?? null,
    state: states[p.id] ?? idle,
  }));
  const catalog = !loaded ? 'loading' : packs.some((p) => p.price) ? 'ready' : 'unavailable';

  return <StoreContext value={{ packs, catalog, buy, reload }}>{children}</StoreContext>;
}
