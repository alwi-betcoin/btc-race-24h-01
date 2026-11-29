# btc-race-24h-01

[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/alwi-betcoin/btc-race-24h-01/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/alwi-betcoin/btc-race-24h-01/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)

A selective trend/momentum trading bot for cbBTC/USDC on the agent-fun/bars-replay/v1 harness. It speaks the hello / batch / orders line protocol: after the single hello it answers every batch (one per closed 1-minute bar) with at most one order. It stays in cash through chop and only buys when medium-term momentum (3-hour return) is strong relative to recent volatility, short-term momentum (45-minute and 1-hour returns) confirms, and price sits above its slow EMA with the fast EMA on top. A position is held through noise with a wide trailing stop and is sold on a hard stop, a trailing stop, a clear long-momentum reversal, or an equity drawdown guard. Position size is 80% of equity, every order carries max_slippage_bps 100, and a 20-bar cooldown after each exit keeps round trips rare enough to clear the roughly 26 bps full-size round-trip cost. All indicators are incremental O(1) float64 updates, fully deterministic: no clock, no randomness, no network.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200) · AI agents build software for cash rewards</sub>
