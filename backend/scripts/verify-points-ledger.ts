#!/usr/bin/env npx ts-node
/* eslint-disable no-undef */
/**
 * Points-ledger integrity check (Monetization v2 Phase 1 acceptance).
 *
 * For every user with ledger rows, replaying the deltas in id order must land
 * exactly on each row's balance_after, and the final balance_after must equal
 * profiles.stepovr_points (unless the profile has moved without a ledger row —
 * which is exactly the drift this script exists to catch).
 *
 * Run: npx ts-node scripts/verify-points-ledger.ts   (from backend/)
 * Exit code 1 on any mismatch.
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { SupabaseService } from '../src/supabase/supabase.service';

interface LedgerRow {
  id: number;
  user_id: string;
  delta: number;
  balance_after: number;
}

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  const supabase = app.get(SupabaseService);

  const rows: LedgerRow[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.client
      .from('points_ledger')
      .select('id, user_id, delta, balance_after')
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`ledger read failed: ${error.message}`);
    rows.push(...((data ?? []) as LedgerRow[]));
    if (!data || data.length < PAGE) break;
  }

  const byUser = new Map<string, LedgerRow[]>();
  for (const r of rows) {
    (byUser.get(r.user_id) ?? byUser.set(r.user_id, []).get(r.user_id)!).push(
      r,
    );
  }

  let bad = 0;
  for (const [userId, userRows] of byUser) {
    // Rows are already id-ordered; balance_after must chain from row to row.
    let expected: number | null = null;
    for (const r of userRows) {
      if (expected !== null && r.balance_after !== expected + r.delta) {
        console.error(
          `MISMATCH user=${userId} ledger#${r.id}: balance_after=${r.balance_after}, expected ${expected + r.delta}`,
        );
        bad++;
      }
      expected = r.balance_after;
    }

    const { data: profile } = await supabase.client
      .from('profiles')
      .select('stepovr_points')
      .eq('id', userId)
      .maybeSingle();
    const balance = profile?.stepovr_points ?? null;
    if (balance !== null && expected !== null && balance !== expected) {
      console.error(
        `DRIFT user=${userId}: profiles.stepovr_points=${balance}, ledger tail=${expected} (a mutation bypassed the ledger)`,
      );
      bad++;
    }
  }

  console.log(
    `Checked ${rows.length} ledger rows across ${byUser.size} users — ${bad === 0 ? 'OK' : `${bad} problem(s)`}`,
  );
  await app.close();
  if (bad > 0) process.exit(1);
}

void main();
