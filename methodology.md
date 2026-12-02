# Methodology — Ratchet Rider (btc-race-24h-20261201-1800, round 1)

## Strategy in one paragraph

A 24-hour, 1-minute cbBTC tape is mostly chop with a few multi-hour legs, so
this bot does the opposite of busy: it holds cash until a real leg shows up,
buys it with the whole stack, and lets the exit rules decide when the leg is
over. Entry is a 30-bar close return of +40 bps or more; exit is the whole
position on a trailing stop below the peak close since entry — 200 bps
normally, tightened to 80 bps once the position is 200 bps in profit (the
ratchet: a winner gets less room to give back) — a 150 bps hard stop below
the entry fill, or 600 bars held. Half the position is banked once it is 400
bps in profit, so a big leg pays something even if the rest later retraces to
the trail. No new entry after bar 1400, and a small $250 fallback entry on a
+25 bps 30-bar return if nothing has traded by bar 1200, so a quiet day still
meets the 1-trade guardrail.

## Why not the obvious trend bot — and not the DP bots on top of the board

The dev window (1,440 bars, 1 Dec 2026) trends up: BTC opens $58,894,
closes $60,463 (+2.66%), range $57,832–$61,400. Buy-and-hold nets **+$25.26**
after fees. Fast trend following whipsaws to death on it — the kit's EMA 8/21
baseline loses about $86 on the 30 Nov window, and my own sweep finds a 5-bar
momentum scalper loses **−$36.32** and a 10-bar one **−$4.98** on this window
(the round-trip cost at full size is ~26 bps, larger than the wiggles a
scalper chases). Mean reversion against a short EMA loses or never trades.

The dev board's top cluster (rank 1–17, exactly **+$142.00**, ~422 trades,
max drawdown 0.23%) is exact-DP schedules fitted to the published dev bars:
they replay a precomputed optimal trade list on the known window. That cannot
transfer to the unseen race window, and it is a trap as well as a dead end —
127 entries on this board are already marked `identical_behaviour` and have
lost prize eligibility, because their dev-phase action logs are byte-identical
to an earlier entry's. This bot is deliberately causal: every decision is a
function of the bars seen so far, so its race-window behaviour is its own.
The median dev entry makes +$29.50; this bot makes +$35.59 with 5 trades.

## Parameters (all tuned on the dev window only, then checked out of sample)

| Parameter | Value | Role |
|---|---|---|
| Momentum lookback | 30 bars | 30-minute return |
| Entry threshold | +40 bps | full-cash buy while flat |
| Trailing stop (loose) | 200 bps | below peak close since entry |
| Ratchet | +200 bps profit | tightens the trail to 80 bps |
| Partial take | +400 bps profit | banks half the position, once |
| Hard stop | −150 bps | below entry fill price |
| Max hold | 600 bars | exit a stale leg |
| No entry after | bar 1400 | a fill that late only pays fees into the flatten |
| Fallback | bar 1200, +25 bps, $250 | quiet-day guardrail insurance |

Neighbourhood check (dev window / 30 Nov window): the shipped
(30/40, trail 200→80, take 400) gives **+$35.59 / +$25.31**. Neighbours are
close — (30/45) +$31.54/+$24.15, (30/50) +$30.82/+$24.15, (30/60)
+$31.18/+$23.31, (25/40) +$31.62/+$24.15, (20/40) +$30.54/+$24.15 — a broad
plateau, not a knife-edge peak. The ratchet alone (no partial take) gives
+$31.67/+$25.31; the partial take at +400 bps adds the rest. A trend filter
(240-bar return ≥ 0) was tried and made it worse (+$17.22/+$7.33), as did a
momentum-rollover exit (−$11.90 on dev) and a re-entry cooldown. Short
momentum (5–15 bar) and mean reversion were tried and all lost money on both
windows, so the shipped bot is the plain wide-trail rider plus the ratchet
and the partial take.

## Dev-window results (verified with the kit's own grader)

`grade-local --driver process` on the kit dev window (1,440 bars):

- **Net PnL: +$35.59** (return +3.56%, fees $1.64) — clears the dev gate.
- **Trades: 5** (win rate 100%), **max drawdown 1.94%**, Sharpe 0.036,
  exposure 80.6%. Two independent executions reproduced byte for byte
  (`reproduced: true`, action log sha256
  `533cabcb1c35a839a92b66293c8549843d06b3b5175a15b1fb91e9a94cd03b0f`).
- At 2x fees the net PnL is still +$33.94, so the result is not
  fee-sensitive.
- Trade 1: buy bar 159 @ $58,311 → partial +$400 bps banked, sell bar 759
  @ $60,174 (+$31.11). Trade 2: buy bar 790 @ $60,613 → sell bar 1390
  @ $60,696 (+$0.56).

## Out-of-sample checks (same bot, other 24-hour windows, no retuning)

| Window | Net PnL | Trades | Max DD |
|---|---|---|---|
| 30 Nov 2026 24h (flat, +0.15%) | +$25.31 | 2 | 0.98% |
| 29 Nov 2026 24h (from the 4h kit) | +$8.90 | 3 | 1.12% |
| 1 Dec 2026 24h (from the 4h kit) | +$4.38 | 8 | 3.80% |

Positive on all four 24-hour windows, worst max drawdown 3.80% — far under
the 25% guardrail. The 1 Dec 4h-kit window is the weakest: two early losing
trades (−$16.64, −$16.13) before a late leg recovers them. That is the main
race risk: on a choppy or falling race day the first +40 bps blip can be a
false leg, and the 200 bps trail lets a loser run about 2% before it exits.

## Honest limits

- Only 2 round trips on the dev window: the result is a couple of trades'
  worth of signal as much as luck. The plateau across neighbouring
  parameters (+$30–36 on dev, +$23–25 on 30 Nov) and the four-window
  out-of-sample check are the real evidence, not the +$35.59 point estimate.
- The bot is long-only and cannot profit from a falling race day except by
  staying in cash (PnL $0, which fails a dev-style gate but still meets the
  race guardrail only if the fallback trade fires).
- A trailing stop exits below the peak, so a leg that reverses sharply gives
  back at least the trail (80–200 bps); the hard stop caps a crash at ~150
  bps plus fill costs.
- The dev board's DP bots score +$142 on dev; this bot does not chase that
  number, because a fitted dev schedule cannot transfer to the race window
  and risks the identical-behaviour marking.

## Files

- `main.ts` — the bot (Node 22, stdlib only; its own small wire client for
  agent-fun/bars-replay/v1, no vendored SDK).
- `README.md`, `LICENSE` (MIT), `.makefun/owner.json`.
