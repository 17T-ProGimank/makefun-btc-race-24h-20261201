// Ratchet Rider — a cbBTC trend bot for agent-fun/bars-replay/v1.
//
// The 24-hour, 1-minute cbBTC tape is mostly chop with a few multi-hour legs.
// Fast scalpers bleed out here: on the dev window a 5-bar momentum scalper
// loses about $36 and a 10-bar one about $5, because a full-size round trip
// costs ~26 bps in fees, slippage and pool impact while the wiggles it chases
// are smaller than that. Mean reversion loses too. So this bot does the
// opposite of busy: it waits for a real leg, rides it with the whole stack,
// and lets the exit rules — not the clock — decide when the leg is over.
//
//   Entry: the close is at least 40 bps above the close 30 bars ago
//     (a 30-minute return of +0.40%). One position only, full cash.
//   Exit: the whole position when the close falls below a trailing stop
//     under the highest close since entry — 200 bps normally, tightened to
//     80 bps once the position is 200 bps in profit (the ratchet: a winner
//     gets less room to give back) — or 150 bps below the entry fill (hard
//     stop), or after 600 bars held (10 hours, a stale leg). Half the
//     position is banked once it is 400 bps in profit, so a big leg pays
//     something even if the rest later retraces to the trail.
//   Guards: no new entry after bar 1400 (a fill that late only pays fees
//     into the final flatten), and a small $250 fallback entry on a +25 bps
//     30-bar return if nothing has traded by bar 1200, so a quiet day still
//     meets the 1-trade guardrail instead of finishing flat at $0.
//
// Everything is a pure function of the bars and fills the harness has sent:
// no clock, no environment, no randomness, so two runs on the same bars send
// byte-identical orders. The wire client below is written for this bot only:
// it reads one JSON line per batch from stdin and answers with exactly one
// reply echoing the batch's seq, with client ids o1, o2, ... in order.

import { createInterface } from "node:readline";

const PROTOCOL = "agent-fun/bars-replay/v1";
const SYMBOL = "CBBTC";

// --- tuned parameters (see methodology.md for the sweep) ---
const MOM_BARS = 30; // lookback for the momentum return, in bars
const MOM_ENTRY_BPS = 40; // 30-bar return that opens a full-size position
const TRAIL_LOOSE_BPS = 200; // trailing stop while the trade is young
const TRAIL_TIGHT_BPS = 80; // trailing stop once the trade is in profit
const RATCHET_BPS = 200; // profit above entry that tightens the trail
const TAKE_BPS = 400; // profit above entry that banks half the position
const STOP_BPS = 150; // hard stop below the entry fill price
const MAX_HOLD_BARS = 600; // give up on a leg after this many bars
const NO_ENTRY_AFTER_BARS = 1400; // stop opening near the end of the window
const FALLBACK_AFTER_BARS = 1200; // quiet-day fallback starts here
const FALLBACK_MOM_BPS = 25; // weaker trigger for the fallback entry
const FALLBACK_SIZE_USDC = 250; // small size: the fallback only buys eligibility
const MAX_SLIPPAGE_BPS = 100; // 1% past the close the order was decided on
const MAX_ORDERS_PER_BAR = 16;

const MICRO_PER_USDC = 1_000_000n;

// ---------------------------------------------------------------- wire types

interface HelloSymbol {
  symbol: string;
  mint: string;
  price_scale: number;
  qty_scale: number;
}
interface Hello {
  type: "hello";
  protocol: string;
  seed: string;
  symbols: HelloSymbol[];
  capital: { quote: string; quote_scale: number; quote_units: string };
  bar_interval: string;
  first_close_ms: number;
  caps: { max_open_positions: number; max_orders_per_bar: number; max_weight_bps: number };
  fees: { fee_bps: number; slippage_bps: number; min_notional_quote_units: string };
  latency_bars: number;
  warmup_bars?: number;
}
interface Bar {
  symbol: string;
  t: number;
  o: string;
  h: string;
  l: string;
  c: string;
  v: string | null;
  o_depth: string[];
  c_depth: string[];
}
interface Fill {
  client_id: string;
  symbol: string;
  side: "buy" | "sell";
  status: "filled" | "rejected";
  reason: string | null;
  decided_bar: number;
  fill_bar: number;
  price: string;
  qty: string;
  notional_quote_units: string;
  fee_quote_units: string;
}
interface Account {
  cash_quote_units: string;
  positions: { symbol: string; qty: string; cost_quote_units: string }[];
  equity_quote_units: string;
}
interface Batch {
  type: "batch";
  seq: number;
  t: number;
  bars: Bar[];
  fills: Fill[];
  account: Account;
}
interface Done {
  type: "done";
  seq: number;
  reason: string;
  account: Account;
}
type WireOrder =
  | {
      side: "buy";
      client_id: string;
      symbol: string;
      notional_quote_units: string;
      max_slippage_bps: number;
    }
  | {
      side: "sell";
      client_id: string;
      symbol: string;
      qty: string;
      max_slippage_bps: number;
    };

// ---------------------------------------------------------------- bookkeeping

/** Basis points of (now / then - 1). Both prices are in USD. */
function returnBps(now: number, then: number): number {
  return ((now - then) / then) * 10000;
}

/** The bot's own bookkeeping for the one position it can hold. */
const book = {
  /** Closes in USD, oldest first; only the last MOM_BARS + 1 are kept. */
  closes: [] as number[],
  /** How many CBBTC bars have been seen (drives the late-window guards). */
  barsSeen: 0,
  /** Volume-weighted entry fill price in USD, 0 while flat. */
  entryPx: 0,
  /** BTC held at the last fill, in whole coins. */
  heldQty: 0,
  /** Highest close since entry, in USD, 0 while flat. */
  peakPx: 0,
  /** Batches held since the entry fill. */
  holdBars: 0,
  /** Buy fills so far: the fallback only fires when this is still 0. */
  buyFills: 0,
  /** Whether this position already banked half at TAKE_BPS. */
  tookPartial: false,
};

/** The 30-bar return in bps, or null until enough closes exist. */
function momentumBps(): number | null {
  if (book.closes.length <= MOM_BARS) return null;
  const now = book.closes[book.closes.length - 1];
  const then = book.closes[book.closes.length - 1 - MOM_BARS];
  return returnBps(now, then);
}

// ---------------------------------------------------------------- the bot

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
let hello: Hello | null = null;
let priceScale = 5;
let qtyScale = 8;
let minNotional = 1_000_000n;
let maxOrders = MAX_ORDERS_PER_BAR;
let nextClientId = 1;

function clientId(): string {
  return `o${nextClientId++}`;
}

/** Fold a batch's fills into the book (entry price, peak, hold time). */
function applyFills(batch: Batch): void {
  for (const fill of batch.fills) {
    if (fill.symbol !== SYMBOL || fill.status !== "filled") continue;
    const px = Number(fill.price) / 10 ** priceScale;
    const qty = Number(fill.qty) / 10 ** qtyScale;
    if (fill.side === "buy") {
      const total = book.heldQty + qty;
      book.entryPx =
        total > 0 ? (book.entryPx * book.heldQty + px * qty) / total : px;
      book.heldQty = total;
      book.peakPx = Math.max(book.peakPx, px);
      book.holdBars = 0;
      book.buyFills += 1;
    } else {
      book.heldQty = Math.max(0, book.heldQty - qty);
      if (book.heldQty === 0) {
        book.entryPx = 0;
        book.peakPx = 0;
        book.holdBars = 0;
        book.tookPartial = false;
      } else {
        // A sell that leaves a position behind is the partial take going
        // through; only then is it marked, so a rejected partial is retried
        // on the next batch instead of being forgotten.
        book.tookPartial = true;
      }
    }
  }
}

/** Decide the orders for one batch. Cash and held quantity come from the harness account. */
function decide(batch: Batch): WireOrder[] {
  applyFills(batch);
  const bar = batch.bars.find((b) => b.symbol === SYMBOL);
  if (bar === undefined) return [];
  const close = Number(bar.c) / 10 ** priceScale;
  book.closes.push(close);
  if (book.closes.length > MOM_BARS + 1) book.closes.shift();
  book.barsSeen += 1;

  const cash = BigInt(batch.account.cash_quote_units);
  const held = batch.account.positions.find((p) => p.symbol === SYMBOL);
  const heldQty = held === undefined ? 0n : BigInt(held.qty);
  const holding = heldQty > 0n;
  if (holding) book.holdBars += 1;
  if (holding && close > book.peakPx) book.peakPx = close;

  const orders: WireOrder[] = [];
  const mom = momentumBps();

  if (holding) {
    const peak = book.peakPx > 0 ? book.peakPx : close;
    const entry = book.entryPx > 0 ? book.entryPx : close;
    const fromEntryBps = returnBps(close, entry);
    // Give-back measured against the peak, as the sweep that tuned these
    // numbers did: (peak - close) / peak, not over the close.
    const giveBackBps = ((peak - close) / peak) * 10000;
    const trailBps =
      fromEntryBps >= RATCHET_BPS ? TRAIL_TIGHT_BPS : TRAIL_LOOSE_BPS;
    const trailingHit = giveBackBps >= trailBps;
    const stopHit = fromEntryBps <= -STOP_BPS;
    const staleHit = book.holdBars >= MAX_HOLD_BARS;
    if (trailingHit || stopHit || staleHit) {
      orders.push({
        side: "sell",
        client_id: clientId(),
        symbol: SYMBOL,
        qty: heldQty.toString(),
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
      return orders;
    }
    if (!book.tookPartial && fromEntryBps >= TAKE_BPS) {
      // tookPartial is only set when the partial fill is observed (see
      // applyFills), so a rejected partial is sent again next batch.
      const halfQty = heldQty / 2n;
      if (halfQty > 0n) {
        orders.push({
          side: "sell",
          client_id: clientId(),
          symbol: SYMBOL,
          qty: halfQty.toString(),
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
    }
    return orders;
  }

  // Flat: look for a leg, unless the window is nearly over.
  if (book.barsSeen > NO_ENTRY_AFTER_BARS || mom === null) return [];
  const fullTrigger = mom >= MOM_ENTRY_BPS;
  const fallbackTrigger =
    book.buyFills === 0 &&
    book.barsSeen >= FALLBACK_AFTER_BARS &&
    mom >= FALLBACK_MOM_BPS;
  if (!fullTrigger && !fallbackTrigger) return [];
  const sizeUsdc = fullTrigger
    ? cash
    : FALLBACK_SIZE_USDC * MICRO_PER_USDC;
  const notional = sizeUsdc < cash ? sizeUsdc : cash;
  if (notional < minNotional) return [];
  orders.push({
    side: "buy",
    client_id: clientId(),
    symbol: SYMBOL,
    notional_quote_units: notional.toString(),
    max_slippage_bps: MAX_SLIPPAGE_BPS,
  });
  return orders;
}

for await (const line of lines) {
  if (line.trim() === "") continue;
  const msg = JSON.parse(line) as Hello | Batch | Done;
  if (msg.type === "hello") {
    hello = msg;
    const meta = msg.symbols.find((s) => s.symbol === SYMBOL);
    if (meta !== undefined) {
      priceScale = meta.price_scale;
      qtyScale = meta.qty_scale;
    }
    minNotional = BigInt(msg.fees.min_notional_quote_units);
    maxOrders = msg.caps.max_orders_per_bar;
    continue;
  }
  if (msg.type === "done") break;
  if (msg.type !== "batch" || hello === null) {
    throw new Error(`unexpected message before hello: ${msg.type}`);
  }
  if (hello.warmup_bars !== undefined && msg.seq < hello.warmup_bars) {
    process.stdout.write(
      JSON.stringify({ type: "reply", seq: msg.seq, orders: [] }) + "\n",
    );
    continue;
  }
  let orders = decide(msg);
  if (orders.length > maxOrders) orders = orders.slice(0, maxOrders);
  process.stdout.write(
    JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n",
  );
}
