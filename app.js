/* UI: board rendering, click + drag input, promotion, game flow, bot turns. */
(() => {
  'use strict';
  const { Chess, P, N, B, R, Q, K, FLAG_EP } = window.ChessLib;
  const { Engine, settingsForElo } = window.ChessAI;
  const engine = new Engine();

  const FILL = ['', '♟', '♞', '♝', '♜', '♛', '♚'];
  const OUTLINE = ['', '♙', '♘', '♗', '♖', '♕', '♔'];
  const VS = '︎'; // force text (not emoji) presentation
  const VALUE = [0, 1, 3, 3, 5, 9, 0];
  const START_COUNT = [0, 8, 2, 2, 2, 1, 1];
  const $ = id => document.getElementById(id);
  const boardEl = $('board');

  const store = {
    get(k, d) { try { const v = localStorage.getItem('chess.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('chess.' + k, JSON.stringify(v)); } catch { /* ignore */ } },
  };
  const settings = {
    mode: store.get('mode', 'bot'),
    color: store.get('color', 'w'),
    elo: store.get('elo', 800),
    autoFlip: store.get('autoFlip', false),
    sound: store.get('sound', true),
  };

  // Game state
  let game, legal = [], sans = [], selected = -1, flipped = false, over = null;
  let gameMode = 'bot', playerColor = 1, botThinking = false, botToken = 0;
  let drag = null, promo = null, hoverSq = -1;

  // ---------- Helpers ----------
  function pieceEl(p) {
    const t = Math.abs(p), el = document.createElement('div');
    el.className = 'piece ' + (p > 0 ? 'w' : 'b');
    el.textContent = FILL[t] + VS;
    el.dataset.o = OUTLINE[t] + VS;
    return el;
  }
  const colorName = c => (c === 1 ? 'White' : 'Black');
  const humanCanMove = () => !over && !botThinking && !promo && (gameMode === 'friend' || game.turn === playerColor);

  function sqFromPoint(x, y) {
    const r = boardEl.getBoundingClientRect();
    const col = Math.floor(((x - r.left) / r.width) * 8), row = Math.floor(((y - r.top) / r.height) * 8);
    if (col < 0 || col > 7 || row < 0 || row > 7) return -1;
    const i = row * 8 + col;
    return flipped ? 63 - i : i;
  }

  function eloTier(e) {
    return e < 400 ? 'Beginner' : e < 800 ? 'Novice' : e < 1200 ? 'Casual' : e < 1600 ? 'Intermediate'
      : e < 2000 ? 'Advanced' : e < 2300 ? 'Expert' : 'Master';
  }

  // ---------- Sound ----------
  let actx = null;
  function tone(freq, dur, type = 'sine', vol = 0.12, delay = 0) {
    if (!settings.sound) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const t = actx.currentTime + delay, o = actx.createOscillator(), g = actx.createGain();
      o.type = type; o.frequency.value = freq;
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(actx.destination);
      o.start(t); o.stop(t + dur);
    } catch { /* audio unavailable */ }
  }
  function moveSound(m, san) {
    if (san.endsWith('#')) return;
    if (san.endsWith('+')) { tone(660, 0.09, 'triangle', 0.14); tone(880, 0.12, 'triangle', 0.12, 0.07); }
    else if (m.captured) tone(220, 0.09, 'square', 0.06);
    else tone(440, 0.06, 'triangle', 0.15);
  }
  function endSound(good) {
    const notes = good ? [523, 659, 784] : [392, 330, 262];
    notes.forEach((f, i) => tone(f, 0.22, 'triangle', 0.13, i * 0.13));
  }

  // ---------- Rendering ----------
  function render() {
    boardEl.textContent = '';
    const hist = game.history, last = hist.length ? hist[hist.length - 1].m : null;
    const checkSq = game.inCheck() ? game.kings[game.turn === 1 ? 0 : 1] : -1;
    const targets = selected >= 0 ? legal.filter(m => m.from === selected) : [];
    const frag = document.createDocumentFragment();
    for (let i = 0; i < 64; i++) {
      const sq = flipped ? 63 - i : i, r = sq >> 3, c = sq & 7;
      const d = document.createElement('div');
      d.className = 'sq ' + ((r + c) % 2 === 0 ? 'light' : 'dark');
      if (last && (sq === last.from || sq === last.to)) d.classList.add('last');
      if (sq === selected) d.classList.add('sel');
      if (sq === checkSq) d.classList.add('check');
      if (drag && drag.moved && sq === hoverSq) d.classList.add('hover');
      const tm = targets.find(m => m.to === sq);
      if (tm) d.classList.add('hint', game.board[sq] || (tm.flags & FLAG_EP) ? 'cap' : 'move');
      if ((i & 7) === 0) d.appendChild(coord('rank', 8 - r));
      if (i >> 3 === 7) d.appendChild(coord('file', 'abcdefgh'[c]));
      const p = game.board[sq];
      if (p) {
        const el = pieceEl(p);
        if (drag && drag.moved && drag.from === sq) el.classList.add('faded');
        d.appendChild(el);
      }
      frag.appendChild(d);
    }
    boardEl.appendChild(frag);
    renderBars(); renderStatus(); renderMoves(); renderControls();
  }
  function coord(kind, text) {
    const s = document.createElement('span');
    s.className = 'coord ' + kind; s.textContent = text;
    return s;
  }

  function materialInfo() {
    const cnt = { 1: [0, 0, 0, 0, 0, 0, 0], '-1': [0, 0, 0, 0, 0, 0, 0] };
    let w = 0, b = 0;
    for (const p of game.board) {
      if (!p) continue;
      cnt[Math.sign(p)][Math.abs(p)]++;
      if (p > 0) w += VALUE[p]; else b += VALUE[-p];
    }
    return { cnt, diff: w - b };
  }

  function renderBars() {
    const bottom = flipped ? -1 : 1, info = materialInfo();
    fillBar('bottom', bottom, info);
    fillBar('top', -bottom, info);
  }
  function fillBar(pos, color, info) {
    const nameEl = $(pos + 'Name');
    if (gameMode === 'bot') {
      nameEl.innerHTML = color === playerColor
        ? `You <span class="sub">(${colorName(color)})</span>`
        : `Computer <span class="sub">(${settings.elo} · ${eloTier(settings.elo)})</span>`;
    } else nameEl.textContent = colorName(color);

    const av = $(pos + 'Avatar');
    av.textContent = '';
    av.appendChild(pieceEl(color * (gameMode === 'bot' && color !== playerColor ? N : K)));

    // Pieces this side has captured = opponent pieces missing from the board
    const capEl = $(pos + 'Captured'), opp = info.cnt[-color];
    capEl.textContent = '';
    for (const t of [P, N, B, R, Q]) {
      const missing = Math.max(0, START_COUNT[t] - opp[t]);
      if (!missing) continue;
      for (let i = 0; i < missing; i++) {
        const w = document.createElement('span');
        w.className = 'cp'; w.appendChild(pieceEl(-color * t));
        capEl.appendChild(w);
      }
      const g = document.createElement('span'); g.className = 'gap'; capEl.appendChild(g);
    }
    const adv = info.diff * color;
    if (adv > 0) { const a = document.createElement('span'); a.className = 'adv'; a.textContent = '+' + adv; capEl.appendChild(a); }

    $(pos + 'Bar').classList.toggle('active', !over && game.turn === color);
  }

  function renderStatus() {
    const el = $('status');
    let text, dot = game.turn;
    if (over) { text = over.title + ' — ' + over.reason; dot = 0; }
    else if (botThinking) text = 'Computer is thinking';
    else if (gameMode === 'bot') text = game.turn === playerColor ? 'Your move' : 'Computer to move';
    else text = colorName(game.turn) + ' to move';
    if (!over && game.inCheck()) text += ' — Check!';
    el.innerHTML = '';
    if (dot) {
      const d = document.createElement('span');
      d.className = 'dot'; d.style.background = dot === 1 ? '#fafafa' : '#222';
      el.appendChild(d);
    }
    el.appendChild(document.createTextNode(text));
    if (botThinking) { const t = document.createElement('span'); t.className = 'thinking'; t.innerHTML = '<i></i><i></i><i></i>'; el.appendChild(t); }
  }

  function renderMoves() {
    const el = $('moves');
    if (!sans.length) { el.innerHTML = '<div class="empty">No moves yet</div>'; return; }
    let html = '';
    const lastIdx = sans.length - 1;
    for (let i = 0; i < sans.length; i += 2) {
      html += `<div class="mrow"><span class="mnum">${i / 2 + 1}.</span>`
        + `<span class="mv${i === lastIdx ? ' cur' : ''}">${sans[i]}</span>`
        + `<span class="mv${i + 1 === lastIdx ? ' cur' : ''}">${sans[i + 1] || ''}</span></div>`;
    }
    el.innerHTML = html;
    el.scrollTop = el.scrollHeight;
  }

  function renderControls() {
    const n = game.history.length;
    const canUndo = gameMode === 'bot' ? n >= (playerColor === 1 ? 1 : 2) : n > 0;
    $('undoBtn').disabled = !canUndo;
    $('resignBtn').disabled = !!over || n === 0;
  }

  function renderSettings() {
    document.querySelectorAll('#modeTabs button').forEach(b => b.classList.toggle('active', b.dataset.mode === settings.mode));
    document.querySelectorAll('#colorSeg button').forEach(b => b.classList.toggle('active', b.dataset.color === settings.color));
    $('botSettings').classList.toggle('hidden', settings.mode !== 'bot');
    $('friendSettings').classList.toggle('hidden', settings.mode !== 'friend');
    $('elo').value = settings.elo;
    $('eloVal').textContent = settings.elo;
    $('eloTier').textContent = eloTier(settings.elo);
    $('autoFlip').checked = settings.autoFlip;
    $('sound').checked = settings.sound;
    const colorMismatch = settings.color !== 'r' && (settings.color === 'w' ? 1 : -1) !== playerColor;
    const pending = settings.mode !== gameMode || (gameMode === 'bot' && colorMismatch);
    $('applyHint').classList.toggle('hidden', !pending || !!over);
  }

  // ---------- Game flow ----------
  function newGame() {
    botToken++;
    botThinking = false;
    game = new Chess();
    sans = []; selected = -1; over = null;
    hidePromo(); hideOverlay();
    gameMode = settings.mode;
    playerColor = settings.color === 'w' ? 1 : settings.color === 'b' ? -1 : (Math.random() < 0.5 ? 1 : -1);
    flipped = gameMode === 'bot' ? playerColor === -1 : false;
    legal = game.legalMoves();
    renderSettings();
    render();
    if (gameMode === 'bot' && game.turn !== playerColor) scheduleBot();
  }

  function tryMove(from, to) {
    const ms = legal.filter(m => m.from === from && m.to === to);
    if (!ms.length) return false;
    if (ms.length > 1 && ms[0].promo) showPromo(ms);
    else commit(ms[0]);
    return true;
  }

  function commit(m) {
    const san = game.san(m, legal);
    game.make(m);
    sans.push(san);
    selected = -1;
    legal = game.legalMoves();
    checkGameOver();
    moveSound(m, san);
    if (gameMode === 'friend' && settings.autoFlip && !over) flipped = game.turn === -1;
    render();
    if (over) { finishEffects(); return; }
    if (gameMode === 'bot' && game.turn !== playerColor) scheduleBot();
  }

  function checkGameOver() {
    if (!legal.length) {
      if (game.inCheck()) setOver(-game.turn, 'by checkmate');
      else setOver(0, 'by stalemate');
    } else if (game.halfmove >= 100) setOver(0, 'by 50-move rule');
    else if (game.isInsufficientMaterial()) setOver(0, 'by insufficient material');
    else if (game.repetitionCount() >= 3) setOver(0, 'by threefold repetition');
  }

  function setOver(winner, reason) {
    let title;
    if (winner === 0) title = 'Draw';
    else if (gameMode === 'bot') title = winner === playerColor ? 'You won!' : 'Computer won';
    else title = colorName(winner) + ' wins';
    over = { winner, reason, title };
  }

  function finishEffects() {
    const good = over.winner === 0 ? true : gameMode === 'friend' || over.winner === playerColor;
    endSound(good);
    renderSettings();
    setTimeout(() => { if (over) showOverlay(); }, 450);
  }

  function scheduleBot() {
    botThinking = true;
    render();
    const token = ++botToken;
    // Let the "thinking" status paint before the (blocking) search starts.
    setTimeout(() => {
      if (token !== botToken) return;
      const t0 = performance.now();
      const m = engine.bestMove(game, settingsForElo(settings.elo));
      const wait = Math.max(0, 450 - (performance.now() - t0));
      setTimeout(() => {
        if (token !== botToken || !m) return;
        botThinking = false;
        const mm = legal.find(x => x.from === m.from && x.to === m.to && x.promo === m.promo);
        if (mm) commit(mm); else render();
      }, wait);
    }, 60);
  }

  function undo() {
    if (!game.history.length) return;
    botToken++;
    botThinking = false;
    over = null; selected = -1;
    hideOverlay(); hidePromo();
    game.unmake(); sans.pop();
    if (gameMode === 'bot') {
      while (game.history.length && game.turn !== playerColor) { game.unmake(); sans.pop(); }
    } else if (settings.autoFlip) flipped = game.turn === -1;
    legal = game.legalMoves();
    renderSettings();
    render();
    if (gameMode === 'bot' && game.turn !== playerColor) scheduleBot();
  }

  function resign() {
    if (over || !game.history.length) return;
    const loser = gameMode === 'bot' ? playerColor : game.turn;
    if (!confirm(gameMode === 'bot' ? 'Resign this game?' : `${colorName(loser)} resigns?`)) return;
    botToken++;
    botThinking = false;
    hidePromo();
    selected = -1;
    setOver(-loser, 'by resignation');
    render();
    finishEffects();
  }

  // ---------- Promotion & overlay ----------
  function showPromo(moves) {
    promo = { moves };
    const to = moves[0].to, color = Math.sign(moves[0].piece);
    const idx = flipped ? 63 - to : to, col = idx & 7, atTop = (idx >> 3) === 0;
    const el = $('promo');
    el.textContent = '';
    el.style.left = col * 12.5 + '%';
    el.style.top = atTop ? '0' : '';
    el.style.bottom = atTop ? '' : '0';
    el.style.flexDirection = atTop ? 'column' : 'column-reverse';
    for (const t of [Q, N, R, B]) {
      const b = document.createElement('button');
      b.title = ' PNBRQK'[t];
      b.appendChild(pieceEl(color * t));
      b.addEventListener('click', e => {
        e.stopPropagation();
        const m = moves.find(x => Math.abs(x.promo) === t);
        hidePromo();
        commit(m);
      });
      el.appendChild(b);
    }
    const cancel = document.createElement('button');
    cancel.className = 'cancel'; cancel.textContent = '✕'; cancel.title = 'Cancel';
    cancel.addEventListener('click', e => { e.stopPropagation(); hidePromo(); selected = -1; render(); });
    el.appendChild(cancel);
    el.classList.remove('hidden');
  }
  function hidePromo() { promo = null; $('promo').classList.add('hidden'); }

  function showOverlay() {
    $('resultTitle').textContent = over.title;
    $('resultReason').textContent = over.reason;
    $('overlay').classList.remove('hidden');
  }
  function hideOverlay() { $('overlay').classList.add('hidden'); }

  // ---------- Input: click-to-move and drag-and-drop ----------
  boardEl.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    if (promo) { hidePromo(); selected = -1; render(); return; }
    if (!humanCanMove()) return;
    const sq = sqFromPoint(e.clientX, e.clientY);
    if (sq < 0) return;
    const p = game.board[sq];
    const own = p && Math.sign(p) === game.turn;
    if (selected >= 0 && !own) {
      if (!tryMove(selected, sq)) { selected = -1; render(); }
      return;
    }
    if (!own) { if (selected >= 0) { selected = -1; render(); } return; }

    e.preventDefault();
    const wasSelected = selected === sq;
    selected = sq;
    const ghost = pieceEl(p);
    ghost.classList.add('ghost');
    ghost.style.display = 'none';
    document.body.appendChild(ghost);
    drag = { from: sq, wasSelected, ghost, x0: e.clientX, y0: e.clientY, moved: false };
    boardEl.setPointerCapture(e.pointerId);
    render();
  });

  boardEl.addEventListener('pointermove', e => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 4) {
      drag.moved = true;
      drag.ghost.style.display = '';
    }
    if (!drag.moved) return;
    drag.ghost.style.left = e.clientX + 'px';
    drag.ghost.style.top = e.clientY + 'px';
    const sq = sqFromPoint(e.clientX, e.clientY);
    if (sq !== hoverSq) { hoverSq = sq; render(); }
  });

  function endDrag() {
    if (!drag) return null;
    const d = drag;
    drag = null; hoverSq = -1;
    d.ghost.remove();
    return d;
  }
  boardEl.addEventListener('pointerup', e => {
    const d = endDrag();
    if (!d) return;
    const sq = sqFromPoint(e.clientX, e.clientY);
    if (sq === d.from) {
      if (d.wasSelected && !d.moved) selected = -1; // second click on the same piece deselects
      render();
      return;
    }
    if (sq < 0 || !tryMove(d.from, sq)) render();
  });
  boardEl.addEventListener('pointercancel', () => { if (endDrag()) render(); });
  boardEl.addEventListener('contextmenu', e => e.preventDefault());

  // ---------- Controls ----------
  function applyIfFresh() {
    renderSettings();
    if (!game.history.length || over) newGame();
  }
  document.querySelectorAll('#modeTabs button').forEach(b => b.addEventListener('click', () => {
    settings.mode = b.dataset.mode; store.set('mode', settings.mode); applyIfFresh();
  }));
  document.querySelectorAll('#colorSeg button').forEach(b => b.addEventListener('click', () => {
    settings.color = b.dataset.color; store.set('color', settings.color); applyIfFresh();
  }));
  $('elo').addEventListener('input', e => {
    settings.elo = +e.target.value; store.set('elo', settings.elo);
    renderSettings(); renderBars();
  });
  $('autoFlip').addEventListener('change', e => {
    settings.autoFlip = e.target.checked; store.set('autoFlip', settings.autoFlip);
    if (gameMode === 'friend' && settings.autoFlip && !over) { flipped = game.turn === -1; render(); }
  });
  $('sound').addEventListener('change', e => { settings.sound = e.target.checked; store.set('sound', settings.sound); });
  $('newGame').addEventListener('click', newGame);
  $('againBtn').addEventListener('click', newGame);
  $('reviewBtn').addEventListener('click', hideOverlay);
  $('undoBtn').addEventListener('click', undo);
  $('flipBtn').addEventListener('click', () => { flipped = !flipped; hidePromo(); render(); });
  $('resignBtn').addEventListener('click', resign);
  document.addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT') return;
    if (e.key === 'f') $('flipBtn').click();
    else if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); if (!$('undoBtn').disabled) undo(); }
    else if (e.key === 'Escape') { if (promo) { hidePromo(); selected = -1; render(); } else hideOverlay(); }
  });

  newGame();
})();
