// Selective trend/momentum bot for cbBTC/USDC on agent-fun/bars-replay/v1.
//
// The bot answers every batch with at most one order. It reads the hello once,
// then one batch per closed 1-minute bar, and its orders fill at the next bar's
// open. A full-size round trip costs roughly 26 bps in fees, slippage and price
// impact, so the bot trades rarely: it stays in cash through chop and buys only
// when a move is large compared with the recent noise.
//
// Entry (all must hold, on a bar's close, while flat and not cooling down):
//   - the fast EMA (15) is above the slow EMA (90) and the close is above the
//     slow EMA, so the short trend agrees with the long one;
//   - the 45-minute return is above +10 bps, confirming the move is current;
//   - either the 180-minute return clears the larger of +60 bps and 0.8 times
//     the expected 180-minute noise (per-minute EWMA volatility scaled by
//     sqrt(180)), or the 60-minute return is above +50 bps while the
//     180-minute return is still above +10 bps (an earlier trend leg).
// Exit (the whole position, re-evaluated on every bar while held):
//   - hard stop: the close is 80 bps or more below the fill price;
//   - trailing stop: after 15 bars, the close is 100 bps or more below the
//     highest close since the fill;
//   - trend break: the 180-minute return falls below -40 bps;
//   - equity guard: equity is 10% or more below its peak — the position is
//     flattened and entries pause for 180 bars (the race guardrail is 25%).
// Sizing is 80% of equity in a single buy; every order names
// max_slippage_bps 100. After a sell fills, ordinary entries wait 20 bars;
// only a strong long signal (the volatility-scaled 180-minute leg) may
// re-enter sooner.
//
// Everything is incremental O(1) float64 arithmetic in a fixed order, with no
// clock, no randomness and no I/O beyond the protocol, so two runs on the same
// bars produce byte-identical replies.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const FAST_SPAN = 15;
const SLOW_SPAN = 90;
const MOM_LONG_BARS = 180;
const MOM_MID_BARS = 60;
const MOM_SHORT_BARS = 45;
const HISTORY_BARS = MOM_LONG_BARS + 1;

const ENTRY_LONG_MIN_BPS = 60;
const ENTRY_NOISE_MULT = 0.8;
const ENTRY_MID_MIN_BPS = 50;
const ENTRY_MID_LONG_MIN_BPS = 10;
const ENTRY_SHORT_MIN_BPS = 10;

const STOP_BPS = 80;
const TRAIL_BPS = 100;
const TRAIL_AFTER_BARS = 15;
const TREND_BREAK_BPS = 40;

const SIZE_NUM = 80n;
const SIZE_DEN = 100n;
const COOLDOWN_BARS = 20;
const DD_GUARD = 0.1;
const DD_PAUSE_BARS = 180;
const MAX_SLIPPAGE_BPS = 100;

/** The last HISTORY_BARS closes of the traded symbol, oldest first. */
const closes: number[] = [];
let emaFast: number | null = null;
let emaSlow: number | null = null;
/** EWMA of squared 1-minute log returns (per-minute variance). */
let variance: number | null = null;
const VAR_STEP = 1 - Math.exp(-1 / 60);

let barIndex = -1;
let entryPrice: number | null = null;
let entryBar = -1;
let peakSinceEntry = 0;
let peakEquity: number | null = null;
let cooldownUntil = -1;
let pauseUntil = -1;

function ret(barsBack: number): number | null {
  if (closes.length <= barsBack) return null;
  const now = closes[closes.length - 1]!;
  const then = closes[closes.length - 1 - barsBack]!;
  return now / then - 1;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  const symbol = state.hello.symbols[0]!.symbol;

  // Fills of the orders decided on the previous batch arrive with this one:
  // they fix the entry price and start the post-exit cooldown.
  for (const fill of batch.fills) {
    if (fill.symbol !== symbol || fill.status !== 'filled') continue;
    if (fill.side === 'buy') {
      entryPrice = Number(fill.price);
      entryBar = barIndex + 1;
      peakSinceEntry = entryPrice;
    } else {
      entryPrice = null;
      cooldownUntil = barIndex + 1 + COOLDOWN_BARS;
    }
  }

  const bar = batch.bars.find((b) => b.symbol === symbol);
  if (bar === undefined) return [];
  barIndex++;

  const close = Number(bar.c);
  closes.push(close);
  if (closes.length > HISTORY_BARS) closes.shift();
  if (emaFast === null || emaSlow === null) {
    emaFast = close;
    emaSlow = close;
  } else {
    emaFast += (2 / (FAST_SPAN + 1)) * (close - emaFast);
    emaSlow += (2 / (SLOW_SPAN + 1)) * (close - emaSlow);
  }
  if (closes.length >= 2) {
    const prev = closes[closes.length - 2]!;
    const r = Math.log(close / prev);
    variance = variance === null ? r * r : variance + VAR_STEP * (r * r - variance);
  }

  const equity = Number(state.equity);
  if (peakEquity === null || equity > peakEquity) peakEquity = equity;

  if (state.warmingUp) return [];

  const held = state.positions.get(symbol);
  const ddHit = peakEquity !== null && equity <= peakEquity * (1 - DD_GUARD);

  if (held !== undefined) {
    if (entryPrice === null) {
      // A position without a recorded fill (cannot happen in a normal run):
      // recover its average fill price from cost and quantity.
      const s = state.hello.symbols[0]!;
      entryPrice =
        (Number(held.cost) * 10 ** (s.qty_scale + s.price_scale)) /
        (Number(held.qty) * 10 ** state.hello.capital.quote_scale);
      entryBar = barIndex;
      peakSinceEntry = close;
    }
    if (close > peakSinceEntry) peakSinceEntry = close;

    let exit = false;
    if (close / entryPrice - 1 <= -STOP_BPS / 10000) exit = true;
    if (barIndex - entryBar >= TRAIL_AFTER_BARS && close / peakSinceEntry - 1 <= -TRAIL_BPS / 10000) exit = true;
    const momLong = ret(MOM_LONG_BARS);
    if (momLong !== null && momLong < -TREND_BREAK_BPS / 10000) exit = true;
    if (ddHit) {
      exit = true;
      pauseUntil = barIndex + DD_PAUSE_BARS;
    }
    if (!exit) return [];
    return [{ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
  }

  entryPrice = null;
  if (ddHit) pauseUntil = barIndex + DD_PAUSE_BARS;
  if (barIndex < pauseUntil) return [];

  const momLong = ret(MOM_LONG_BARS);
  const momMid = ret(MOM_MID_BARS);
  const momShort = ret(MOM_SHORT_BARS);
  if (momLong === null || momMid === null || momShort === null) return [];
  if (emaFast === null || emaSlow === null || variance === null) return [];
  if (!(emaFast > emaSlow) || !(close > emaSlow)) return [];
  if (!(momShort > ENTRY_SHORT_MIN_BPS / 10000)) return [];

  const noise = Math.sqrt(variance) * Math.sqrt(MOM_LONG_BARS);
  const longBar = Math.max(ENTRY_LONG_MIN_BPS / 10000, ENTRY_NOISE_MULT * noise);
  const strongLong = momLong > longBar;
  const earlyLeg = momMid > ENTRY_MID_MIN_BPS / 10000 && momLong > ENTRY_MID_LONG_MIN_BPS / 10000;
  if (!strongLong && !earlyLeg) return [];
  // The cooldown keeps ordinary re-entries rare, but a strong long signal is
  // allowed through at once: a trailing-stop shakeout inside a trend that is
  // still intact should not leave the bot in cash for 20 bars.
  if (barIndex < cooldownUntil && !strongLong) return [];

  let notional = (state.equity * SIZE_NUM) / SIZE_DEN;
  if (state.cash < notional) notional = state.cash;
  if (notional < BigInt(state.hello.fees.min_notional_quote_units)) return [];
  const weightRoom = state.weightRoom(symbol);
  if (notional > weightRoom) notional = weightRoom;
  if (notional < BigInt(state.hello.fees.min_notional_quote_units)) return [];
  return [{ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS }];
}

await runBars({ onBatch });
