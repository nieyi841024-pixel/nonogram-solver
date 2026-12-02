// Nonogram solver entry for nonogram-solver-01-run-20261202.
//
// Strategy (all deterministic, no clock, no randomness):
//   1. Exact line solving: for each row/column, a forward/backward dynamic
//      program over the clue's block placements finds every cell that is the
//      same in all placements consistent with the known cells.
//   2. Propagation: line solving to a fixed point, tracking dirty lines only.
//   3. Probing: when propagation stalls, every unknown cell is tried both
//      ways on a copy; a value that contradicts is ruled out, and cells both
//      trials agree on are kept.
//   4. Depth-first search: branch on the first unknown cell of the line
//      (row or column) with the fewest unknown cells, filled first.
// Work is budgeted in line solves, never in wall time, so two runs of the
// program write the same bytes.
//
// Input:  /input/<id>/puzzle.txt  ("<width> <height>", then one line of block
//         lengths per row, then per column; an empty clue is "0")
// Output: /output/<id>/solution.txt, one line per row of '#' / '.'.
// Local run on the practice set:
//   mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Line solves allowed per puzzle, and across the whole set. A puzzle that
// exhausts its budget is answered with its partial grid (unknown cells
// written empty); it scores 0 but stays in the stated format. The global
// cap is what keeps the whole run inside the 60-second wall: a line solve
// costs roughly 30 microseconds here, so 600,000 solves is about 18-20
// seconds including search overhead, leaving headroom if the grader's CPU
// is slower than this machine's (a run that passes the wall earns nothing).
// The scoring tiers need far less than this: the 40-50 puzzles solved in
// practice used at most ~76,000 solves each, and the small ones a few
// hundred. The big puzzles do not solve at any budget we can afford, so
// extra global budget would only burn wall time.
const BUDGET_PER_PUZZLE = 200000;
const BUDGET_GLOBAL = 600000;
const globalWork = { used: 0 };

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

function gridText(puz, grid) {
  const out = [];
  for (let y = 0; y < puz.height; y++) {
    let row = '';
    for (let x = 0; x < puz.width; x++) row += grid[y * puz.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// Scratch buffers for one puzzle, sized by its longest line / longest clue.
function makeScratch(puz) {
  const maxL = Math.max(puz.width, puz.height);
  let maxK = 0;
  for (const c of puz.rows) maxK = Math.max(maxK, c.length);
  for (const c of puz.cols) maxK = Math.max(maxK, c.length);
  return {
    maxL,
    sf: maxL + 1, // stride of the forward table: (maxK+1) x (maxL+1)
    sb: maxL + 2, // stride of the backward table: (maxK+1) x (maxL+2)
    fwd: new Uint8Array((maxK + 1) * (maxL + 1)),
    bwd: new Uint8Array((maxK + 1) * (maxL + 2)),
    fillMark: new Int32Array(maxL + 1),
    preF: new Int32Array(maxL + 1),
    preE: new Int32Array(maxL + 1),
    rowBuf: new Int8Array(maxL),
    rowOut: new Int8Array(maxL),
    colBuf: new Int8Array(maxL),
    colOut: new Int8Array(maxL),
  };
}

/**
 * Solve one line exactly. `line` holds UNKNOWN/FILLED/EMPTY for its L cells,
 * `clue` its block lengths. `out` receives the forced value of every cell
 * (UNKNOWN where the line's placements disagree). Returns false when no
 * placement of the blocks fits the known cells.
 *
 * Method: fwd[j][i] says the first j blocks fit inside cells [0, i);
 * bwd[j][i] says blocks j..k-1 fit inside cells [i, L). A cell can be empty
 * when some split of the blocks leaves it out; it can be filled when some
 * block covers it with fitting blocks on both sides.
 */
function solveLine(line, len, clue, out, sc) {
  const k = clue.length;
  const sf = sc.sf;
  const sb = sc.sb;
  const fwd = sc.fwd;
  const bwd = sc.bwd;
  const preF = sc.preF;
  const preE = sc.preE;
  preF[0] = 0;
  preE[0] = 0;
  for (let i = 0; i < len; i++) {
    preF[i + 1] = preF[i] + (line[i] === FILLED ? 1 : 0);
    preE[i + 1] = preE[i] + (line[i] === EMPTY ? 1 : 0);
  }
  const noFilled = (a, b) => preF[b] - preF[a] === 0;
  const noEmpty = (a, b) => preE[b] - preE[a] === 0;

  // Forward: first j blocks inside [0, i).
  for (let i = 0; i <= len; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const bl = clue[j - 1];
    const base = j * sf;
    for (let i = 0; i <= len; i++) {
      let ok = 0;
      if (i > 0 && line[i - 1] !== FILLED && fwd[base + i - 1]) ok = 1;
      if (!ok) {
        const s = i - bl;
        if (s >= 0 && noEmpty(s, i)) {
          if (j === 1) {
            if (fwd[s]) ok = 1;
          } else if (s >= 1 && line[s - 1] !== FILLED && fwd[(j - 1) * sf + s - 1]) {
            ok = 1;
          }
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (!fwd[k * sf + len]) return false;

  // Backward: blocks j..k-1 inside [i, len).
  for (let i = 0; i <= len; i++) bwd[k * sb + i] = noFilled(i, len) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const bl = clue[j];
    const base = j * sb;
    for (let i = len; i >= 0; i--) {
      let ok = 0;
      if (i < len && line[i] !== FILLED && bwd[base + i + 1]) ok = 1;
      if (!ok) {
        const e = i + bl;
        if (e <= len && noEmpty(i, e)) {
          if (j === k - 1) {
            if (bwd[k * sb + e]) ok = 1;
          } else if (e < len && line[e] !== FILLED && bwd[(j + 1) * sb + e + 1]) {
            ok = 1;
          }
        }
      }
      bwd[base + i] = ok;
    }
  }

  // Which cells some valid placement fills: mark every fitting block start.
  const fillMark = sc.fillMark;
  fillMark.fill(0, 0, len + 1);
  for (let j = 0; j < k; j++) {
    const bl = clue[j];
    for (let s = 0; s + bl <= len; s++) {
      if (!noEmpty(s, s + bl)) continue;
      let left;
      if (j === 0) left = fwd[s] === 1;
      else left = s >= 1 && line[s - 1] !== FILLED && fwd[j * sf + s - 1] === 1;
      if (!left) continue;
      const e = s + bl;
      let right;
      if (j === k - 1) right = bwd[k * sb + e] === 1;
      else right = e < len && line[e] !== FILLED && bwd[(j + 1) * sb + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }

  let run = 0;
  for (let c = 0; c < len; c++) {
    run += fillMark[c];
    if (line[c] !== UNKNOWN) {
      out[c] = line[c];
      continue;
    }
    const canFill = run > 0;
    let canEmpty = false;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * sf + c] === 1 && bwd[j * sb + c + 1] === 1) {
        canEmpty = true;
        break;
      }
    }
    if (!canFill && !canEmpty) return false;
    out[c] = canFill && canEmpty ? UNKNOWN : canFill ? FILLED : EMPTY;
  }
  return true;
}

function verify(puz, grid) {
  const clueOf = (cells) => {
    const out = [];
    let r = 0;
    for (const c of cells) {
      if (c === FILLED) r++;
      else if (r > 0) {
        out.push(r);
        r = 0;
      }
    }
    if (r > 0) out.push(r);
    return out;
  };
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < puz.height; y++) {
    if (!same(clueOf(grid.subarray(y * puz.width, (y + 1) * puz.width)), puz.rows[y])) return false;
  }
  for (let x = 0; x < puz.width; x++) {
    const col = [];
    for (let y = 0; y < puz.height; y++) col.push(grid[y * puz.width + x]);
    if (!same(clueOf(col), puz.cols[x])) return false;
  }
  return true;
}

/**
 * Line solving to a fixed point on `grid` (changed in place), starting from
 * the dirty lines given. Returns 'solved' | 'stuck' | 'contradiction' |
 * 'over' (work budget spent). ctx.work counts the line solves spent.
 */
function propagate(puz, grid, ctx, rowDirty, colDirty) {
  const W = puz.width;
  const H = puz.height;
  const sc = ctx.sc;
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unk = 0;
      for (let x = 0; x < W; x++) {
        const v = grid[y * W + x];
        sc.rowBuf[x] = v;
        if (v === UNKNOWN) unk++;
      }
      if (unk === 0) continue;
      if (++ctx.work > ctx.budget || ++globalWork.used > BUDGET_GLOBAL) {
        ctx.over = true;
        return 'over';
      }
      if (!solveLine(sc.rowBuf, W, puz.rows[y], sc.rowOut, sc)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (sc.rowOut[x] !== sc.rowBuf[x]) {
          grid[y * W + x] = sc.rowOut[x];
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unk = 0;
      for (let y = 0; y < H; y++) {
        const v = grid[y * W + x];
        sc.colBuf[y] = v;
        if (v === UNKNOWN) unk++;
      }
      if (unk === 0) continue;
      if (++ctx.work > ctx.budget || ++globalWork.used > BUDGET_GLOBAL) {
        ctx.over = true;
        return 'over';
      }
      if (!solveLine(sc.colBuf, H, puz.cols[x], sc.colOut, sc)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (sc.colOut[y] !== sc.colBuf[y]) {
          grid[y * W + x] = sc.colOut[y];
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verify(puz, grid) ? 'solved' : 'contradiction';
}

function allDirty(puz) {
  return {
    rows: new Uint8Array(puz.height).fill(1),
    cols: new Uint8Array(puz.width).fill(1),
  };
}

function singleDirty(puz, cell) {
  const rows = new Uint8Array(puz.height);
  const cols = new Uint8Array(puz.width);
  rows[(cell / puz.width) | 0] = 1;
  cols[cell % puz.width] = 1;
  return { rows, cols };
}

/**
 * Probing on `grid` (changed in place), which must already be at a
 * propagation fixed point. Each unknown cell is tried both ways; a value
 * that contradicts is ruled out, cells both trials agree on are kept.
 * Returns the same statuses as propagate.
 */
function probe(puz, grid, ctx) {
  const W = puz.width;
  const H = puz.height;
  for (let pass = 0; pass < 200; pass++) {
    let moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (ctx.over) return 'over';
      const gA = grid.slice();
      gA[cell] = FILLED;
      const dA = singleDirty(puz, cell);
      const sA = propagate(puz, gA, ctx, dA.rows, dA.cols);
      if (sA === 'solved') {
        grid.set(gA);
        return 'solved';
      }
      if (ctx.over) return 'over';
      const gB = grid.slice();
      gB[cell] = EMPTY;
      const dB = singleDirty(puz, cell);
      const sB = propagate(puz, gB, ctx, dB.rows, dB.cols);
      if (sB === 'solved' && sA === 'contradiction') {
        grid.set(gB);
        return 'solved';
      }
      if (ctx.over) return 'over';
      if (sA === 'contradiction' && sB === 'contradiction') return 'contradiction';
      if (sA === 'contradiction') {
        grid.set(gB);
        moved = true;
      } else if (sB === 'contradiction') {
        grid.set(gA);
        moved = true;
      } else {
        let changed = false;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && gA[i] !== UNKNOWN && gA[i] === gB[i]) {
            grid[i] = gA[i];
            changed = true;
          }
        }
        if (changed) {
          moved = true;
          const d = allDirty(puz);
          const s = propagate(puz, grid, ctx, d.rows, d.cols);
          if (s !== 'stuck') return s;
          if (ctx.over) return 'over';
        }
      }
    }
    if (!moved) return 'stuck';
  }
  return 'stuck';
}

/** The branch cell: the first unknown cell of the line with the fewest unknowns. */
function pickBranch(puz, grid) {
  const W = puz.width;
  const H = puz.height;
  let best = -1;
  let bestN = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestN) {
      bestN = n;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestN) {
      bestN = n;
      best = first;
    }
  }
  return best;
}

/** Depth-first search; returns the solved grid, or null. */
function dfs(puz, grid, ctx, dirty) {
  if (ctx.over) return null;
  const d0 = dirty ?? allDirty(puz);
  let st = propagate(puz, grid, ctx, d0.rows, d0.cols);
  if (st === 'solved') return grid;
  if (st !== 'stuck') return null;
  st = probe(puz, grid, ctx);
  if (st === 'solved') return grid;
  if (st !== 'stuck') return null;
  const cell = pickBranch(puz, grid);
  if (cell < 0) return null;
  for (const v of [FILLED, EMPTY]) {
    const g = grid.slice();
    g[cell] = v;
    const r = dfs(puz, g, ctx, singleDirty(puz, cell));
    if (r) return r;
    if (ctx.over) return null;
  }
  return null;
}

function solvePuzzle(puz) {
  const ctx = { budget: BUDGET_PER_PUZZLE, work: 0, over: false, sc: makeScratch(puz) };
  const grid = new Int8Array(puz.width * puz.height);
  const solved = dfs(puz, grid, ctx, null);
  return { grid: solved ?? grid, solved: solved !== null, work: ctx.work, over: ctx.over };
}

for (const id of readdirSync(INPUT).sort()) {
  const puz = parsePuzzle(readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8'));
  const { grid } = solvePuzzle(puz);
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), gridText(puz, grid));
}
