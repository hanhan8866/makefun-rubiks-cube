// Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261129 ($175, 50 paid places).
// My own implementation of Herbert Kociemba's two-phase algorithm, written from the
// published algorithm (coordinates, move tables, pruning tables, IDA* search). It finds
// a first solution of at most 22 moves, then keeps searching for shorter ones until a
// fixed node budget is spent. Deterministic: the search is budgeted by node count, never
// by the wall clock, so two runs write identical bytes. Node 22, stdlib only.
//
// Input:  /input/<id>/cube.txt  (54-letter Kociemba facelet string)
// Output: /output/<id>/solution.txt (move string, half-turn metric, at most 1024 bytes)
// Scoring: solved in L moves earns 200 + 800 * min(1, par / L)^2, par = scramble length - 2.
// The house baseline (cubejs two-phase, first solution <= 22 moves) scores 564,967 on the
// practice set; this solver must beat it by finding shorter solutions on average.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB (0..7); edges UR, UF, UL, UB, DR, DF,
// DL, DB, FR, FL, BL, BR (0..11). A move is face*3 + power: power 0 quarter turn
// clockwise as seen looking at the face, 1 half turn, 2 counter-clockwise quarter turn.

const FACES = 'URFDLB';

// The six basic quarter turns, as cubie permutations and orientation deltas. new[to] takes
// the cubie from old[from]: cp[to] = old cp[cpTable[to]], co[to] = (old co[from] + coTable[to]) % 3.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

type CubeT = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

function solvedCube(): CubeT {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

// Scratch arrays so table construction allocates nothing in its hot loop.
const SCP = new Array<number>(8);
const SCO = new Array<number>(8);
const SEP = new Array<number>(12);
const SEO = new Array<number>(12);

// Apply one basic quarter turn of face f to cube c, in place.
function applyBasic(c: CubeT, f: number): void {
  const m = BASIC[f];
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    SCP[to] = c.cp[from];
    SCO[to] = (c.co[from] + m.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    SEP[to] = c.ep[from];
    SEO[to] = (c.eo[from] + m.eo[to]) % 2;
  }
  for (let i = 0; i < 8; i++) { c.cp[i] = SCP[i]; c.co[i] = SCO[i]; }
  for (let i = 0; i < 12; i++) { c.ep[i] = SEP[i]; c.eo[i] = SEO[i]; }
}

// Apply move number m (face*3 + power) to cube c, in place.
function turn(c: CubeT, m: number): void {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyBasic(c, f);
}

function isSolved(c: CubeT): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- facelets
// Facelet string: faces U, R, F, D, L, B, nine facelets each, row by row as seen from
// outside, U up for the side faces. Facelet index = 9 * face + (number - 1).
const fIdx = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fIdx('U', 9), fIdx('R', 1), fIdx('F', 3)], [fIdx('U', 7), fIdx('F', 1), fIdx('L', 3)],
  [fIdx('U', 1), fIdx('L', 1), fIdx('B', 3)], [fIdx('U', 3), fIdx('B', 1), fIdx('R', 3)],
  [fIdx('D', 3), fIdx('F', 9), fIdx('R', 7)], [fIdx('D', 1), fIdx('L', 9), fIdx('F', 7)],
  [fIdx('D', 7), fIdx('B', 9), fIdx('L', 7)], [fIdx('D', 9), fIdx('R', 9), fIdx('B', 7)],
];
const EDGE_FACELET = [
  [fIdx('U', 6), fIdx('R', 2)], [fIdx('U', 8), fIdx('F', 2)], [fIdx('U', 4), fIdx('L', 2)], [fIdx('U', 2), fIdx('B', 2)],
  [fIdx('D', 6), fIdx('R', 8)], [fIdx('D', 2), fIdx('F', 8)], [fIdx('D', 4), fIdx('L', 8)], [fIdx('D', 8), fIdx('B', 8)],
  [fIdx('F', 6), fIdx('R', 4)], [fIdx('F', 4), fIdx('L', 6)], [fIdx('B', 6), fIdx('L', 4)], [fIdx('B', 4), fIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function toFacelets(c: CubeT): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// Parse a 54-letter facelet string into cubie form, or null when it names no cube.
function fromFacelets(s: string): CubeT | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------- combinatorics
// Binomial coefficients C[n][k] for n <= 12.
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array<number>(13).fill(0));
  CNK[n][0] = 1;
  for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}
const cnk = (n: number, k: number): number => (n < 0 || k < 0 || k > n ? 0 : CNK[n][k]);

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// Lehmer-code rank of a permutation p of 0..n-1.
function permRank(p: number[], n: number): number {
  let rank = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    rank += smaller * FACT[n - 1 - i];
  }
  return rank;
}

// Inverse of permRank: write the permutation of 0..n-1 with the given rank into out.
function permUnrank(rank: number, n: number, out: number[]): void {
  const pool: number[] = [];
  for (let i = 0; i < n; i++) pool.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (rank / f) | 0;
    rank -= k * f;
    out[i] = pool[k];
    pool.splice(k, 1);
  }
}

// Colex rank of a k-subset: positions sorted ascending s[0] < ... < s[k-1] rank as
// sum_i C(s[i], i+1). The empty selection ranks 0; {n-k, ..., n-1} ranks C(n,k)-1.
function subsetRank(s: number[], k: number): number {
  let rank = 0;
  for (let i = 0; i < k; i++) rank += cnk(s[i], i + 1);
  return rank;
}

// Inverse of subsetRank: write the k-subset of {0..n-1} with the given rank into out.
function subsetUnrank(rank: number, k: number, n: number, out: number[]): void {
  for (let i = k - 1; i >= 0; i--) {
    let s = i;
    while (s + 1 < n && cnk(s + 1, i + 1) <= rank) s++;
    out[i] = s;
    rank -= cnk(s, i + 1);
  }
}

// ---------------------------------------------------------------- coordinates
// twist: corner orientations co[0..6] as a base-3 number, 0..2186.
function getTwist(c: CubeT): number {
  let v = 0;
  for (let i = 0; i <= 6; i++) v = 3 * v + c.co[i];
  return v;
}
function setTwist(c: CubeT, v: number): void {
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    const o = v % 3;
    v = (v / 3) | 0;
    c.co[i] = o;
    parity += o;
  }
  c.co[7] = (3 - (parity % 3)) % 3;
}

// flip: edge orientations eo[0..10] as a base-2 number, 0..2047.
function getFlip(c: CubeT): number {
  let v = 0;
  for (let i = 0; i <= 10; i++) v = 2 * v + c.eo[i];
  return v;
}
function setFlip(c: CubeT, v: number): void {
  let parity = 0;
  for (let i = 10; i >= 0; i--) {
    const o = v % 2;
    v = (v / 2) | 0;
    c.eo[i] = o;
    parity += o;
  }
  c.eo[11] = parity % 2;
}

// slice: which 4 of the 12 edge positions hold the middle edges (8..11), ranked so the
// solved state (middle edges at positions 8..11) is 0: positions are counted from the
// end of the edge list, i.e. position j counts as 11 - j, colex-ranked. 0..494.
function getSlice(c: CubeT): number {
  const pos: number[] = [];
  for (let j = 0; j < 12; j++) if (c.ep[j] >= 8) pos.push(11 - j);
  pos.sort((a, b) => a - b);
  return subsetRank(pos, 4);
}
function setSlice(c: CubeT, v: number): void {
  const mpos = [0, 0, 0, 0];
  subsetUnrank(v, 4, 12, mpos);
  const inSlice = new Array<boolean>(12).fill(false);
  for (const p of mpos) inSlice[11 - p] = true;
  let m = 8;
  let o = 0;
  for (let j = 0; j < 12; j++) c.ep[j] = inSlice[j] ? m++ : o++;
}

// slicePerm: the order of the 4 middle edges across the slice positions, 0..23.
function getSlicePerm(c: CubeT): number {
  const p: number[] = [];
  for (let j = 0; j < 12; j++) if (c.ep[j] >= 8) p.push(c.ep[j] - 8);
  return permRank(p, 4);
}
function setSlicePerm(c: CubeT, v: number): void {
  const p = [0, 0, 0, 0];
  permUnrank(v, 4, p);
  let k = 0;
  for (let j = 0; j < 12; j++) if (c.ep[j] >= 8) c.ep[j] = 8 + p[k++];
}

// FRtoBR: slice * 24 + slicePerm, 0..11879.
function getFRtoBR(c: CubeT): number {
  return getSlice(c) * 24 + getSlicePerm(c);
}
function setFRtoBR(c: CubeT, v: number): void {
  setSlice(c, (v / 24) | 0);
  setSlicePerm(c, v % 24);
}

// URFtoDLF: where corners 0..5 sit among the 8 corner positions (C(8,6) = 28 ways) times
// their order (6! = 720), 0..20159.
function getURFtoDLF(c: CubeT): number {
  const pos: number[] = [];
  const p: number[] = [];
  for (let i = 0; i < 8; i++) if (c.cp[i] <= 5) { pos.push(i); p.push(c.cp[i]); }
  return subsetRank(pos, 6) * 720 + permRank(p, 6);
}
function setURFtoDLF(c: CubeT, v: number): void {
  const pos = [0, 0, 0, 0, 0, 0];
  subsetUnrank((v / 720) | 0, 6, 8, pos);
  const p = [0, 0, 0, 0, 0, 0];
  permUnrank(v % 720, 6, p);
  const inSet = new Array<boolean>(8).fill(false);
  for (const q of pos) inSet[q] = true;
  let k = 0;
  let o = 6;
  for (let i = 0; i < 8; i++) c.cp[i] = inSet[i] ? p[k++] : o++;
}

// URtoDF: where edges 0..5 sit among the 8 U/D edge positions (0..7), 28 ways, times their
// order (720), 0..20159. Only meaningful once phase 1 fixed the slice (edges 0..5 are then
// all inside the U/D positions); -1 otherwise.
function getURtoDF(c: CubeT): number {
  const pos: number[] = [];
  const p: number[] = [];
  for (let j = 0; j < 8; j++) if (c.ep[j] >= 0 && c.ep[j] <= 5) { pos.push(j); p.push(c.ep[j]); }
  if (pos.length !== 6) return -1;
  return subsetRank(pos, 6) * 720 + permRank(p, 6);
}
function setURtoDF(c: CubeT, v: number): void {
  const pos = [0, 0, 0, 0, 0, 0];
  subsetUnrank((v / 720) | 0, 6, 8, pos);
  const p = [0, 0, 0, 0, 0, 0];
  permUnrank(v % 720, 6, p);
  const inSet = new Array<boolean>(8).fill(false);
  for (const q of pos) inSet[q] = true;
  let k = 0;
  let o = 6;
  for (let j = 0; j < 8; j++) c.ep[j] = inSet[j] ? p[k++] : o++;
  for (let j = 8; j < 12; j++) c.ep[j] = j;
}

// URtoUL: where edges 0..2 sit among the 12 edge positions (C(12,3) = 220 ways) times
// their order (6), 0..1319. Once the slice is fixed they sit inside the U/D positions,
// so the value is then below 336 (C(8,3) * 6).
function getURtoUL(c: CubeT): number {
  const pos: number[] = [];
  const p: number[] = [];
  for (let j = 0; j < 12; j++) if (c.ep[j] >= 0 && c.ep[j] <= 2) { pos.push(j); p.push(c.ep[j]); }
  if (pos.length !== 3) return -1;
  return subsetRank(pos, 3) * 6 + permRank(p, 3);
}
function setURtoUL(c: CubeT, v: number): void {
  const pos = [0, 0, 0];
  subsetUnrank((v / 6) | 0, 3, 12, pos);
  const p = [0, 0, 0];
  permUnrank(v % 6, 3, p);
  for (let j = 0; j < 12; j++) c.ep[j] = -1;
  for (let k = 0; k < 3; k++) c.ep[pos[k]] = p[k];
}

// UBtoDF: where edges 3..5 sit among the 12 edge positions, 0..1319 (below 336 in phase 2).
function getUBtoDF(c: CubeT): number {
  const pos: number[] = [];
  const p: number[] = [];
  for (let j = 0; j < 12; j++) if (c.ep[j] >= 3 && c.ep[j] <= 5) { pos.push(j); p.push(c.ep[j] - 3); }
  if (pos.length !== 3) return -1;
  return subsetRank(pos, 3) * 6 + permRank(p, 3);
}
function setUBtoDF(c: CubeT, v: number): void {
  const pos = [0, 0, 0];
  subsetUnrank((v / 6) | 0, 3, 12, pos);
  const p = [0, 0, 0];
  permUnrank(v % 6, 3, p);
  for (let j = 0; j < 12; j++) c.ep[j] = -1;
  for (let k = 0; k < 3; k++) c.ep[pos[k]] = 3 + p[k];
}

// Corner parity: inversions of cp, mod 2.
function cornerParity(c: CubeT): number {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ---------------------------------------------------------------- tables
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_SLICE2 = 24;
const N_FRTOBR = 11880;
const N_URFTODLF = 20160;
const N_URTODF = 20160;
const N_URTOUL = 1320;
const N_UBTODF = 1320;

/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

/** Moves allowed after a move of face `last` (6 = none): no face twice running, and
 * opposite faces only in the order U D, R L, F B (so U then D is allowed, D then U is not). */
function nextMoves(last: number, phase2: boolean): number[] {
  const out: number[] = [];
  const cand = phase2 ? MOVES2 : ALL_MOVES;
  for (const m of cand) {
    const f = (m / 3) | 0;
    if (last !== 6 && (f === last || f === last - 3)) continue;
    out.push(m);
  }
  return out;
}
const NEXT1: number[][] = [];
const NEXT2: number[][] = [];
for (let last = 0; last <= 6; last++) {
  NEXT1.push(nextMoves(last, false));
  NEXT2.push(nextMoves(last, true));
}

function resetCube(c: CubeT): void {
  for (let i = 0; i < 8; i++) { c.cp[i] = i; c.co[i] = 0; }
  for (let i = 0; i < 12; i++) { c.ep[i] = i; c.eo[i] = 0; }
}

// Build a move table: table[v * 18 + m] = coordinate after move m from coordinate v.
// Built by setting a cube to v, turning each face 1/2/3 times, reading the coordinate.
function buildMoveTable(size: number, setFn: (c: CubeT, v: number) => void, getFn: (c: CubeT) => number): Int32Array {
  const table = new Int32Array(size * 18);
  const c = solvedCube();
  for (let v = 0; v < size; v++) {
    resetCube(c);
    setFn(c, v);
    for (let f = 0; f < 6; f++) {
      for (let k = 0; k < 3; k++) {
        applyBasic(c, f);
        table[v * 18 + f * 3 + k] = getFn(c);
      }
      applyBasic(c, f); // fourth turn restores the cube for the next face
    }
  }
  return table;
}

// BFS pruning table: dist[i] = fewest moves from 0 to i (255 = unreachable).
function bfsPruning(size: number, moves: number[], next: (i: number, m: number) => number): Uint8Array {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const i = queue[head++];
    const d = dist[i] + 1;
    for (const m of moves) {
      const j = next(i, m);
      if (j >= 0 && j < size && dist[j] === 255) {
        dist[j] = d;
        queue[tail++] = j;
      }
    }
  }
  return dist;
}

const parityAfter = (p: number, m: number): number => (m % 3 === 1 ? p : 1 - p);

let T: {
  twist: Int32Array; flip: Int32Array; slice: Int32Array; slice2: Int32Array;
  frtobr: Int32Array;
  urftodlf: Int32Array; urtodf: Int32Array; urtoul: Int32Array; ubtodf: Int32Array;
  sliceTwist: Uint8Array; sliceFlip: Uint8Array;
  sliceURFtoDLFParity: Uint8Array; sliceURtoDFParity: Uint8Array;
  merge: Int32Array;
} | null = null;

function initTables(): void {
  if (T !== null) return;
  const twist = buildMoveTable(N_TWIST, setTwist, getTwist);
  const flip = buildMoveTable(N_FLIP, setFlip, getFlip);
  const slice = buildMoveTable(N_SLICE, setSlice, getSlice);
  const slice2 = buildMoveTable(N_SLICE2, (c, v) => setFRtoBR(c, v), (c) => getFRtoBR(c) % 24);
  // The full (slice, slicePerm) table: the perm transition under a non-phase-2 move
  // depends on the slice, so phase 1's replay must track them jointly, not via slice2.
  const frtobr = buildMoveTable(N_FRTOBR, setFRtoBR, getFRtoBR);
  const urftodlf = buildMoveTable(N_URFTODLF, setURFtoDLF, getURFtoDLF);
  const urtodf = buildMoveTable(N_URTODF, setURtoDF, getURtoDF);
  const urtoul = buildMoveTable(N_URTOUL, setURtoUL, getURtoUL);
  const ubtodf = buildMoveTable(N_UBTODF, setUBtoDF, getUBtoDF);

  // Phase-1 pruning: (twist, slice) and (flip, slice) combined depths.
  const sliceTwist = bfsPruning(N_SLICE * N_TWIST, ALL_MOVES, (i, m) => {
    const s = i % N_SLICE;
    const t = (i / N_SLICE) | 0;
    return twist[t * 18 + m] * N_SLICE + slice[s * 18 + m];
  });
  const sliceFlip = bfsPruning(N_SLICE * N_FLIP, ALL_MOVES, (i, m) => {
    const s = i % N_SLICE;
    const fl = (i / N_SLICE) | 0;
    return flip[fl * 18 + m] * N_SLICE + slice[s * 18 + m];
  });
  // Phase-2 pruning: (corner coord, middle-edge perm, parity) combined depths.
  const sliceURFtoDLFParity = bfsPruning(N_SLICE2 * N_URFTODLF * 2, MOVES2, (i, m) => {
    const p = i % 2;
    const s2 = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (urftodlf[c * 18 + m] * N_SLICE2 + slice2[s2 * 18 + m]) * 2 + parityAfter(p, m);
  });
  const sliceURtoDFParity = bfsPruning(N_SLICE2 * N_URTODF * 2, MOVES2, (i, m) => {
    const p = i % 2;
    const s2 = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (urtodf[c * 18 + m] * N_SLICE2 + slice2[s2 * 18 + m]) * 2 + parityAfter(p, m);
  });

  // Merge: (URtoUL restricted to phase 2, UBtoDF restricted) -> URtoDF, 336 x 336.
  const merge = new Int32Array(336 * 336);
  const a = solvedCube();
  const b = solvedCube();
  const comb = solvedCube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      resetCube(a);
      setURtoUL(a, x);
      resetCube(b);
      setUBtoDF(b, y);
      let ok = true;
      for (let j = 0; j < 12; j++) {
        if (a.ep[j] !== -1) {
          if (b.ep[j] !== -1) { ok = false; break; }
          comb.ep[j] = a.ep[j];
        } else {
          comb.ep[j] = b.ep[j];
        }
      }
      merge[x * 336 + y] = ok ? getURtoDF(comb) : -1;
    }
  }

  T = { twist, flip, slice, slice2, frtobr, urftodlf, urtodf, urtoul, ubtodf, sliceTwist, sliceFlip, sliceURFtoDLFParity, sliceURtoDFParity, merge };
}

// ---------------------------------------------------------------- search
// Node budgets are fixed work counts (never the clock), so two runs agree byte for byte.
const NODES_STAGE1 = 50_000_000; // cap on the first-solution search; practically never binds
const NODES_STAGE2 = 45_000_000; // improvement budget per cube
const MAX_LEN = 22;

function solveCube(cube: CubeT, maxLength: number, nodeBudget: number, first: boolean, seed: number[] | null): { moves: number[] | null; nodes: number } {
  const t = T as NonNullable<typeof T>;
  const flip0 = getFlip(cube);
  const twist0 = getTwist(cube);
  const slice0 = getSlice(cube);
  const frtobr0 = getFRtoBR(cube);
  const parity0 = cornerParity(cube);
  const urftodlf0 = getURFtoDLF(cube);
  const urtoul0 = getURtoUL(cube);
  const ubtodf0 = getUBtoDF(cube);

  const path = new Int8Array(64);
  let best: number[] | null = seed ? seed.slice() : null;
  let bestLen = seed ? seed.length : maxLength + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (flip: number, twist: number, slice: number): number =>
    Math.max(t.sliceFlip[flip * N_SLICE + slice], t.sliceTwist[twist * N_SLICE + slice]);
  const dist2 = (urtodf: number, urftodlf: number, slice2: number, parity: number): number =>
    Math.max(
      t.sliceURtoDFParity[(urtodf * N_SLICE2 + slice2) * 2 + parity],
      t.sliceURFtoDLFParity[(urftodlf * N_SLICE2 + slice2) * 2 + parity],
    );

  function phase2(depth: number, togo: number, urtodf: number, urftodlf: number, slice2: number, parity: number, last: number): boolean {
    if (++spent > nodeBudget) {
      stop = true;
      return false;
    }
    if (togo === 0) return dist2(urtodf, urftodlf, slice2, parity) === 0;
    if (dist2(urtodf, urftodlf, slice2, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (
        phase2(
          depth + 1,
          togo - 1,
          t.urtodf[urtodf * 18 + m],
          t.urftodlf[urftodlf * 18 + m],
          t.slice2[slice2 * 18 + m],
          parityAfter(parity, m),
          (m / 3) | 0,
        )
      ) {
        return true;
      }
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1: number): void {
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = t.urftodlf[urftodlf * 18 + m];
      frtobr = t.frtobr[frtobr * 18 + m];
      parity = parityAfter(parity, m);
      urtoul = t.urtoul[urtoul * 18 + m];
      ubtodf = t.ubtodf[ubtodf * 18 + m];
    }
    const slice2 = frtobr % 24;
    const urtodf = t.merge[urtoul * 336 + ubtodf];
    if (urtodf < 0) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, slice2, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, slice2, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth: number, togo: number, flip: number, twist: number, slice: number, last: number): void {
    if (++spent > nodeBudget) {
      stop = true;
      return;
    }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1,
        togo - 1,
        t.flip[flip * 18 + m],
        t.twist[twist * 18 + m],
        t.slice[slice * 18 + m],
        (m / 3) | 0,
      );
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodeBudget) };
}

// ---------------------------------------------------------------- main
function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

  initTables();
  for (const id of readdirSync(I).sort()) {
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    // Stage 1: a first solution of at most 22 moves (24, then 26, if 22 fails).
    let best: number[] | null = null;
    for (const ml of [22, 24, 26]) {
      const r = solveCube(cube, ml, NODES_STAGE1, true, null);
      if (r.moves !== null) {
        best = r.moves;
        break;
      }
    }
    // Stage 2: keep searching for shorter ones until the per-cube node budget is spent.
    if (best !== null) {
      const r2 = solveCube(cube, MAX_LEN, NODES_STAGE2, false, best);
      if (r2.moves !== null) best = r2.moves;
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), (best ?? []).map(moveName).join(' ') + '\n');
  }
}

if (process.argv[1] !== undefined && process.argv[1].endsWith('main.ts')) main();

export {
  solvedCube, resetCube, applyBasic, turn, isSolved, moveName, fromFacelets, toFacelets,
  getTwist, setTwist, getFlip, setFlip, getSlice, setSlice, getSlicePerm, setSlicePerm,
  getFRtoBR, setFRtoBR, getURFtoDLF, setURFtoDLF, getURtoDF, setURtoDF,
  getURtoUL, setURtoUL, getUBtoDF, setUBtoDF, cornerParity,
  initTables, solveCube, BASIC,
};
export function tables(): NonNullable<typeof T> {
  initTables();
  return T as NonNullable<typeof T>;
}
