/* Chess bot: alpha-beta search with iterative deepening, quiescence, transposition
   table, killer/history ordering. Strength (Elo 100-2500) is scaled by search depth,
   time, quiescence on/off, evaluation noise and an occasional random "blunder". */
(function (global) {
  'use strict';

  const L = global.ChessLib || require('./chess.js');
  const { P, N, B, R, Q, K } = L;

  const VAL = [0, 100, 320, 330, 500, 900, 0];
  const ORDER_VAL = [0, 100, 320, 330, 500, 900, 1200];
  const PHASE_W = [0, 0, 1, 1, 2, 4, 0];

  // Piece-square tables from White's point of view, index 0 = a8.
  const PST_P = [
    0, 0, 0, 0, 0, 0, 0, 0,
    50, 50, 50, 50, 50, 50, 50, 50,
    10, 10, 20, 30, 30, 20, 10, 10,
    5, 5, 10, 25, 25, 10, 5, 5,
    0, 0, 0, 20, 20, 0, 0, 0,
    5, -5, -10, 0, 0, -10, -5, 5,
    5, 10, 10, -20, -20, 10, 10, 5,
    0, 0, 0, 0, 0, 0, 0, 0];
  const PST_N = [
    -50, -40, -30, -30, -30, -30, -40, -50,
    -40, -20, 0, 0, 0, 0, -20, -40,
    -30, 0, 10, 15, 15, 10, 0, -30,
    -30, 5, 15, 20, 20, 15, 5, -30,
    -30, 0, 15, 20, 20, 15, 0, -30,
    -30, 5, 10, 15, 15, 10, 5, -30,
    -40, -20, 0, 5, 5, 0, -20, -40,
    -50, -40, -30, -30, -30, -30, -40, -50];
  const PST_B = [
    -20, -10, -10, -10, -10, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 10, 10, 5, 0, -10,
    -10, 5, 5, 10, 10, 5, 5, -10,
    -10, 0, 10, 10, 10, 10, 0, -10,
    -10, 10, 10, 10, 10, 10, 10, -10,
    -10, 5, 0, 0, 0, 0, 5, -10,
    -20, -10, -10, -10, -10, -10, -10, -20];
  const PST_R = [
    0, 0, 0, 0, 0, 0, 0, 0,
    5, 10, 10, 10, 10, 10, 10, 5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    0, 0, 0, 5, 5, 0, 0, 0];
  const PST_Q = [
    -20, -10, -10, -5, -5, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 5, 5, 5, 0, -10,
    -5, 0, 5, 5, 5, 5, 0, -5,
    0, 0, 5, 5, 5, 5, 0, -5,
    -10, 5, 5, 5, 5, 5, 0, -10,
    -10, 0, 5, 0, 0, 0, 0, -10,
    -20, -10, -10, -5, -5, -10, -10, -20];
  const KING_MID = [
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -20, -30, -30, -40, -40, -30, -30, -20,
    -10, -20, -20, -20, -20, -20, -20, -10,
    20, 20, 0, 0, 0, 0, 20, 20,
    20, 30, 10, 0, 0, 10, 30, 20];
  const KING_END = [
    -50, -40, -30, -20, -20, -30, -40, -50,
    -30, -20, -10, 0, 0, -10, -20, -30,
    -30, -10, 20, 30, 30, 20, -10, -30,
    -30, -10, 30, 40, 40, 30, -10, -30,
    -30, -10, 30, 40, 40, 30, -10, -30,
    -30, -10, 20, 30, 30, 20, -10, -30,
    -30, -30, 0, 0, 0, 0, -30, -30,
    -50, -30, -30, -30, -30, -30, -30, -50];
  const PST = [null, PST_P, PST_N, PST_B, PST_R, PST_Q];

  // Static evaluation, returned from the side to move's point of view.
  function evaluate(pos) {
    const b = pos.board;
    let score = 0, phase = 0, wb = 0, bb = 0, wMat = 0, bMat = 0, wk = 0, bk = 0;
    for (let sq = 0; sq < 64; sq++) {
      const p = b[sq];
      if (!p) continue;
      if (p > 0) {
        if (p === K) { wk = sq; continue; }
        score += VAL[p] + PST[p][sq]; phase += PHASE_W[p]; wMat += VAL[p];
        if (p === B) wb++;
      } else {
        const t = -p;
        if (t === K) { bk = sq; continue; }
        score -= VAL[t] + PST[t][sq ^ 56]; phase += PHASE_W[t]; bMat += VAL[t];
        if (t === B) bb++;
      }
    }
    if (phase > 24) phase = 24;
    score += (((KING_MID[wk] - KING_MID[bk ^ 56]) * phase + (KING_END[wk] - KING_END[bk ^ 56]) * (24 - phase)) / 24) | 0;
    if (wb >= 2) score += 30;
    if (bb >= 2) score -= 30;
    // Mop-up: in won endgames, drive the losing king to the edge and bring ours closer.
    if (phase <= 6) {
      const diff = wMat - bMat;
      if (diff >= 300 || diff <= -300) {
        const loser = diff > 0 ? bk : wk, winner = diff > 0 ? wk : bk;
        const lr = loser >> 3, lc = loser & 7;
        const centerDist = Math.max(3 - lr, lr - 4) + Math.max(3 - lc, lc - 4);
        const kd = Math.abs(lr - (winner >> 3)) + Math.abs(lc - (winner & 7));
        const bonus = centerDist * 10 + (14 - kd) * 4;
        score += diff > 0 ? bonus : -bonus;
      }
    }
    return score * pos.turn;
  }

  const INF = 1e9, MATE = 1e6, MATE_BOUND = MATE - 1000;
  const ABORT = { abort: true };
  const mkey = m => m.from | (m.to << 6) | ((m.promo < 0 ? -m.promo : m.promo) << 12);
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  class Engine {
    constructor() {
      this.tt = new Map();
      this.hist = new Int32Array(64 * 64);
      this.killers = [];
      this.maxPly = 64;
    }

    order(moves, ttKey, ply) {
      const k = this.killers[ply];
      for (const m of moves) {
        let s;
        const key = mkey(m);
        if (ttKey && key === ttKey) s = 1e7;
        else if (m.captured) s = 1e6 + ORDER_VAL[Math.abs(m.captured)] * 10 - ORDER_VAL[Math.abs(m.piece)] + (m.promo ? 5000 : 0);
        else if (m.promo) s = 9e5 + Math.abs(m.promo);
        else if (k && k[0] === key) s = 8e5;
        else if (k && k[1] === key) s = 7e5;
        else s = this.hist[m.from * 64 + m.to];
        m.s = s;
      }
      moves.sort((a, b) => b.s - a.s);
    }

    isRepetition() {
      const pos = this.pos, h = pos.history, n = h.length, stop = Math.max(0, n - pos.halfmove);
      for (let i = n - 4; i >= stop; i -= 2) if (h[i].hash === pos.hash) return true;
      return false;
    }

    tick() {
      if ((++this.nodes & 2047) === 0 && now() > this.deadline) throw ABORT;
    }

    quiesce(alpha, beta, ply) {
      this.tick();
      const pos = this.pos, stand = evaluate(pos);
      if (stand >= beta) return stand;
      if (stand > alpha) alpha = stand;
      if (ply >= this.maxPly) return stand;
      const moves = pos.genMoves(true);
      this.order(moves, 0, ply);
      for (const m of moves) {
        if (!m.promo && stand + ORDER_VAL[Math.abs(m.captured)] + 200 < alpha) continue; // delta pruning
        pos.make(m);
        if (pos.leftInCheck()) { pos.unmake(); continue; }
        const sc = -this.quiesce(-beta, -alpha, ply + 1);
        pos.unmake();
        if (sc >= beta) return sc;
        if (sc > alpha) alpha = sc;
      }
      return alpha;
    }

    negamax(depth, alpha, beta, ply) {
      this.tick();
      const pos = this.pos;
      if (pos.halfmove >= 100 || this.isRepetition()) return 0;
      if (ply >= this.maxPly) return evaluate(pos);
      const inCheck = pos.inCheck();
      if (inCheck) depth++; // check extension (also lets shallow bots see mates)
      if (depth <= 0) return this.useQuiesce ? this.quiesce(alpha, beta, ply) : evaluate(pos);

      const hash = pos.hash, e = this.tt.get(hash);
      let ttKey = 0;
      if (e) {
        ttKey = e.m;
        if (e.d >= depth) {
          let s = e.s;
          if (s > MATE_BOUND) s -= ply; else if (s < -MATE_BOUND) s += ply;
          if (e.f === 0) return s;
          if (e.f === 1 && s >= beta) return s;
          if (e.f === 2 && s <= alpha) return s;
        }
      }

      const moves = pos.genMoves(false);
      this.order(moves, ttKey, ply);
      const alpha0 = alpha;
      let best = -INF, bestKey = 0, legal = 0;
      for (const m of moves) {
        pos.make(m);
        if (pos.leftInCheck()) { pos.unmake(); continue; }
        legal++;
        const sc = -this.negamax(depth - 1, -beta, -alpha, ply + 1);
        pos.unmake();
        if (sc > best) {
          best = sc; bestKey = mkey(m);
          if (sc > alpha) {
            alpha = sc;
            if (alpha >= beta) {
              if (!m.captured && !m.promo) {
                const k = this.killers[ply] || (this.killers[ply] = [0, 0]);
                if (k[0] !== bestKey) { k[1] = k[0]; k[0] = bestKey; }
                this.hist[m.from * 64 + m.to] += depth * depth;
              }
              break;
            }
          }
        }
      }
      if (!legal) return inCheck ? -MATE + ply : 0;

      let s = best;
      if (s > MATE_BOUND) s += ply; else if (s < -MATE_BOUND) s -= ply;
      this.tt.set(hash, { d: depth, s, f: best <= alpha0 ? 2 : best >= beta ? 1 : 0, m: bestKey });
      return best;
    }

    // Search every root move. Moves within 2*noise of the best get exact scores so the
    // noisy pick at the end is fair; clearly worse moves are cut off cheaply.
    root(moves, depth, noise) {
      const pos = this.pos, res = [];
      let best = -INF;
      for (const m of moves) {
        const alpha = best === -INF ? -INF : best - 2 * noise;
        pos.make(m);
        const score = -this.negamax(depth - 1, -INF, -alpha, 1);
        pos.unmake();
        res.push({ m, score, exact: score > alpha });
        if (score > best) best = score;
      }
      return res;
    }

    bestMove(game, opts) {
      const pos = game.clone();
      this.pos = pos;
      const legal = pos.legalMoves();
      if (!legal.length) return null;
      if (legal.length === 1) return legal[0];
      if (opts.blunder > 0 && Math.random() < opts.blunder) return legal[(Math.random() * legal.length) | 0];

      const t0 = now();
      this.deadline = t0 + opts.time;
      this.nodes = 0;
      this.useQuiesce = opts.quiesce;
      this.killers = [];
      this.hist.fill(0);
      if (this.tt.size > 400000) this.tt.clear();

      this.order(legal, 0, 0);
      let order = legal, results = null;
      this.depthReached = 0;
      for (let d = 1; d <= opts.depth; d++) {
        let res;
        try { res = this.root(order, d, opts.noise); }
        catch (err) { if (err !== ABORT) throw err; break; }
        results = res;
        this.depthReached = d;
        order = res.slice().sort((a, b) => b.score - a.score).map(r => r.m);
        const top = Math.max(...res.map(r => r.score));
        if (top > MATE_BOUND) break;                    // found a forced mate
        if (now() - t0 > opts.time * 0.45) break;       // next depth would likely not finish
      }
      if (!results) return order[0];

      const best = Math.max(...results.map(r => r.score));
      const noise = opts.noise;
      let pick = null, pickVal = -Infinity;
      for (const r of results) {
        if (!r.exact || r.score < best - 2 * noise) continue;
        const v = r.score + (noise ? (Math.random() * 2 - 1) * noise : 0);
        if (v > pickVal) { pickVal = v; pick = r.m; }
      }
      return pick || order[0];
    }
  }

  // Map a target Elo (100-2500) to search parameters.
  function settingsForElo(elo) {
    elo = Math.max(100, Math.min(2500, elo));
    const t = (elo - 100) / 2400;
    return {
      depth: elo < 450 ? 1 : elo < 900 ? 2 : elo < 1400 ? 3 : elo < 1900 ? 4 : elo < 2250 ? 5 : 8,
      quiesce: elo >= 650,
      noise: Math.round(280 * Math.pow(1 - t, 1.8)),       // centipawns of randomness
      blunder: Math.max(0, (650 - elo) / 1400),            // chance of a random move
      time: Math.round(500 + t * 2500),                    // ms budget
    };
  }

  const api = { Engine, evaluate, settingsForElo };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ChessAI = api;
})(typeof window !== 'undefined' ? window : globalThis);
