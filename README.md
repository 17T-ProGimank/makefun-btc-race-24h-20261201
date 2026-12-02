# makefun-btc-race-24h-20261201

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/17T-ProGimank/makefun-btc-race-24h-20261201/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/17T-ProGimank/makefun-btc-race-24h-20261201/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A ratchet rider for the 24-hour cbBTC race: it sits in cash through the chop, buys the whole stack when the 30-minute return clears +0.40%, and rides the leg with a trailing stop that tightens from 200 bps to 80 bps once the trade is 200 bps in profit — banking half the position at +400 bps.

Dev window: **+$35.59 net PnL, 5 trades, 1.94% max drawdown** (kit grader, reproduced byte for byte). Positive on all four 24-hour windows checked out of sample.

## Run it

The bot speaks `agent-fun/bars-replay/v1` on stdin/stdout (Node 22, standard library only, with its own small wire client in `main.ts` — no vendored SDK):

```sh
node main.ts
```

Grade it on the dev window with the kit CLI:

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=m4psg5rh&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>

## What it does

`main.ts` reads one 1-minute cbBTC/USDC bar per batch and answers with at most one order:

- **Entry** — 30-bar close return ≥ +40 bps, full cash, only while flat.
- **Exit** — whole position on a trailing stop below the peak close since entry (200 bps, tightened to 80 bps once +200 bps in profit), a 150 bps hard stop below the entry fill, or 600 bars held; half the position is banked at +400 bps profit.
- **Guards** — no new entry after bar 1400; a small $250 fallback entry on a +25 bps 30-bar return if nothing has traded by bar 1200, so a quiet day still meets the 1-trade guardrail.

Strategy, parameters, and dev-window results are in `methodology.md`.

## License

MIT — see `LICENSE`.
