/* ============================== 1. CORE ============================== */
const VMAX = 145, DT = 1 / 240, R_COIN = 3.06, R_STR = 4.68, SHAPE_R = 2.6, POCKET_R = 6.4, PK = 47.9;
const POCKETS = [[PK, PK], [-PK, PK], [-PK, -PK], [PK, -PK]];
const BASE = 37, SLIDE = 28;
const SEAT_DIR = [[0, 1], [1, 0], [0, -1], [-1, 0]]; // bottom, right, top, left (counter-clockwise on screen)

function mulberry(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const TAU = Math.PI * 2;
function rng(seed) { return mulberry(seed); }
function gauss(r) { return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r()); }
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
/* Plain sqrt instead of Math.hypot: sqrt is exact IEEE arithmetic, Math.hypot can differ in the last bit between JS engines.
   The shot physics must give the same result on every phone and on the server, so players can simulate shots locally. */
const hyp = (a, b) => Math.sqrt(a * a + b * b);

/* ---------- physics world: circles on a 100x100 board, no DOM ---------- */
class World {
  constructor() { this.b = []; this.ev = []; this.rec = true; }
  add(o) { this.b.push(o); return o; }
  clone() { const w = new World(); w.rec = false; w.b = this.b.map(o => Object.assign({}, o)); return w; }
  moving() { const b = this.b; for (let i = 0; i < b.length; i++) { const o = b[i]; if (o.alive && (o.vx !== 0 || o.vy !== 0)) return true; } return false; }
  step() {
    const b = this.b, n = b.length, ev = this.ev;
    for (let i = 0; i < n; i++) {
      const o = b[i]; if (!o.alive) continue;
      let sp = hyp(o.vx, o.vy);
      if (sp > 0) {
        const ns = sp - (0.55 * sp + 12) * DT;
        if (ns <= 0.3) { o.vx = 0; o.vy = 0; }
        else { const k = ns / sp; o.vx *= k; o.vy *= k; o.x += o.vx * DT; o.y += o.vy * DT; }
      }
      // pockets
      for (let p = 0; p < 4; p++) {
        const dx = o.x - POCKETS[p][0], dy = o.y - POCKETS[p][1];
        if (dx * dx + dy * dy < POCKET_R * POCKET_R) { o.alive = false; o.vx = o.vy = 0; ev.push({ t: 'pot', o, p, x: o.x, y: o.y }); break; }
      }
      if (!o.alive) continue;
      // walls
      const lim = 50 - o.r;
      if (o.x > lim) { o.x = lim; if (o.vx > 0) { if (this.rec) ev.push({ t: 'wall', v: o.vx }); o.vx = -o.vx * 0.78; } }
      else if (o.x < -lim) { o.x = -lim; if (o.vx < 0) { if (this.rec) ev.push({ t: 'wall', v: -o.vx }); o.vx = -o.vx * 0.78; } }
      if (o.y > lim) { o.y = lim; if (o.vy > 0) { if (this.rec) ev.push({ t: 'wall', v: o.vy }); o.vy = -o.vy * 0.78; } }
      else if (o.y < -lim) { o.y = -lim; if (o.vy < 0) { if (this.rec) ev.push({ t: 'wall', v: -o.vy }); o.vy = -o.vy * 0.78; } }
    }
    // pair collisions
    for (let i = 0; i < n; i++) {
      const a = b[i]; if (!a.alive) continue;
      for (let j = i + 1; j < n; j++) {
        const c = b[j]; if (!c.alive) continue;
        if (a.vx === 0 && a.vy === 0 && c.vx === 0 && c.vy === 0) continue;
        const dx = c.x - a.x, dy = c.y - a.y, rr = a.r + c.r;
        if (dx > rr || dx < -rr || dy > rr || dy < -rr) continue;
        const d2 = dx * dx + dy * dy; if (d2 >= rr * rr) continue;
        let d = Math.sqrt(d2), nx, ny;
        if (d < 1e-6) { nx = 1; ny = 0; d = 0; } else { nx = dx / d; ny = dy / d; }
        const ia = 1 / a.m, ic = 1 / c.m, ov = rr - d + 0.001, sum = ia + ic;
        a.x -= nx * ov * ia / sum; a.y -= ny * ov * ia / sum;
        c.x += nx * ov * ic / sum; c.y += ny * ov * ic / sum;
        const vn = (c.vx - a.vx) * nx + (c.vy - a.vy) * ny;
        if (vn < 0) {
          const j2 = -(1 + 0.93) * vn / sum;
          a.vx -= j2 * ia * nx; a.vy -= j2 * ia * ny; c.vx += j2 * ic * nx; c.vy += j2 * ic * ny;
          if (this.rec) ev.push({ t: 'hit', v: -vn, k: a.k === 's' || c.k === 's' ? 's' : 'c' });
        }
      }
    }
  }
  runToRest(maxT) { const lim = (maxT || 14) / DT; let n = 0; while (n < lim && this.moving()) { this.step(); n++; } return n * DT; }
}
function mkBody(id, k, col, x, y, val, rad) {
  const s = k === 's';
  return { id, k, col, r: rad || (s ? R_STR : R_COIN), m: s ? 1.7 : 1, x, y, vx: 0, vy: 0, alive: true, val: val || 0 };
}

/* ---------- nature shapes made of small pieces ---------- */
const SHAPE_GAP = 2 * SHAPE_R + 0.5;
function dense(fn, t0, t1, n) { const a = []; for (let i = 0; i <= n; i++) a.push(fn(t0 + (t1 - t0) * i / n)); return a; }
function lineTo(pts) { const a = []; for (let i = 0; i < pts.length - 1; i++) { for (let k = 0; k < 40; k++) { const t = k / 40; a.push([pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t]); } } a.push(pts[pts.length - 1]); return a; }
function bez(p0, p1, p2, p3) { return dense(t => { const u = 1 - t; return [u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]]; }, 0, 1, 80); }
/* n points spread evenly along a dense polyline (closed loop or open line) */
function spread(poly, n, closed) {
  const cum = [0]; for (let i = 1; i < poly.length; i++) cum.push(cum[i - 1] + hyp(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]));
  const L = cum[cum.length - 1], out = [], m = closed ? n : n - 1; let j = 1;
  for (let i = 0; i < n; i++) { const d = L * i / (m || 1); while (j < cum.length - 1 && cum[j] < d) j++; const a = poly[j - 1], b = poly[j], seg = cum[j] - cum[j - 1] || 1, t = (d - cum[j - 1]) / seg; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  return out;
}
function polyLen(poly) { let L = 0; for (let i = 1; i < poly.length; i++) L += hyp(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]); return L; }
/* strokes: {c: closed poly} | {o: open poly} | {p: [points]} | {r: [cx, cy, radius, count, startAngle]} */
const SHAPES = {
  heart: { name: 'Heart', size: 26, build: () => [{ c: dense(t => [16 * Math.pow(Math.sin(t), 3) / 17, -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 17 + .06], 0, TAU, 600) }, { p: [[0, .14]] }] },
  flower: {
    name: 'Flower', size: 27, build: () => {
      const s = [{ p: [[0, 0]] }]; for (let i = 0; i < 5; i++) { const a = -Math.PI / 2 + i * TAU / 5; s.push({ r: [Math.cos(a) * .6, Math.sin(a) * .6, .235, 6, a + Math.PI] }); } return s;
    }
  },
  leaf: {
    name: 'Leaf', size: 28, build: () => {
      const w = t => .56 * Math.pow(Math.sin(Math.PI * t), .8), L = dense(t => [-w(t), -.95 + 1.5 * t], 0, 1, 300), R = dense(t => [w(t), -.95 + 1.5 * t], 1, 0, 300);
      return [{ c: L.concat(R) }, { o: lineTo([[0, -.65], [0, .4]]) }, { p: [[-.24, -.22], [.24, -.22], [-.24, .12], [.24, .12], [.01, .74], [.07, .97]] }];
    }
  },
  clover: {
    name: 'Clover', size: 27, build: () => {
      const s = [{ p: [[0, 0]] }], d = .44; [[-d, -d], [d, -d], [-d, d], [d, d]].forEach(c => s.push({ r: [c[0], c[1], .26, 7, 0] }));
      s.push({ p: [[0, .66], [.06, .8], [.14, .94]] }); return s;
    }
  },
  drop: { name: 'Droplet', size: 26, build: () => [{ c: dense(t => [.72 * Math.sin(t) * Math.sin(t / 2), -Math.cos(t) * .95 + .02], 0, TAU, 600) }, { c: dense(t => [.34 * Math.sin(t) * Math.sin(t / 2), -Math.cos(t) * .45 + .3], 0, TAU, 400) }] },
  moon: {
    name: 'Crescent', size: 27, build: () => {
      const ci = [.42, -.12], ri = .78, o = dense(t => [Math.cos(t) * .95, Math.sin(t) * .95], 0, TAU, 900).filter(p => hyp(p[0] - ci[0], p[1] - ci[1]) > ri - .01),
        i = dense(t => [ci[0] + Math.cos(t) * ri, ci[1] + Math.sin(t) * ri], 0, TAU, 900).filter(p => hyp(p[0], p[1]) < .95 - .01);
      return [{ o: o.concat(i.slice().reverse()) }, { p: [[-.2, -.1]] }];
    }
  },
  tulip: {
    name: 'Tulip', size: 28, build: () => {
      const L = bez([0, .45], [-.5, .45], [-.58, 0], [-.5, -.85]), R = bez([.5, -.85], [.58, 0], [.5, .45], [0, .45]), mid = lineTo([[-.5, -.85], [-.22, -.5], [0, -.98], [.22, -.5], [.5, -.85]]);
      return [{ c: L.concat(mid).concat(R) }, { o: lineTo([[0, .52], [0, .98]]) }, { p: [[-.2, .8], [-.4, .64]] }];
    }
  },
  pine: { name: 'Pine', size: 27, build: () => [{ c: lineTo([[0, -1], [-.42, -.42], [-.2, -.42], [-.6, .16], [-.28, .16], [-.72, .7], [-.12, .7], [-.12, .98], [.12, .98], [.12, .7], [.72, .7], [.28, .16], [.6, .16], [.2, -.42], [.42, -.42], [0, -1]]) }] }
};
/* returns [[x,y]...] in board units for a shape */
function shapePoints(key) {
  const S = SHAPES[key], size = S.size, pts = [];
  const add = p => { for (const q of pts) if (hyp(q[0] - p[0], q[1] - p[1]) < SHAPE_GAP * .94) return; pts.push(p); };
  S.build().forEach(st => {
    let a = [];
    if (st.c) { const P = polyLen(st.c.map(p => [p[0] * size, p[1] * size])); a = spread(st.c, Math.max(6, Math.floor(P / SHAPE_GAP)), true); }
    else if (st.o) { const P = polyLen(st.o.map(p => [p[0] * size, p[1] * size])); a = spread(st.o, Math.max(2, Math.floor(P / SHAPE_GAP) + 1), false); }
    else if (st.p) a = st.p; else if (st.r) { const r = st.r, off = r[4] || 0; for (let i = 0; i < r[3]; i++) { const t = off + i * TAU / r[3]; a.push([r[0] + Math.cos(t) * r[2], r[1] + Math.sin(t) * r[2]]); } }
    a.forEach(p => add([p[0] * size, p[1] * size]));
  });
  return pts;
}
const SHAPE_KEYS = Object.keys(SHAPES), FRAME_ORDER = ['heart', 'leaf', 'flower', 'drop', 'clover', 'moon', 'tulip', 'pine'];

/* ---------- rules ---------- */
const FREE_TARGET = 120; // Freestyle: first to this many points wins
const MODES = {
  pool: { name: 'Disc Pool', per: 9, queen: true, rule: 'Disc Pool' },
  carrom: { name: 'Carrom', per: 9, queen: true, rule: 'Carrom, cover the queen' },
  free: { name: 'Freestyle', per: 9, queen: true, rule: 'Freestyle, first to 120' },
  timed: { name: 'Timed Pieces', per: 9, queen: false, rule: 'Timed Pieces', count: true, uniform: true, timed: true },
  shape: { name: 'Shape Frames', per: 0, queen: false, rule: 'Shape Frames', count: true, uniform: true, shape: true },
  frames: { name: 'All Shapes', per: 0, queen: false, rule: 'All Shape Frames', count: true, uniform: true, shape: true, frames: true }
};
/* how many piece colours a match uses: one per player (3 or 4 players), two for 1v1 / teams / freestyle, one for the count-only modes */
function nColors(mode, setup) { const M = MODES[mode]; if (M.uniform) return 1; return setup.team ? 2 : Math.max(2, setup.n); }
/* Freestyle colours are fixed because they carry the points: black 10, white 20, red 30, green 40 (queen 50) */
function styleFor(mode, base) { const s = Object.assign({}, base); if (MODES[mode].uniform) s.c1 = s.c0; if (mode === 'free') { s.c0 = 0; s.c1 = 3; s.c2 = 5; s.c3 = 17; } return s; }
function strikerPos(seat, s) { const d = SEAT_DIR[seat]; return d[0] === 0 ? [s, d[1] * BASE] : [d[0] * BASE, s]; }

class Match {
  /* cfg: { mode, players:[{seat,name,icon,human,diff}], team:bool, scoreMode:bool, seed } */
  constructor(cfg) {
    this.cfg = cfg; this.mode = cfg.mode; this.team = !!cfg.team;
    this.players = cfg.players.slice().sort((a, b) => a.seat - b.seat);
    this.n = this.players.length;
    const MM = this.M = MODES[this.mode]; this.nCol = nColors(this.mode, { n: this.n, team: this.team }); this.scoreMode = this.mode === 'free' || !!cfg.scoreMode || !!MM.count;
    this.timed = !!MM.timed; this.timeLeft = cfg.time || 0; this.frames = MM.frames ? FRAME_ORDER.slice() : null; this.frame = 0; this.cleared = false; this.lost = false; this.lastPot = -1; this.shape = null; this.shotsLeft = 0;
    this.players.forEach((p, i) => { p.idx = i; p.col = this.team ? p.seat % 2 : this.nCol >= 3 ? i : i % 2; p.score = 0; p.list = []; });
    this.r = rng(cfg.seed || (Math.random() * 1e9) | 0);
    this.world = new World();
    this.potted = [[], [], [], []];
    this.queen = { state: 'board', by: -1 };
    this.turn = 0; this.over = false; this.winner = -1; this.shots = 0;
    this.buildLayout();
    this.striker = this.world.add(mkBody('S', 's', -1, 0, BASE, 0));
    this.placeStriker(0);
  }
  buildLayout() {
    const W = this.world, M = MODES[this.mode], sp = 2 * R_COIN + 0.14, pos = [];
    if (M.shape) { this.loadShape(); return; }
    /* pieces per colour: 9 (2 colours), 7 (3 colours), 6 (4 colours) = 18 / 21 / 24 + the queen */
    const FV = [10, 20, 30, 40], val = col => M.uniform ? 1 : this.mode === 'free' ? FV[col] : (col === 0 ? 10 : 20);
    let id = 0; const add = (x, y, col) => { const c = W.add(mkBody('c' + id, 'c', M.uniform ? 0 : col, x, y, val(col))); id++; return c; };
    const per = this.nCol === 2 ? 9 : this.nCol === 3 ? 7 : 6, total = this.nCol === 1 ? 18 : this.nCol * per, slots = [];
    for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3 + Math.PI / 6; slots.push([Math.cos(a) * sp, Math.sin(a) * sp]); }
    for (let j = 0; j < 12; j++) { const corner = j % 2 === 0, a = j * Math.PI / 6 + Math.PI / 6, d = corner ? 2 * sp : sp * Math.sqrt(3); slots.push([Math.cos(a) * d, Math.sin(a) * d]); }
    if (total > 18) for (let k = 0; k < 6; k += total === 21 ? 2 : 1) { const a = k * Math.PI / 3 + Math.PI / 6; slots.push([Math.cos(a) * 3 * sp, Math.sin(a) * 3 * sp]); }
    slots.forEach((s, i) => add(s[0], s[1], i % this.nCol));   // colours go round the players so every colour is spread over the whole rack
    if (M.queen) { this.queenBody = W.add(mkBody('q', 'q', 2, 0, 0, 50)); }
  }
  loadShape() {
    const key = this.frames ? this.frames[this.frame] : (this.cfg.shape || SHAPE_KEYS[Math.floor(this.r() * SHAPE_KEYS.length)]);
    this.shape = key; const pts = shapePoints(key); let id = 0;
    for (const p of pts) this.world.add(mkBody('c' + (id++), 'c', 0, p[0], p[1], 1, SHAPE_R));
    if (this.frames) this.shotsLeft = pts.length + 10;
  }
  reload() { this.world.b = this.world.b.filter(o => o.k === 's'); this.buildLayout(); }
  teamTotal(p) { return this.team ? this.players.reduce((a, q) => a + (q.col === p.col ? q.score : 0), 0) : p.score; }
  pickWinner() { let best = -1, bi = 0; this.players.forEach((q, i) => { const s = this.teamTotal(q); if (s > best || (s === best && i === this.lastPot)) { best = s; bi = i; } }); return bi; }
  finishByTime() { this.winner = this.pickWinner(); this.over = true; }
  get cur() { return this.players[this.turn]; }
  coins() { return this.world.b.filter(o => o.alive && o.k !== 's'); }
  isFree(x, y, r) { r = r || R_STR; for (const o of this.world.b) { if (!o.alive || o.k === 's') continue; if (hyp(o.x - x, o.y - y) < o.r + r + 0.05) return false; } return true; }
  slotFree(seat, s) { const p = strikerPos(seat, s); return this.isFree(p[0], p[1]); }
  nearestFree(seat, s) {
    if (this.slotFree(seat, s)) return s;
    for (let d = 0.5; d <= 2 * SLIDE; d += 0.5) { for (const sg of [1, -1]) { const t = s + sg * d; if (Math.abs(t) <= SLIDE && this.slotFree(seat, t)) return t; } }
    return s;
  }
  placeStriker(s) {
    const seat = this.cur.seat; s = this.nearestFree(seat, clamp(s, -SLIDE, SLIDE));
    const p = strikerPos(seat, s), S = this.striker; S.x = p[0]; S.y = p[1]; S.vx = S.vy = 0; S.alive = true; this.slide = s; return s;
  }
  /* own coin / opponent coin in colour modes */
  isOwn(p, c) { return c.k === 'c' && c.col === p.col; }
  canTarget(p, c) { if (this.scoreMode) return true; if (c.k === 'q') return this.queen.state === 'board'; return this.isOwn(p, c); }
  remaining(col) { let n = 0; for (const o of this.world.b) if (o.alive && o.k === 'c' && o.col === col) n++; return n; }
  respawn(o) {
    o.vx = o.vy = 0; o.alive = true;
    for (let k = 0; k < 400; k++) {
      const rad = k === 0 ? 0 : 1.2 * Math.sqrt(k) * 1.5, a = k * 2.399;
      const x = Math.cos(a) * rad, y = Math.sin(a) * rad;
      let ok = true;
      for (const q of this.world.b) { if (q === o || !q.alive || q.k === 's') continue; if (hyp(q.x - x, q.y - y) < q.r + o.r + 0.05) { ok = false; break; } }
      if (ok) { o.x = x; o.y = y; o.returned = true; return; }
    }
    o.x = 0; o.y = 0;
  }
  fire(dx, dy, power) { const l = hyp(dx, dy) || 1, v = clamp(power, 0.05, 1) * VMAX; this.striker.vx = dx / l * v; this.striker.vy = dy / l * v; this.shots++; if (this.frames) this.shotsLeft--; }

  /* called when everything has stopped. returns {msgs, again, winner, returned:[bodies], foul} */
  afterRest() {
    const ev = this.world.ev, pots = ev.filter(e => e.t === 'pot').map(e => e.o);
    ev.length = 0;
    const p = this.cur, msgs = [], returned = [], St = this.striker;
    const coins = pots.filter(o => o.k !== 's'), foul = !St.alive;
    let again = false, ownPot = 0, oppPot = 0, queenNow = false;
    const wasPending = this.queen.state === 'pending' && this.queen.by === this.turn;

    if (!this.scoreMode) {
      for (const c of coins) {
        if (c.k === 'q') { queenNow = true; continue; }
        this.potted[c.col].push(c);
        if (c.col === p.col) ownPot++; else oppPot++;
      }
      if (ownPot) { again = true; msgs.push({ t: ownPot > 1 ? ownPot + ' pieces potted! Go again' : 'Nice pot! Go again', k: 'good' }); }
      if (oppPot) { const cnt = oppPot; msgs.push({ t: (cnt > 1 ? cnt + ' opponent pieces' : 'Opponent piece') + ' potted - credited to them', k: 'bad' }); }
      // queen cover rule
      const Q = this.queen;
      if (queenNow && !foul && this.mode === 'pool') { Q.state = 'done'; again = true; msgs.push({ t: 'Queen potted! Go again', k: 'good' }); }
      else if (queenNow && !foul) {
        Q.state = 'pending'; Q.by = this.turn; again = true;
        if (this.remaining(p.col) === 0 || ownPot) { Q.state = 'done'; msgs.push({ t: 'Queen covered!', k: 'good' }); }
        else msgs.push({ t: 'Queen potted - cover it now!', k: 'good' });
      } else if (queenNow && foul) { this.respawn(this.queenBody); returned.push(this.queenBody); Q.state = 'board'; }
      else if (wasPending) {
        if (ownPot && !foul) { Q.state = 'done'; msgs.push({ t: 'Queen covered!', k: 'good' }); again = true; }
        else { Q.state = 'board'; this.respawn(this.queenBody); returned.push(this.queenBody); msgs.push({ t: 'Queen not covered - back to centre', k: 'bad' }); again = false; }
      }
      if (foul) {
        again = false;
        if (Q.state === 'pending' && Q.by === this.turn) { Q.state = 'board'; if (!returned.includes(this.queenBody)) { this.respawn(this.queenBody); returned.push(this.queenBody); } }
        const own = this.potted[p.col]; const back = own.pop();
        msgs.unshift({ t: back ? 'Foul! Striker potted - a piece returns' : 'Foul! Striker potted', k: 'bad' });
        if (back) { this.respawn(back); returned.push(back); }
      }
    } else if (this.mode === 'free') {
      const Q = this.queen, pieces = coins.filter(o => o.k !== 'q'), queenIn = coins.length > pieces.length;
      pieces.forEach(c => { p.score += c.val; p.list.push(c); }); if (pieces.length) { this.lastPot = p.idx; again = true; }
      const cover = () => { p.score += 50; Q.state = 'done'; msgs.push({ t: 'Queen covered! +50', k: 'good' }); again = true; };
      const back = () => { this.respawn(this.queenBody); returned.push(this.queenBody); Q.state = 'board'; };
      if (foul) {
        again = false;
        if (queenIn || wasPending) { back(); msgs.push({ t: 'Queen goes back to the centre', k: 'bad' }); }
        const ret = p.list.pop(); msgs.unshift({ t: ret ? 'Foul! Striker potted - a piece returns' : 'Foul! Striker potted', k: 'bad' });
        if (ret) { p.score -= ret.val; this.respawn(ret); returned.push(ret); }
      } else {
        if (queenIn) {
          if (!pieces.length && !this.world.b.some(o => o.alive && o.k === 'c')) { back(); msgs.push({ t: "The queen can't be the last piece - back to the centre", k: 'bad' }); }
          else if (pieces.length) cover();
          else { Q.state = 'pending'; Q.by = this.turn; again = true; msgs.push({ t: 'Queen potted - cover it now!', k: 'good' }); }
        } else if (wasPending) {
          if (pieces.length) cover(); else { back(); msgs.push({ t: 'Queen not covered - back to the centre', k: 'bad' }); again = false; }
        }
        if (pieces.length) msgs.unshift({ t: '+' + pieces.reduce((a, c) => a + c.val, 0) + ' points! Go again', k: 'good' });
      }
    } else {
      for (const c of coins) { p.score += c.val; p.list.push(c); } if (coins.length) this.lastPot = p.idx;
      if (coins.length) { const pts = coins.reduce((a, c) => a + c.val, 0); msgs.push({ t: this.M.count ? (coins.length > 1 ? coins.length + ' pieces potted! Go again' : 'Nice pot! Go again') : '+' + pts + ' points! Go again', k: 'good' }); again = true; }
      if (foul) {
        again = false; const back = p.list.pop();
        msgs.unshift({ t: back ? 'Foul! Striker potted - a piece returns' : 'Foul! Striker potted', k: 'bad' });
        if (back) { p.score -= back.val; this.respawn(back); returned.push(back); }
      }
    }
    if (!coins.length && !foul && !msgs.length) msgs.push({ t: 'No pot', k: 'info' });

    // winner
    let win = -1, reloaded = false;
    if (this.frames) {
      if (this.coins().length === 0) {
        if (this.frame < this.frames.length - 1) { this.frame++; this.reload(); reloaded = true; msgs.push({ t: 'Frame complete!', k: 'good' }); again = true; }
        else { this.cleared = true; win = 0; this.winner = 0; }
      } else if (this.shotsLeft <= 0) { this.lost = true; win = 0; this.winner = -1; }
    } else if (!this.scoreMode) {
      for (let col = 0; col < this.nCol; col++) if (this.remaining(col) === 0 && (this.mode === 'pool' || this.queen.state === 'done')) win = col;
      if (win >= 0) this.winner = p.col === win ? p.idx : this.players.find(q => q.col === win).idx;
    } else if (this.mode === 'free' && this.teamTotal(p) >= FREE_TARGET) { this.winner = p.idx; win = p.idx;
    } else if (this.coins().length === 0) {
      if (this.timed) { this.reload(); reloaded = true; msgs.push({ t: 'New rack!', k: 'good' }); }
      else { this.winner = this.pickWinner(); win = this.winner; }
    }
    if (win >= 0) { this.over = true; again = false; }
    if (!this.over) { if (!again) this.turn = (this.turn + 1) % this.n; }
    // striker back on the new baseline
    this.striker.alive = true; this.placeStriker(this.over ? 0 : this.turn === p.idx ? this.slide : 0);
    return { msgs, again, winner: this.over ? this.winner : -1, over: this.over, returned, foul, next: this.turn, reloaded };
  }
  /* the player ran out of time: the turn passes to the next player */
  skipTurn() {
    if (this.over) return { msgs: [], next: this.turn };
    const p = this.cur, msgs = [{ t: p.name + ' ran out of time', k: 'bad' }];
    // a queen that was potted but not covered goes back, exactly like a missed cover shot
    if (this.queen && this.queen.state === 'pending' && this.queen.by === this.turn && this.queenBody) { this.queen.state = 'board'; this.respawn(this.queenBody); msgs.push({ t: 'Queen not covered - back to the centre', k: 'bad' }); }
    this.turn = (this.turn + 1) % this.n;
    this.striker.alive = true; this.placeStriker(0);
    return { msgs, next: this.turn };
  }
  /* shown on the player card */
  potCount(p) { return this.scoreMode ? this.teamTotal(p) : this.potted[p.col].length; }
  isWinner(p) { if (this.winner < 0) return false; const w = this.players[this.winner]; return this.scoreMode && !this.team ? w === p : w.col === p.col; }
}


module.exports = { Match, World, MODES, SHAPES, shapePoints, FRAME_ORDER, FREE_TARGET, DT, SLIDE, strikerPos };
