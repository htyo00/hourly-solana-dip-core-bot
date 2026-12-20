// Hourly Solana dip-core bot (agent-fun/bars-replay/v1, long only,
// deterministic, paper money only).
//
// Why it looks like this, from testing on the kit's frozen dev window
// before writing the bot (a local simulator mirroring the harness fee,
// modelled slippage, constant-product pool impact, 1-bar latency and
// end-of-window flatten; 9 rolling 72-bar folds plus 120 joint
// block-bootstrap copies of the window, half of them sign-flipped so
// rising and falling regimes are both represented):
//
//   - Costs decide. A round trip near the 25% weight cap pays roughly
//     35-50 bps (10 bps fee + 5 bps modelled slippage + pool impact on
//     each side), so this bot only rebalances every 6 bars, ignores
//     target gaps under 2% of equity, and never resizes on noise.
//     Widening the band to 3% tested better on folds but dropped the
//     median fold to 7 trades, under the 8-trade guardrail: rejected.
//   - Exposure is partial on purpose. A staged equal-weight core holds
//     19% of equity from the first tradable bar and 38% from bar 12,
//     across all seven assets. Buy-and-hold is ~100% invested from bar
//     one; in a falling window the uninvested cash is what beats it,
//     and in a rising window the core plus dip entries still take part.
//     Core sizes 35-40% tested as a plateau; 50% was worse on both
//     folds and bootstrap, so 38% sits inside the plateau, not on a
//     dev-window peak.
//   - The active sleeve buys weakness, it does not chase strength.
//     Momentum at 6-24h horizons lost after costs in earlier testing
//     of this template; oversold entries inside the core did not. Every
//     6 bars the three weakest assets whose average 8-bar and 14-bar
//     return is below -3.5% get +15% of equity each (never above the
//     25% cap). Thresholds from -3% to -4% and lookbacks 8/14 to 12/18
//     all tested close; -3.5% with 8/14 was the middle of that plateau
//     and beat the looser -2.5% / 12/18 setting on folds (median margin
//     over buy-and-hold +$240 vs +$138) and bootstrap (62/120 vs 58/120
//     copies ahead). An asset down more than 12% in 8 bars is treated
//     as a crash, not a dip, and skipped. When an asset stops
//     qualifying, its target falls back to the core weight, so the
//     sleeve is sold into the recovery at the next check.
//   - No new sleeve entries after bar 58 of the scored window: with a
//     72-bar final window there is too little time left to earn back a
//     round trip before the harness flattens everything. After the
//     cutoff the bot simply holds.
//   - Orders: sells go out first and buys on the next bar, so a sell's
//     proceeds never fund a same-reply buy. max_slippage_bps is 500:
//     wide enough for a normal hourly move plus impact, tight enough
//     to refuse a fill that gapped far from the close the decision was
//     based on; a refused order is reconsidered at the next check.
//   - Guardrails by construction: the staged core alone is 14 buys of
//     meaningful size, sleeve rotations add more, and partial exposure
//     keeps drawdown far under the 25% limit (median ~2% in testing).
//   - No clock, no environment, no randomness, no network: the two
//     graded runs produce byte-identical action logs.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const CORE_EARLY_BPS = 1_900; // 19% of equity across the universe at first
const CORE_BPS = 3_800; // 38% of equity across the universe from bar 12
const CORE_FULL_BAR = 12;
const DIP_ADD_BPS = 1_500; // +15% of equity per qualifying dip asset
const DIP_MAX = 3;
const DIP_THRESHOLD = -0.035; // average 8/14-bar return below -3.5%
const DIP_CRASH_FLOOR = -0.12; // a >12% 8-bar drop is a crash, not a dip
const CHECK_EVERY = 6; // rebalance checks every 6 bars
const BAND_BPS = 200; // ignore target gaps under 2% of equity
const NO_NEW_SLEEVE_AFTER = 58; // scored-window bar after which only holding
const MAX_SLIPPAGE_BPS = 500;

/** Latest close of every symbol at every batch so far, by seq (null = no bar yet). */
const history = new Map<string, (bigint | null)[]>();
/** Target weights (bps of equity) whose buys wait for the next bar, after sells. */
let pendingBuys: Map<string, number> | null = null;

function ret(hist: (bigint | null)[], barsBack: number): number | null {
  const now = hist[hist.length - 1];
  const then = hist[hist.length - 1 - barsBack];
  if (now === null || now === undefined || then === null || then === undefined || then === 0n) return null;
  return Number(now) / Number(then) - 1;
}

/** Target weight per symbol in bps of equity for this check. */
function targets(state: BarsState, tradeSeq: number): Map<string, number> {
  const symbols = state.hello.symbols.map((s) => s.symbol);
  const coreBps = tradeSeq < CORE_FULL_BAR ? CORE_EARLY_BPS : CORE_BPS;
  const each = Math.floor(coreBps / symbols.length);
  const tgt = new Map<string, number>(symbols.map((s) => [s, each]));

  if (tradeSeq >= CORE_FULL_BAR && tradeSeq <= NO_NEW_SLEEVE_AFTER) {
    const scored: { symbol: string; score: number }[] = [];
    for (const symbol of symbols) {
      const hist = history.get(symbol)!;
      const r8 = ret(hist, 8);
      const r14 = ret(hist, 14);
      if (r8 === null || r8 < DIP_CRASH_FLOOR) continue;
      // With a warm-up the 14-bar return exists early; without one, bar
      // 12-13 checks fall back to the 8-bar return alone.
      scored.push({ symbol, score: r14 === null ? r8 : (r8 + r14) / 2 });
    }
    scored.sort((a, b) => a.score - b.score || (a.symbol < b.symbol ? -1 : 1));
    let added = 0;
    for (const { symbol, score } of scored) {
      if (added >= DIP_MAX) break;
      if (score >= DIP_THRESHOLD) break;
      tgt.set(symbol, Math.min(state.hello.caps.max_weight_bps, each + DIP_ADD_BPS));
      added += 1;
    }
  }
  return tgt;
}

function positionValue(state: BarsState, symbol: string): bigint {
  const p = state.positions.get(symbol);
  return p ? state.value(symbol, p.qty) : 0n;
}

function buys(state: BarsState, tgt: Map<string, number>): OrderInput[] {
  const band = (state.equity * BigInt(BAND_BPS)) / 10_000n;
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  let cash = state.cash;
  const orders: OrderInput[] = [];
  for (const { symbol } of state.hello.symbols) {
    if (orders.length >= state.hello.caps.max_orders_per_bar) break;
    if (state.close(symbol) === null) continue;
    const want = (state.equity * BigInt(tgt.get(symbol) ?? 0)) / 10_000n;
    const have = positionValue(state, symbol);
    if (want - have <= band) continue;
    let amount = want - have;
    const room = state.weightRoom(symbol);
    if (amount > room) amount = room;
    if (amount > cash) amount = cash;
    if (amount < minNotional || amount <= 0n) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
    cash -= amount;
  }
  return orders;
}

function sells(state: BarsState, tgt: Map<string, number>): OrderInput[] {
  const band = (state.equity * BigInt(BAND_BPS)) / 10_000n;
  const orders: OrderInput[] = [];
  for (const { symbol } of state.hello.symbols) {
    if (orders.length >= state.hello.caps.max_orders_per_bar) break;
    const p = state.positions.get(symbol);
    if (!p || p.qty === 0n) continue;
    const want = (state.equity * BigInt(tgt.get(symbol) ?? 0)) / 10_000n;
    const have = positionValue(state, symbol);
    if (have - want <= band || have === 0n) continue;
    // Sell the fraction of the position that brings it to target (all of
    // it when the target is zero); integer truncation keeps qty <= held.
    const qty = want === 0n ? p.qty : (p.qty * (have - want)) / have;
    if (qty === 0n) continue;
    orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const hist = history.get(symbol) ?? [];
      hist.push(state.close(symbol));
      history.set(symbol, hist);
    }
    if (state.warmingUp) return [];
    const tradeSeq = batch.seq - state.warmupBars;

    if (pendingBuys !== null) {
      const orders = buys(state, pendingBuys);
      pendingBuys = null;
      return orders;
    }
    // First tradable bar buys the early core immediately; after that,
    // checks run every CHECK_EVERY bars. Past the sleeve cutoff, hold
    // what we have (the harness flattens at the end) instead of paying
    // to churn.
    if (tradeSeq > NO_NEW_SLEEVE_AFTER) return [];
    if (tradeSeq !== 0 && tradeSeq % CHECK_EVERY !== 0) return [];

    const tgt = targets(state, tradeSeq);
    const sellOrders = sells(state, tgt);
    if (sellOrders.length > 0) {
      pendingBuys = tgt;
      return sellOrders;
    }
    return buys(state, tgt);
  },
});
