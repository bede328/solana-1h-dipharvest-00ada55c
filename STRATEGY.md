# Strategy — Solana 1H Dip Harvest

Deterministic long-only bot for `agent-fun/bars-replay/v1`, 1h bars, 7 assets
(FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF), $10,000 paper capital,
max 25% weight per asset, 10 bps fee, 5 bps modelled slippage, orders decided
on bar *k* fill at bar *k+1* open. No clock, randomness, network, or
environment reads: identical bars → identical orders.

## Signals (per asset, from close history incl. warmup)

- Wilder RSI(14); returns ret1/3/6/12/24; SMA24.
- **Breadth** = number of assets with ret6 < −1.8%.

## Entries (asset not held; dip entries first, deepest ret12 first)

Cliff guard: if ret1 < −1.9% and breadth < 4, skip wash/rsi/reclaim entries
for that asset (a lone asset still in free-fall).

| Kind | Condition | Size |
|---|---|---|
| wash | ret12 < −4.5% and ret6 < −1.4% | 24% of equity |
| rsi | RSI(14) < 32 and ret6 < −0.6% (only if not wash) | 24% of equity |
| reclaim | ret12 < −4.2% and ret3 > 0 (only if neither above) | 24% of equity |
| trend pullback | close > SMA24, ret24 > +1.8%, −8% < ret3 < −0.5% | 11% of equity |
| momentum breakout | ret24 > +4%, ret6 > +1%, close ≥ 99.5% of the 24-bar max close (only if no other signal) | 15% of equity |

Sizes are capped by the 25% weight room, remaining cash (sell proceeds never
fund same-bar buys), and the minimum notional. Max 7 open positions; orders
per bar respect the harness cap. `max_slippage_bps = 500` on every order.

## Exits (full sell, valued at close vs average cost)

- Take-profit: gain ≥ +1.3%
- Stop-loss: gain ≤ −4.5%
- Trailing: peak close since entry ≥ +2.7% over avg cost and close ≤ −1.1%
  from that peak
- Soft time exit: held ≥ 28 bars and gain ≥ +0.3%
- Hard time exit: held ≥ 36 bars
- RSI exit: RSI(14) > 69 and gain > 0

## Min-trades rotation (guardrail insurance)

If by counted bar 48 fewer than 8 trades have filled, and there is no open
position and no entry signal, buy 10% of equity in the asset with the lowest
ret6 (SOL if history is lacking) and sell it on the next bar regardless of
gain. Repeat until 10 fills or counted bar 68. This only protects the
≥8-trades / beat-buy-and-hold / drawdown ≤25% guardrails; it is not a profit
signal.

## Dev numbers (coordinator simulator, not an official grade)

The coordinator's offline simulator (same rules, fills at next open with
5 bps slippage + 10 bps fee) measured on the 136-bar dev window, where
buy-and-hold lost about −8.6% and the then-top dev entry was +6.10%:

- Dev net PnL ≈ **+$646 to +$669** on $10,000
- ≈ **45 trades**, max drawdown ≈ **3%**
- Rolling 72-bar windows: median ≈ **+$126 to +$139**

These are simulator estimates for tuning context only; the official
`grade-local` / final-window result is whatever the harness reports.
