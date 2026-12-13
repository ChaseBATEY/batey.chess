/* Chess rules engine: board, move generation, legality, SAN, draw detection.
   Squares are 0..63 with 0 = a8 and 63 = h1. Pieces: +1..+6 white, -1..-6 black. */
(function (global) {
  'use strict';

  const P = 1, N = 2, B = 3, R = 4, Q = 5, K = 6;
  const FLAG_EP = 1, FLAG_CASTLE = 2, FLAG_DOUBLE = 4;
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  const inB = (r, c) => r >= 0 && r < 8 && c >= 0 && c < 8;
  const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]]; // 0-3 rook, 4-7 bishop
  const KN = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
  const KNIGHT_T = [], KING_T = [], RAYS = [];
  for (let sq = 0; sq < 64; sq++) {
    const r = sq >> 3, c = sq & 7;
    KNIGHT_T[sq] = KN.filter(([dr, dc]) => inB(r + dr, c + dc)).map(([dr, dc]) => (r + dr) * 8 + c + dc);
    KING_T[sq] = DIRS.filter(([dr, dc]) => inB(r + dr, c + dc)).map(([dr, dc]) => (r + dr) * 8 + c + dc);
    RAYS[sq] = DIRS.map(([dr, dc]) => {
      const a = [];
      let rr = r + dr, cc = c + dc;
      while (inB(rr, cc)) { a.push(rr * 8 + cc); rr += dr; cc += dc; }
      return a;
    });
  }

  // Zobrist hashing (deterministic xorshift)
  let seed = 0x9E3779B9;
  const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed | 0; };
  const Z_P = [];
  for (let i = 0; i < 12; i++) { Z_P[i] = new Int32Array(64); for (let s = 0; s < 64; s++) Z_P[i][s] = rnd(); }
  const Z_C = new Int32Array(16); for (let i = 0; i < 16; i++) Z_C[i] = rnd();
  const Z_EP = new Int32Array(8); for (let i = 0; i < 8; i++) Z_EP[i] = rnd();
  const Z_SIDE = rnd();
  const pi = p => (p > 0 ? p - 1 : 5 - p);

  // Castling rights: 1 = white O-O, 2 = white O-O-O, 4 = black O-O, 8 = black O-O-O
  const CMASK = new Array(64).fill(15);
  CMASK[60] = 12; CMASK[63] = 14; CMASK[56] = 13; CMASK[4] = 3; CMASK[7] = 11; CMASK[0] = 7;
  const CASTLE_ROOK = { 62: [63, 61], 58: [56, 59], 6: [7, 5], 2: [0, 3] };

  const alg = sq => 'abcdefgh'[sq & 7] + (8 - (sq >> 3));
  const sqFromAlg = s => (8 - +s[1]) * 8 + (s.charCodeAt(0) - 97);

  class Chess {
    constructor(fen) { this.load(fen || START_FEN); }

    load(fen) {
      let [pos, turn, cast, ep, hm, fm] = fen.trim().split(/\s+/);
      this.board = new Int8Array(64);
      let sq = 0;
      for (const ch of pos) {
        if (ch === '/') continue;
        if (/\d/.test(ch)) { sq += +ch; continue; }
        const t = 'pnbrqk'.indexOf(ch.toLowerCase()) + 1;
        this.board[sq++] = ch === ch.toUpperCase() ? t : -t;
      }
      this.turn = turn === 'b' ? -1 : 1;
      cast = cast || '-';
      this.castling = (cast.includes('K') ? 1 : 0) | (cast.includes('Q') ? 2 : 0) | (cast.includes('k') ? 4 : 0) | (cast.includes('q') ? 8 : 0);
      this.ep = ep && ep !== '-' ? sqFromAlg(ep) : -1;
      this.halfmove = +hm || 0;
      this.fullmove = +fm || 1;
      this.kings = [this.board.indexOf(K), this.board.indexOf(-K)];
      this.history = [];
      this.hash = this.computeHash();
    }

    clone() {
      const c = Object.create(Chess.prototype);
      c.board = this.board.slice(); c.turn = this.turn; c.castling = this.castling; c.ep = this.ep;
      c.halfmove = this.halfmove; c.fullmove = this.fullmove; c.kings = this.kings.slice();
      c.hash = this.hash; c.history = this.history.slice();
      return c;
    }

    computeHash() {
      let h = 0;
      for (let sq = 0; sq < 64; sq++) if (this.board[sq]) h ^= Z_P[pi(this.board[sq])][sq];
      h ^= Z_C[this.castling];
      if (this.ep >= 0) h ^= Z_EP[this.ep & 7];
      if (this.turn === -1) h ^= Z_SIDE;
      return h;
    }

    fen() {
      let s = '';
      for (let r = 0; r < 8; r++) {
        let empty = 0;
        for (let c = 0; c < 8; c++) {
          const p = this.board[r * 8 + c];
          if (!p) { empty++; continue; }
          if (empty) { s += empty; empty = 0; }
          const ch = ' pnbrqk'[Math.abs(p)];
          s += p > 0 ? ch.toUpperCase() : ch;
        }
        if (empty) s += empty;
        if (r < 7) s += '/';
      }
      const cr = (this.castling & 1 ? 'K' : '') + (this.castling & 2 ? 'Q' : '') + (this.castling & 4 ? 'k' : '') + (this.castling & 8 ? 'q' : '');
      return `${s} ${this.turn === 1 ? 'w' : 'b'} ${cr || '-'} ${this.ep >= 0 ? alg(this.ep) : '-'} ${this.halfmove} ${this.fullmove}`;
    }

    isAttacked(sq, by) {
      const b = this.board, r = sq >> 3, c = sq & 7;
      if (by === 1) {
        if (r < 7) { if (c > 0 && b[sq + 7] === 1) return true; if (c < 7 && b[sq + 9] === 1) return true; }
      } else if (r > 0) {
        if (c > 0 && b[sq - 9] === -1) return true; if (c < 7 && b[sq - 7] === -1) return true;
      }
      const kn = by * N, kg = by * K, bq = by * Q, br = by * R, bb = by * B;
      const nt = KNIGHT_T[sq];
      for (let i = 0; i < nt.length; i++) if (b[nt[i]] === kn) return true;
      const kt = KING_T[sq];
      for (let i = 0; i < kt.length; i++) if (b[kt[i]] === kg) return true;
      const rays = RAYS[sq];
      for (let d = 0; d < 8; d++) {
        const ray = rays[d], slider = d < 4 ? br : bb;
        for (let i = 0; i < ray.length; i++) {
          const p = b[ray[i]];
          if (p) { if (p === slider || p === bq) return true; break; }
        }
      }
      return false;
    }

    inCheck() { return this.isAttacked(this.kings[this.turn === 1 ? 0 : 1], -this.turn); }
    // After make(): is the side that just moved left in check?
    leftInCheck() { const mover = -this.turn; return this.isAttacked(this.kings[mover === 1 ? 0 : 1], this.turn); }

    genMoves(capsOnly = false) {
      const mv = [], b = this.board, us = this.turn;
      const add = (from, to, piece, captured, flags) => mv.push({ from, to, piece, captured, promo: 0, flags });
      const promos = (from, to, piece, captured) => {
        for (const t of [Q, R, B, N]) mv.push({ from, to, piece, captured, promo: us * t, flags: 0 });
      };
      for (let sq = 0; sq < 64; sq++) {
        const p = b[sq];
        if (p === 0 || (p > 0) !== (us > 0)) continue;
        const t = p > 0 ? p : -p;
        if (t === P) {
          const dir = us === 1 ? -8 : 8, r = sq >> 3, c = sq & 7;
          const isPromo = r === (us === 1 ? 1 : 6), startRow = us === 1 ? 6 : 1, one = sq + dir;
          if (b[one] === 0) {
            if (isPromo) promos(sq, one, p, 0);
            else if (!capsOnly) {
              add(sq, one, p, 0, 0);
              if (r === startRow && b[one + dir] === 0) add(sq, one + dir, p, 0, FLAG_DOUBLE);
            }
          }
          for (let dc = -1; dc <= 1; dc += 2) {
            const cc = c + dc;
            if (cc < 0 || cc > 7) continue;
            const to = one + dc, tg = b[to];
            if (tg !== 0 && (tg > 0) !== (us > 0)) { if (isPromo) promos(sq, to, p, tg); else add(sq, to, p, tg, 0); }
            else if (to === this.ep && tg === 0) add(sq, to, p, -us, FLAG_EP);
          }
        } else if (t === N || t === K) {
          const tbl = t === N ? KNIGHT_T[sq] : KING_T[sq];
          for (let i = 0; i < tbl.length; i++) {
            const to = tbl[i], tg = b[to];
            if (tg === 0) { if (!capsOnly) add(sq, to, p, 0, 0); }
            else if ((tg > 0) !== (us > 0)) add(sq, to, p, tg, 0);
          }
          if (t === K && !capsOnly) this._castles(mv, sq, p);
        } else {
          const d0 = t === B ? 4 : 0, d1 = t === R ? 4 : 8, rays = RAYS[sq];
          for (let d = d0; d < d1; d++) {
            const ray = rays[d];
            for (let i = 0; i < ray.length; i++) {
              const to = ray[i], tg = b[to];
              if (tg === 0) { if (!capsOnly) add(sq, to, p, 0, 0); }
              else { if ((tg > 0) !== (us > 0)) add(sq, to, p, tg, 0); break; }
            }
          }
        }
      }
      return mv;
    }

    _castles(mv, sq, p) {
      const b = this.board, cr = this.castling;
      const push = to => mv.push({ from: sq, to, piece: p, captured: 0, promo: 0, flags: FLAG_CASTLE });
      if (p === K && sq === 60) {
        if ((cr & 1) && !b[61] && !b[62] && b[63] === R && !this.isAttacked(60, -1) && !this.isAttacked(61, -1) && !this.isAttacked(62, -1)) push(62);
        if ((cr & 2) && !b[59] && !b[58] && !b[57] && b[56] === R && !this.isAttacked(60, -1) && !this.isAttacked(59, -1) && !this.isAttacked(58, -1)) push(58);
      } else if (p === -K && sq === 4) {
        if ((cr & 4) && !b[5] && !b[6] && b[7] === -R && !this.isAttacked(4, 1) && !this.isAttacked(5, 1) && !this.isAttacked(6, 1)) push(6);
        if ((cr & 8) && !b[3] && !b[2] && !b[1] && b[0] === -R && !this.isAttacked(4, 1) && !this.isAttacked(3, 1) && !this.isAttacked(2, 1)) push(2);
      }
    }

    make(m) {
      const b = this.board, us = this.turn;
      this.history.push({ m, castling: this.castling, ep: this.ep, halfmove: this.halfmove, hash: this.hash });
      let h = this.hash;
      h ^= Z_P[pi(m.piece)][m.from];
      if (m.flags & FLAG_EP) {
        const capSq = m.to + (us === 1 ? 8 : -8);
        h ^= Z_P[pi(m.captured)][capSq];
        b[capSq] = 0;
      } else if (m.captured) {
        h ^= Z_P[pi(m.captured)][m.to];
      }
      b[m.from] = 0;
      const placed = m.promo || m.piece;
      b[m.to] = placed;
      h ^= Z_P[pi(placed)][m.to];
      if (m.flags & FLAG_CASTLE) {
        const [rf, rt] = CASTLE_ROOK[m.to], rook = b[rf];
        b[rf] = 0; b[rt] = rook;
        h ^= Z_P[pi(rook)][rf] ^ Z_P[pi(rook)][rt];
      }
      if (m.piece === K || m.piece === -K) this.kings[us === 1 ? 0 : 1] = m.to;
      h ^= Z_C[this.castling];
      this.castling &= CMASK[m.from] & CMASK[m.to];
      h ^= Z_C[this.castling];
      if (this.ep >= 0) h ^= Z_EP[this.ep & 7];
      this.ep = (m.flags & FLAG_DOUBLE) ? (m.from + m.to) >> 1 : -1;
      if (this.ep >= 0) h ^= Z_EP[this.ep & 7];
      this.halfmove = (m.piece === P || m.piece === -P || m.captured) ? 0 : this.halfmove + 1;
      if (us === -1) this.fullmove++;
      this.turn = -us;
      h ^= Z_SIDE;
      this.hash = h;
    }

    unmake() {
      const u = this.history.pop();
      if (!u) return null;
      const m = u.m, b = this.board;
      this.turn = -this.turn;
      const us = this.turn;
      b[m.from] = m.piece;
      if (m.flags & FLAG_EP) { b[m.to] = 0; b[m.to + (us === 1 ? 8 : -8)] = m.captured; }
      else b[m.to] = m.captured;
      if (m.flags & FLAG_CASTLE) {
        const [rf, rt] = CASTLE_ROOK[m.to];
        b[rf] = b[rt]; b[rt] = 0;
      }
      if (m.piece === K || m.piece === -K) this.kings[us === 1 ? 0 : 1] = m.from;
      this.castling = u.castling; this.ep = u.ep; this.halfmove = u.halfmove; this.hash = u.hash;
      if (us === -1) this.fullmove--;
      return m;
    }

    legalMoves() {
      const us = this.turn, out = [];
      for (const m of this.genMoves()) {
        this.make(m);
        if (!this.isAttacked(this.kings[us === 1 ? 0 : 1], -us)) out.push(m);
        this.unmake();
      }
      return out;
    }

    // Standard Algebraic Notation for a legal move in the current position.
    san(m, legal = this.legalMoves()) {
      let s;
      if (m.flags & FLAG_CASTLE) s = (m.to & 7) === 6 ? 'O-O' : 'O-O-O';
      else {
        const t = Math.abs(m.piece);
        if (t === P) {
          s = m.captured ? 'abcdefgh'[m.from & 7] + 'x' : '';
          s += alg(m.to);
          if (m.promo) s += '=' + ' PNBRQK'[Math.abs(m.promo)];
        } else {
          s = ' PNBRQK'[t];
          const amb = legal.filter(o => o.piece === m.piece && o.to === m.to && o.from !== m.from);
          if (amb.length) {
            const sameFile = amb.some(o => (o.from & 7) === (m.from & 7));
            const sameRank = amb.some(o => (o.from >> 3) === (m.from >> 3));
            if (!sameFile) s += 'abcdefgh'[m.from & 7];
            else if (!sameRank) s += 8 - (m.from >> 3);
            else s += alg(m.from);
          }
          if (m.captured) s += 'x';
          s += alg(m.to);
        }
      }
      this.make(m);
      if (this.inCheck()) s += this.legalMoves().length ? '+' : '#';
      this.unmake();
      return s;
    }

    repetitionCount() {
      let n = 1;
      for (const h of this.history) if (h.hash === this.hash) n++;
      return n;
    }

    isInsufficientMaterial() {
      const minors = [];
      for (let sq = 0; sq < 64; sq++) {
        const p = this.board[sq], t = Math.abs(p);
        if (!p || t === K) continue;
        if (t === P || t === R || t === Q) return false;
        minors.push({ t, color: Math.sign(p), sqColor: ((sq >> 3) + (sq & 7)) & 1 });
      }
      if (minors.length <= 1) return true;
      // Only bishops, all on the same square color
      return minors.every(m => m.t === B) && minors.every(m => m.sqColor === minors[0].sqColor);
    }
  }

  const api = { Chess, START_FEN, P, N, B, R, Q, K, FLAG_EP, FLAG_CASTLE, FLAG_DOUBLE, alg, sqFromAlg };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ChessLib = api;
})(typeof window !== 'undefined' ? window : globalThis);
