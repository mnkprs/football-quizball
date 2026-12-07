import type { Session } from '@supabase/supabase-js';
import { createContext, use, useEffect, useState, type ReactNode } from 'react';

import { providerOf, sessionRestorer, type Provider } from './account';
import { identify } from './analytics';
import { supabase } from './supabase';

type SessionState = {
  session: Session | null;
  error: string | null;
  retry: () => void;
  /** How the player signed in; null for a Guest (and while there is no session). */
  provider: Provider | null;
  /** `provider === null`. Use this, not `session.user.is_anonymous`, which can stay true after signing in with Apple. */
  guest: boolean;
};

const SessionContext = createContext<SessionState>({ session: null, error: null, retry: () => {}, provider: null, guest: true });

export const useSession = () => use(SessionContext);

/** Restores the saved session, or starts a Guest session when there is none. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restore] = useState(() => sessionRestorer(supabase.auth, setError));

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, next) => {
      setSession(next);
      if (next) setError(null);
      // Signing out, or a session that can no longer be refreshed, drops the player back to a new Guest.
      if (event === 'SIGNED_OUT') void restore();
    });
    void restore();
    return () => data.subscription.unsubscribe();
  }, [restore]);

  // Events follow the player across a switch or a new Guest.
  const userId = session?.user.id ?? null;
  useEffect(() => {
    identify(userId);
  }, [userId]);

  const retry = () => {
    setError(null);
    void restore();
  };

  const provider = providerOf(session?.user);
  return <SessionContext value={{ session, error, retry, provider, guest: provider === null }}>{children}</SessionContext>;
}
