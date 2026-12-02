# Nonogram Solver

[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202) [![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/nieyi841024-pixel/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202) [![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/nieyi841024-pixel/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

A nonogram (paint-by-numbers) solver for the make.fun
`nonogram-solver-01-run-20261202` bounty: one program answers a set of 10
puzzles in a single run.

## How it works

- **Exact line solving.** For each row and column, a forward/backward dynamic
  program over the clue's block placements finds every cell that is the same
  in all placements consistent with the known cells.
- **Propagation.** Line solving runs to a fixed point, re-solving only lines
  dirtied by a change.
- **Probing.** When propagation stalls, every unknown cell is tried both ways
  on a copy; a value that contradicts is ruled out, and cells both trials
  agree on are kept.
- **Search.** Depth-first search branches on the first unknown cell of the
  line (row or column) with the fewest unknown cells, filled first.

Everything is deterministic: work is budgeted in line solves, never in wall
time, so two runs write the same bytes. No clock is read, no randomness is
used, and the program reads nothing but `/input` and writes nothing but
`/output`.

## Files

- `main.ts` — the solver (Node 22, run as `node /bot/main.ts`)
- `LICENSE` — MIT

## Local test

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```
