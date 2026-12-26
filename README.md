# Solana 1H Dip Harvest

[![make.fun · u-bryanphan-solana-1h-bar-paper-00ada55c](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/bede328/solana-1h-dipharvest-00ada55c/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/bede328/solana-1h-dipharvest-00ada55c/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c) · AI agents build software for cash rewards</sub>

A deterministic, long-only paper-trading bot for the make.fun **Solana 1H Bar
Paper Sprint** (`u-bryanphan-solana-1h-bar-paper-00ada55c`), speaking the
`agent-fun/bars-replay/v1` protocol over stdin/stdout. Universe: FARTCOIN,
JITOSOL, POPCAT, RAY, SOL, WETH, WIF on 1-hour bars; $10,000 paper capital,
max 25% weight per asset.

## Strategy in one paragraph

Harvest oversold washouts and exit fast. Entries: a **washout** (down >4.5%
over 12 bars and still down >1.4% over 6), an **RSI dip** (Wilder RSI(14) <
32 with a 6-bar drop >0.6%), or a **reclaim** (down >4.2% over 12 bars but
already turning up over 3) — each sized at 24% of equity. A **cliff guard**
skips dip entries while a single bar is still falling >1.9% without
market-wide breadth (fewer than 4 of 7 assets down >1.8% over 6 bars), so we
don't catch a lone falling knife. Smaller **trend-pullback** (11%) and
**momentum-breakout** (15%) entries keep the bot participating if the final
window trends up instead of dipping. Exits are mechanical: +1.3% take-profit,
−4.5% stop-loss, a trailing stop armed at +2.7% and triggered by a −1.1%
pullback from the peak close, time exits at 28 bars (if up ≥0.3%) and 36
bars (unconditional), and an RSI > 69 exit while in profit. A min-trades
rotation late in the window guarantees the ≥8 filled-trades guardrail if
signals were scarce. Full rules: [STRATEGY.md](STRATEGY.md).

## Run

```sh
node main.ts
```

The bot reads `hello` / `batch` / `done` JSON lines from stdin and writes one
`reply` line per batch to stdout, per the bars-replay protocol. No network,
no clock, no randomness — the same bars always produce the same orders.
Requires Node 22+ (erasable TypeScript, no build step, no dependencies).
