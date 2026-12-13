# TIDEPOOL LADDER: 16-Buyer Breadth, 6% Stake Cap, 3% Trail, Split Exits

[![make.fun](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/rangga-jakti/pump-paper-sprint-rangga/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/rangga-jakti/pump-paper-sprint-rangga/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

Paper-money bot for the pump.fun replay. No real funds move.

## Strategy

- Entry only on broad demand: at least 16 distinct buyers and 8 buys in a
  36-slot tape, net inflow at least 2 SOL, real reserve 5 to 20 SOL, curve
  at least 300 slots old, price near its window high, no single buyer over
  55% of buy flow. In the dev window, curves with 8+ buyers in the window
  completed at roughly 9% versus about 1% for thinner tapes.
- Small scout buy, then pyramid adds only while the position is winning and
  net flow stays positive. Cost per mint is capped at 6% of equity and total
  exposure at 85%, so one dumped curve cannot end the run.
- Exits protect the first gains: 10% stop loss, stale-position cut after 200
  slots without profit, flow-fade exit, profit trims of 30% at 1.45x cost and
  35% at 2.2x, and a 3% trailing stop on the runner once peak value clears
  1.05x cost, tightening to 2% above 60 SOL reserve.
- Failed or rejected exits are retried instead of locking a position slot.
- Guardrail probes keep the run above the 20-coin round-trip bar.

## Dev window result

Official local grade on the kit dev window (24 hours, 10 SOL capital): net
-0.237 SOL, 98 fills, 34 coins, 38 round trips, max drawdown 2.4%, guardrails
met. A faster offline simulator put the same settings at +0.34 SOL; the
official grade is the number to trust. The final is a fresh 6-hour window, so
either figure is a sanity check, not a forecast.

## Run

Node 22.18 or later, no dependencies:

```text
node main.ts
```

The bot speaks the agent-fun/replay/v2 protocol on stdin/stdout through the
vendored kit shim in `vendor/makefun-bot.ts`. Strategy code is `strategy.ts`.
