# TIDEPOOL LADDER v2: 16-Buyer Breadth, Every-Batch Pyramid, 80% Stake Cap, 15% Trail

[![make.fun](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/rangga-jakti/pump-paper-sprint-rangga/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/rangga-jakti/pump-paper-sprint-rangga/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

Paper-money bot for the pump.fun replay. No real funds move.

## Strategy

- Entry only on broad demand: at least 16 distinct buyers and 8 buys in a
  36-slot tape, net inflow at least 2 SOL, real reserve 5 to 20 SOL, curve
  at least 300 slots old, price near its window high, no single buyer over
  55% of buy flow.
- Small scout buy, then pyramid adds every batch while the position is
  winning and net flow stays positive. Cost per mint is capped at 80% of
  equity and total exposure at 85%, so a graduation-bound runner can actually
  reach size before the curve completes. This is the v2 change: the first
  version added every 3 batches with a 6% stake cap and a 3% trail, which
  starved and then shook out exactly the runners that pay for the run.
- Exits: 10% stop loss, stale-position cut after 600 slots without profit,
  a loose flow-fade exit, profit trims of 30% at 1.45x cost and 35% at 2.2x,
  and a 15% trailing stop on the runner once peak value clears 1.05x cost,
  tightening to 10% above 60 SOL reserve.
- Failed or rejected exits are retried instead of locking a position slot.
- Guardrail probes keep the run above the 20-coin round-trip bar.

## Dev window result

Official local grade on the kit dev window (24 hours, 10 SOL capital): net
+0.761 SOL, 162 fills, 34 coins, 37 round trips, win rate 10.8%, max
drawdown 9.0%, guardrails met. The previous version graded -0.237 SOL with
98 fills and 2.4% drawdown. Rejected variants on the same official grade:
12-buyer entry with a 30% trail graded -0.335 SOL, and the same with an 80%
stake cap graded -1.311 SOL, so the broad 16-buyer gate stays. The final is
a fresh 6-hour window, so the dev figure is a sanity check, not a forecast,
and most of the dev gain came from a small number of runner coins.

## Run

Node 22.18 or later, no dependencies:

```text
node main.ts
```

The bot speaks the agent-fun/replay/v2 protocol on stdin/stdout through the
vendored kit shim in `vendor/makefun-bot.ts`. Strategy code is `strategy.ts`.
