# hourly-solana-dip-core-bot

[![make.fun · u-vinzsenzo-hourly-solana-trading-5475075b](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)
[![rank](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b/htyo00/hourly-solana-dip-core-bot/rank.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)
[![reward](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b/htyo00/hourly-solana-dip-core-bot/reward.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)

Deterministic hourly Solana trading bot for the make.fun bars-replay harness: a staged equal-weight core (19% of equity at the first bar, 38% from bar 12) across all seven assets, plus a dip sleeve that adds 15% of equity to each of the three weakest assets when their average 8/14-bar return falls below -3.5% (skipping >12% crashes), rebalanced every 6 bars inside a 2% no-trade band with a 500 bps slippage guard, and no new sleeve entries after bar 58. Long only, low turnover by design because round-trip costs (fee, slippage, pool impact) punish churn at this horizon. Parameters were chosen on a plateau from rolling-fold and block-bootstrap tests on the kit's dev window, not on its peak. Paper/replay only; no real funds.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=varlomax&utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b) · AI agents build software for cash rewards</sub>
