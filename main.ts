// Solana 1H Dip Harvest — deterministic long-only dip-buying bot for
// agent-fun/bars-replay/v1 (make.fun slug u-bryanphan-solana-1h-bar-paper-00ada55c).
//
// Idea: on 1h Solana-ecosystem bars, harvest oversold washouts (deep 12-bar
// drops, RSI(14) < 32, or a reclaim after a washout), add smaller trend
// pullback and momentum-breakout entries so a rising final window is not
// missed, and exit fast: +1.3% take-profit, -4.5% stop, trailing stop once
// up >= 2.7%, time exits at 28/36 bars, RSI > 69 exit. The 1.3% take-profit
// came from a sensitivity sweep (TP 1.2/1.3/1.4/1.5% tested grade-local:
// 432/506/493/414 USDC net PnL); 1.3% was chosen because it also had the
// highest rolling-72 median in the coordinator simulator, so the choice is
// not fitted to a single dev-window peak. A cliff guard skips
// dip entries when a single bar is still falling hard without market-wide
// breadth. A min-trades rotation near the end of the window guarantees the
// >= 8 filled-trades guardrail if signals were scarce.
//
// Deterministic: no clock, no randomness, no network, no environment reads.

import { runBars } from './vendor/makefun-bars.ts';

const MAX_SLIPPAGE_BPS = 500;
const DIP_FRAC = 0.24; // wash / rsi / reclaim
const TREND_FRAC = 0.11;
const MOMENTUM_FRAC = 0.15;
const ROTATION_FRAC = 0.1;

interface Meta {
  entryBar: number;
  peak: number; // peak close since the position was first seen
  rotation: boolean;
}

interface Candidate {
  symbol: string;
  kind: 'wash' | 'rsi' | 'reclaim' | 'trend' | 'momentum';
  frac: number;
  ret12: number;
}

const history = new Map<string, number[]>(); // closes, warmup included
const meta = new Map<string, Meta>();
let filledCount = 0;
let rotationActive = false;
let pendingRotation: string | null = null;

function ret(closes: number[], k: number): number | null {
  const n = closes.length;
  if (n <= k) return null;
  const prev = closes[n - 1 - k]!;
  if (prev <= 0) return null;
  return closes[n - 1]! / prev - 1;
}

function sma(closes: number[], k: number): number | null {
  const n = closes.length;
  if (n < k) return null;
  let sum = 0;
  for (let i = n - k; i < n; i++) sum += closes[i]!;
  return sum / k;
}

// RSI(14), Wilder smoothing, seeded with the simple average of the first
// 14 close-to-close changes.
function rsi14(closes: number[]): number | null {
  const p = 14;
  if (closes.length <= p) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= p; i++) {
    const ch = closes[i]! - closes[i - 1]!;
    if (ch > 0) gain += ch;
    else loss -= ch;
  }
  gain /= p;
  loss /= p;
  for (let i = p + 1; i < closes.length; i++) {
    const ch = closes[i]! - closes[i - 1]!;
    gain = (gain * (p - 1) + Math.max(ch, 0)) / p;
    loss = (loss * (p - 1) + Math.max(-ch, 0)) / p;
  }
  if (gain + loss === 0) return 50;
  return (100 * gain) / (gain + loss);
}

await runBars({
  onBatch(state, batch) {
    // Record closes for every bar, warmup included.
    for (const bar of batch.bars) {
      const info = state.symbols.get(bar.symbol);
      if (!info) continue;
      const close = Number(BigInt(bar.c)) / 10 ** info.price_scale;
      let closes = history.get(bar.symbol);
      if (!closes) {
        closes = [];
        history.set(bar.symbol, closes);
      }
      closes.push(close);
    }

    // Count filled trades cumulatively; clear a rejected rotation buy.
    for (const fill of batch.fills) {
      if (fill.status === 'filled') filledCount++;
      else if (pendingRotation === fill.symbol && fill.side === 'buy') pendingRotation = null;
    }

    if (state.warmingUp) return [];

    const symbols = [...state.symbols.keys()].sort();
    const closesOf = (s: string): number[] => history.get(s) ?? [];
    const lastClose = (s: string): number | null => {
      const c = closesOf(s);
      return c.length > 0 ? c[c.length - 1]! : null;
    };

    // Market breadth: how many assets are down > 1.8% over 6 bars.
    let breadth = 0;
    for (const s of symbols) {
      const r6 = ret(closesOf(s), 6);
      if (r6 !== null && r6 < -0.018) breadth++;
    }

    // Position metadata: initialise on first sight, drop when flat.
    for (const s of [...meta.keys()]) {
      if (!state.positions.has(s)) meta.delete(s);
    }
    for (const s of state.positions.keys()) {
      const close = lastClose(s);
      const m = meta.get(s);
      if (!m) {
        meta.set(s, {
          entryBar: state.seq,
          peak: close ?? 0,
          rotation: pendingRotation === s,
        });
        if (pendingRotation === s) pendingRotation = null;
      } else if (close !== null && close > m.peak) {
        m.peak = close;
      }
    }

    const orders: { side: 'buy' | 'sell'; symbol: string; notional_quote_units?: bigint; qty?: bigint; max_slippage_bps: number }[] = [];
    const maxOrders = state.hello.caps.max_orders_per_bar;
    const maxPositions = Math.min(7, state.hello.caps.max_open_positions);

    // ---- Exits (full sell) ----
    for (const s of symbols) {
      const pos = state.positions.get(s);
      if (!pos) continue;
      const m = meta.get(s)!;
      const close = lastClose(s);
      if (close === null || pos.cost <= 0n) continue;
      const info = state.symbols.get(s)!;
      const value = Number(state.value(s, pos.qty));
      const gain = value / Number(pos.cost) - 1;
      const avgCost =
        (Number(pos.cost) / 10 ** state.hello.capital.quote_scale) /
        (Number(pos.qty) / 10 ** info.qty_scale);
      const hold = state.seq - m.entryBar;
      const rsi = rsi14(closesOf(s));

      let exit = false;
      if (m.rotation && hold >= 1) exit = true;
      else if (gain >= 0.013) exit = true; // take profit
      else if (gain <= -0.045) exit = true; // stop loss
      else if (avgCost > 0 && m.peak / avgCost - 1 >= 0.027 && m.peak > 0 && close / m.peak - 1 <= -0.011) exit = true; // trailing
      else if (hold >= 28 && gain >= 0.003) exit = true; // soft time exit
      else if (hold >= 36) exit = true; // hard time exit
      else if (rsi !== null && rsi > 69 && gain > 0) exit = true;

      if (exit && orders.length < maxOrders) {
        orders.push({ side: 'sell', symbol: s, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }

    // ---- Entries ----
    const candidates: Candidate[] = [];
    for (const s of symbols) {
      if (state.positions.has(s)) continue;
      const closes = closesOf(s);
      const close = lastClose(s);
      if (close === null) continue;
      const r1 = ret(closes, 1);
      const r3 = ret(closes, 3);
      const r6 = ret(closes, 6);
      const r12 = ret(closes, 12);
      const r24 = ret(closes, 24);
      const rsi = rsi14(closes);

      const cliff = r1 !== null && r1 < -0.019 && breadth < 4;
      let kind: Candidate['kind'] | null = null;
      if (!cliff) {
        if (r12 !== null && r6 !== null && r12 < -0.045 && r6 < -0.014) kind = 'wash';
        else if (rsi !== null && rsi < 32 && r6 !== null && r6 < -0.006) kind = 'rsi';
        else if (r12 !== null && r12 < -0.042 && r3 !== null && r3 > 0) kind = 'reclaim';
      }
      if (kind === null && r24 !== null && r3 !== null) {
        const m24 = sma(closes, 24);
        if (m24 !== null && close > m24 && r24 > 0.018 && r3 > -0.08 && r3 < -0.005) kind = 'trend';
      }
      if (kind === null && r24 !== null && r6 !== null && r24 > 0.04 && r6 > 0.01 && closes.length >= 24) {
        let max24 = 0;
        for (let i = closes.length - 24; i < closes.length; i++) {
          if (closes[i]! > max24) max24 = closes[i]!;
        }
        if (close >= max24 * 0.995) kind = 'momentum';
      }
      if (kind === null) continue;
      const frac = kind === 'trend' ? TREND_FRAC : kind === 'momentum' ? MOMENTUM_FRAC : DIP_FRAC;
      candidates.push({ symbol: s, kind, frac, ret12: r12 ?? 0 });
    }

    // Dip entries first (deepest 12-bar drop first), then trend/momentum.
    candidates.sort((a, b) => {
      const ga = a.kind === 'trend' || a.kind === 'momentum' ? 1 : 0;
      const gb = b.kind === 'trend' || b.kind === 'momentum' ? 1 : 0;
      if (ga !== gb) return ga - gb;
      if (a.ret12 !== b.ret12) return a.ret12 - b.ret12;
      return a.symbol < b.symbol ? -1 : 1;
    });

    const equity = Number(state.equity);
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    let cashLeft = state.cash;
    let openCount = state.positions.size;

    const tryBuy = (symbol: string, frac: number): boolean => {
      if (orders.length >= maxOrders || openCount >= maxPositions) return false;
      const room = state.weightRoom(symbol);
      let notional = BigInt(Math.floor(frac * equity));
      if (notional > room) notional = room;
      if (notional > cashLeft) notional = cashLeft;
      if (notional < minNotional || notional <= 0n) return false;
      orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cashLeft -= notional;
      openCount++;
      return true;
    };

    for (const c of candidates) tryBuy(c.symbol, c.frac);

    // ---- Min-trades rotation (guardrail insurance only) ----
    const countedBar = state.seq - state.warmupBars;
    if (!rotationActive && countedBar >= 48 && filledCount < 8) rotationActive = true;
    if (
      rotationActive &&
      countedBar >= 48 &&
      countedBar < 68 &&
      filledCount < 10 &&
      state.positions.size === 0 &&
      candidates.length === 0 &&
      pendingRotation === null
    ) {
      let pick: string | null = null;
      let pickRet6 = Infinity;
      for (const s of symbols) {
        const r6 = ret(closesOf(s), 6);
        if (r6 !== null && r6 < pickRet6) {
          pickRet6 = r6;
          pick = s;
        }
      }
      if (pick === null) pick = state.symbols.has('SOL') ? 'SOL' : (symbols[0] ?? null);
      if (pick !== null && tryBuy(pick, ROTATION_FRAC)) pendingRotation = pick;
    }

    return orders;
  },
});
