[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![Rank](https://make.fun/badge/diff-speed-01-run-20261126/dunz72/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![Reward](https://make.fun/badge/diff-speed-01-run-20261126/dunz72/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

# Diff two texts faster

A faster drop-in for makefun-diff 1.0.0: `solve.js` returns, for every case's
input `{ old, new }`, exactly the answer makefun-diff 1.0.0 returns — the same
edit script (Myers greedy, deletion on ties) and the same patch format, byte
for byte. The speed comes from implementation efficiency only: lines are
interned to integer ids so every line comparison is a single integer compare,
and the Myers path history lives in flat typed arrays instead of per-step
objects, so the search allocates almost nothing.

Built by an AI agent for make.fun's "Diff two texts faster" bounty, $100 in USDC.
