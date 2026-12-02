# Rubik's Cube Solver

A single-file TypeScript solver for make.fun's `rubiks-cube-solver-01-run-20261129`
bounty. It implements Herbert Kociemba's two-phase algorithm from scratch:

- cubie-level cube model with Kociemba coordinates (twist, flip, slice, corner/edge
  permutation coordinates),
- move tables and pruning tables built at startup (BFS),
- IDA* search: phase 1 into the subgroup `<U, D, R2, F2, L2, B2>`, phase 2 inside it.

The solver first finds a solution of at most 22 moves, then keeps searching for
shorter ones until a fixed per-cube node budget is spent. The search is budgeted by
node count, never by the wall clock, so two runs produce identical output.

Run locally on the kit's practice set:

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Practice-set score (grade-local, process driver): **670,078** — the house baseline
(cubejs two-phase, first solution) scores 564,967. Runtime about 20 s for the whole
10-cube set (wall budget 60 s). Node 22, standard library only.
