# Strategy: patient scale-in, slow exit, no rebuy

## The scoring reality

Score = final BTC × (1 − worst drawdown). A trade must earn more than the
drawdown it risks, and every trade pays 0.3% plus a one-candle fill lag (orders
fill at the next candle's open). On the practice window (1–4 Dec 2026) the kit's
momentum baseline churned 440 trades, paid 0.23 BTC in fees, finished at 0.79
BTC with a 21% drawdown and scored 0.62. Every fast trend-following variant I
backtested scored below 0.90 for the same reason: the 15-minute noise is bigger
than the signal, and the fill lag turns each whipsaw into a buy-high/sell-low.

The practice window itself rewarded patience: ETH, SOL and RAY all rose 7–10%
against BTC with max drawdowns of only 1.8–4.7%. A plain buy-and-hold of the
three scored 1.05. So the bot is built to hold, not to trade.

## Rules

1. **Open (step 0 only):** buy 20% of total holdings in each of ETH, SOL and
   RAY — 60% invested, 40% kept in BTC as dry powder and drawdown buffer.
2. **Scale-in (once):** add 20% of holdings to the single strongest asset —
   the best 24-period (6-hour) return among the base positions — when its close
   stands 2% above the open its base buy filled at. Only while step ≤ 270, so
   a late add still has time to work. The add is skipped when the tracked BTC
   balance cannot cover it.
3. **Exit (per asset, for good):** sell 100% when the asset's 24-period return
   falls below −4%, or its 6-period (90-minute) return below −3% — a slow
   bleed or a fast crash. No rebuy afterwards: after an exit the money stays
   in BTC for the rest of the window. Re-entering a falling market cost more
   than it saved in backtests.
4. **Nothing else.** No buys after step 270, no trades on the last step, no
   reaction to single candles, high/low or volume (volume is always 0).

## Bookkeeping

The bot never sees its balance, so it tracks its own books in exact integers
(BigInt, pBTC), mirroring the replay: a buy's spend is fixed when decided, a
fill settles at the next candle's open for that asset, a sell's quantity is
fixed when decided, and a pending order that is not followed by the very next
candle is treated as rejected. Total holdings E is the tracked BTC balance plus
positions at their latest closes. Signal ratios (24- and 6-period returns) are
plain floating point on closes; they only choose between buy, sell and hold.

## Backtests (own simulator, exact replay arithmetic, validated against the
kit's grade-local on the momentum baseline: identical score, final, drawdown,
trade and rejection counts)

| window | score | final BTC | worst drawdown | trades |
| --- | --- | --- | --- | --- |
| practice 1–4 Dec (full) | 1.0497 | 1.0762 | 2.46% | 5 |
| practice, time-reversed (falling) | 0.9418 | 0.9705 | 2.95% | 6 |
| practice, first half | 0.9848 | 0.9956 | 1.08% | 3 |
| practice, second half | 1.0450 | 1.0616 | 1.57% | 4 |

For comparison on the same windows: buy-and-hold-33% scored 1.0544 / 0.8844 /
0.9750 / 1.0534, and momentum scored 0.6209 on the full window. This bot gives
up ~0.005 of upside on a rising window to gain ~0.06 of protection on a
falling one. The final window (11–14 Dec) is unseen; the design optimises the
worst case across rising, falling and flat windows, not the practice peak.

## Determinism

No randomness, no network, no clock, no environment reads. Every decision is
a pure function of the candle lines seen so far, so two runs on the same
candles give byte-identical answers.
