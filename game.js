(function () {
  'use strict';

  /* ============================================================
     1. 基础常量与 DOM
     ============================================================ */
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const W = 480, H = 720;
  const HEAD_SCREEN_Y = Math.round(H * 0.5);  // 蛇头置于屏幕中部，蛇身主体便于观看
  const SPACING = 13;
  const RADIUS = 9;
  const MAX_SPEED = 560;          // 无限模式速度上限（渐进逼近，高分持续变快）
  const TARGET_HINT = 90;         // 目标分按约1.5分钟可达标定（仅提示用，非硬性限时）
  const TOTAL_LEVELS = 10;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const $ = id => document.getElementById(id);
  const scoreEl = $('score'), bestEl = $('best'), lenEl = $('len'), comboEl = $('combo');
  const startScreen = $('startScreen'), selectScreen = $('selectScreen');
  const overScreen = $('overScreen'), clearScreen = $('clearScreen'), pauseScreen = $('pauseScreen');

  const FOOD_TYPES = [
    { color: '#8dff5a', glow: 'rgba(141,255,90,.55)', base: 10 },
    { color: '#48e5ff', glow: 'rgba(72,229,255,.55)', base: 20 },
    { color: '#ffd166', glow: 'rgba(255,209,102,.55)', base: 30 }
  ];
  const POWERUPS = [
    { key: 'shield', name: '护盾', color: '#48e5ff', symbol: '盾', dur: 0, desc: '抵挡一次碰撞·最多叠3层' },
    { key: 'magnet', name: '磁铁', color: '#ff5b8a', symbol: '磁', dur: 4, desc: '4秒强力吸附食物' },
    { key: 'slow',   name: '缓速', color: '#a78bfa', symbol: '慢', dur: 5, desc: '5秒减速' },
    { key: 'surge',  name: '狂暴', color: '#ff4d4d', symbol: '暴', dur: 5, desc: '5秒无敌冲刺+吸附分点' }
  ];

  /* ============================================================
     2. 游戏状态
     ============================================================ */
  let state = 'start';            // start | select | playing | paused | over | clear
  let mode = 'endless';           // endless | level
  let gameTime = 0, levelScore = 0;
  let headWorldY = 0, headX = W / 2, targetX = W / 2;
  let speed = 185, score = 0, combo = 0, comboTimer = 0;
  let segments = [], foods = [], walls = [], particles = [], powerups = [];
  let nextSpawnY = -280, eatCount = 0, elapsed = 0, shake = 0;
  let level = 1, lastSafeX = W / 2;
  let effects = { shield: 0, magnet: 0, slow: 0, surge: 0 };
  let invuln = 0, toast = { text: '', time: 0, color: '#fff' };
  let keys = { left: false, right: false };
  let lastTime = 0, audioCtx = null;
  // 节奏背景音乐状态
  let bgmOn = true, bgmStepTime = 0, bgmStep = 0, noiseBuf = null;

  /* ============================================================
     3. 通用工具
     ============================================================ */
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const screenY = worldY => worldY - headWorldY + HEAD_SCREEN_Y;
  const fmtTime = sec => {
    const s = Math.max(0, Math.floor(sec || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };
  const hexToRgba = (hex, a) => {
    const n = parseInt(hex.slice(1), 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  };
  function roundRect(x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }
  function beep(freq, dur, type, vol) {
    if (!audioCtx) return;
    try {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = type || 'sine'; o.frequency.value = freq;
      g.gain.setValueAtTime(vol || 0.08, audioCtx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + dur);
      o.connect(g); g.connect(audioCtx.destination);
      o.start(); o.stop(audioCtx.currentTime + dur);
    } catch (e) {}
  }
  function initAudio() {
    if (audioCtx) return;
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {}
  }

  /* ---- 节奏背景音乐：随速度加快的鼓点 + 贝斯循环 ---- */
  function tone(freq, dur, type, vol, slideTo) {
    if (!audioCtx) return;
    try {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, audioCtx.currentTime);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, audioCtx.currentTime + dur);
      g.gain.setValueAtTime(Math.max(0.0001, vol), audioCtx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + dur);
      o.connect(g); g.connect(audioCtx.destination);
      o.start(); o.stop(audioCtx.currentTime + dur + 0.01);
    } catch (e) {}
  }
  function noiseHit(dur, vol, hpf) {
    if (!audioCtx) return;
    try {
      if (!noiseBuf) {
        const len = Math.floor(audioCtx.sampleRate * 0.4);
        noiseBuf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
        const data = noiseBuf.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      }
      const src = audioCtx.createBufferSource(); src.buffer = noiseBuf;
      const g = audioCtx.createGain();
      g.gain.setValueAtTime(vol, audioCtx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + dur);
      let node = src;
      if (hpf) {
        const f = audioCtx.createBiquadFilter();
        f.type = 'highpass'; f.frequency.value = hpf;
        src.connect(f); node = f;
      }
      node.connect(g); g.connect(audioCtx.destination);
      src.start(); src.stop(audioCtx.currentTime + dur + 0.01);
    } catch (e) {}
  }
  function playStep(s) {
    // 底鼓：正拍 + 切分
    if (s === 0 || s === 4 || s === 7) tone(150, 0.17, 'sine', 0.14, 45);
    // 军鼓：2、6 拍
    if (s === 2 || s === 6) {
      noiseHit(0.11, 0.055, 1400);
      tone(190, 0.08, 'triangle', 0.04, 120);
    }
    // 踩镲：每个八分音符，正拍稍响
    noiseHit(s % 2 === 0 ? 0.03 : 0.02, s === 4 ? 0.022 : 0.013, 7200);
    // 贝斯：A 小调五声音阶循环
    const bassSeq = [110, 0, 110, 0, 130.81, 0, 164.81, 0];
    if (bassSeq[s]) tone(bassSeq[s], 0.2, 'sawtooth', 0.045);
  }
  function bpmForSpeed(spd) {
    // 速度 185→100 BPM，达到关卡上限 520→210 BPM，线性平滑递进
    return clamp(100 + (spd - 185) / 335 * 110, 100, 210);
  }
  function updateBGM(dt, spd) {
    if (!bgmOn || !audioCtx) return;
    const stepDur = 60 / bpmForSpeed(spd) / 2; // 八分音符时长
    bgmStepTime += dt;
    let guard = 0;
    while (bgmStepTime >= stepDur && guard++ < 4) {
      bgmStepTime -= stepDur;
      playStep(bgmStep);
      bgmStep = (bgmStep + 1) % 8;
    }
  }
  function toggleMusic() {
    bgmOn = !bgmOn;
    const b = $('musicBtn');
    b.classList.toggle('off', !bgmOn);
    b.textContent = bgmOn ? '♫' : '♪';
    if (bgmOn) initAudio();
  }
  /* ============================================================
     4. 本地存档：排行榜 / 关卡解锁 / 每关最佳
     ============================================================ */
  const LB_KEY = 'snakeRunnerLeaderboard';
  const UNLOCK_KEY = 'snakeRunnerUnlocked';
  const LVBEST_KEY = 'snakeRunnerLevelBest';
  function loadBoard() {
    try {
      const arr = JSON.parse(localStorage.getItem(LB_KEY) || '[]');
      return Array.isArray(arr) ? arr.filter(e => e && Number.isFinite(e.score)).slice(0, 8) : [];
    } catch (e) { return []; }
  }
  function saveBoard(arr) {
    try { localStorage.setItem(LB_KEY, JSON.stringify(arr.slice(0, 8))); } catch (e) {}
  }
  function loadUnlocked() {
    const n = Number(localStorage.getItem(UNLOCK_KEY) || 1);
    return clamp(Math.floor(n) || 1, 1, TOTAL_LEVELS);
  }
  function saveUnlocked(n) {
    try { localStorage.setItem(UNLOCK_KEY, String(clamp(n, 1, TOTAL_LEVELS))); } catch (e) {}
  }
  function loadLvBest() {
    try {
      const o = JSON.parse(localStorage.getItem(LVBEST_KEY) || '{}');
      return o && typeof o === 'object' ? o : {};
    } catch (e) { return {}; }
  }
  function saveLvBest(o) {
    try { localStorage.setItem(LVBEST_KEY, JSON.stringify(o)); } catch (e) {}
  }
  function renderBoard(highlightTs) {
    const list = loadBoard().slice(0, 5);
    const fill = (el, rows) => {
      el.innerHTML = '';
      if (!rows.length) {
        const d = document.createElement('div');
        d.className = 'lb-empty'; d.textContent = '还没有记录，去跑一局吧';
        el.appendChild(d);
        return;
      }
      rows.forEach((e, i) => {
        const row = document.createElement('div');
        row.className = 'lb-row' + (e.ts === highlightTs ? ' me' : '');
        const rank = document.createElement('span');
        rank.className = 'rank' + (i === 0 ? ' top' : '');
        rank.textContent = '#' + (i + 1);
        const sc = document.createElement('span');
        sc.className = 'sc'; sc.textContent = e.score + ' 分';
        const meta = document.createElement('span');
        meta.className = 'meta';
        const tag = e.mode === 'level' ? 'Lv' + (e.lv || 1) : '∞';
        meta.textContent = tag + ' · ' + fmtTime(e.time) + ' · ' + (e.date || '');
        row.appendChild(rank); row.appendChild(sc); row.appendChild(meta);
        el.appendChild(row);
      });
    };
    fill($('lbStart'), list);
    fill($('lbOver'), list);
  }
  // 兼容旧版单一最高分
  const oldBoard = loadBoard();
  const oldBest = Number(localStorage.getItem('snakeRunnerBest') || 0);
  if (!oldBoard.length && oldBest > 0) {
    saveBoard([{ score: oldBest, len: 0, date: '旧纪录', ts: 1 }]);
  }
  let best = Math.max(oldBest, loadBoard().length ? loadBoard()[0].score : 0);
  bestEl.textContent = best;
  renderBoard();

  function renderLevelSelect() {
    const unlocked = loadUnlocked();
    const lvBest = loadLvBest();
    const grid = $('levelGrid');
    grid.innerHTML = '';
    for (let n = 1; n <= TOTAL_LEVELS; n++) {
      const c = levelConfig(n);
      const locked = n > unlocked;
      const cleared = !!lvBest[n] && lvBest[n].pass;
      const btn = document.createElement('button');
      btn.className = 'lv' + (locked ? ' locked' : '') + (cleared ? ' cleared' : '') + (n === level && mode === 'level' ? ' current' : '');
      const num = document.createElement('div');
      num.className = 'n'; num.textContent = locked ? '🔒' : n;
      const goal = document.createElement('div');
      goal.className = 'g'; goal.textContent = locked ? '未解锁' : c.target + '分';
      const star = document.createElement('div');
      star.className = 'star'; star.textContent = cleared ? '★ ' + (lvBest[n].score || 0) : '';
      btn.appendChild(num); btn.appendChild(goal); btn.appendChild(star);
      if (!locked) btn.addEventListener('click', () => start('level', n));
      grid.appendChild(btn);
    }
    $('selectNote').textContent = '已解锁 ' + unlocked + '/' + TOTAL_LEVELS + ' 关 · 通关当前关卡解锁下一关';
  }

  /* ============================================================
     5. 模式规则（两种模式的差异全部集中在这里）
        - speed()      本模式当前速度
        - difficulty() 障碍难度档位 1~10
     ============================================================ */
  // 每关目标分数：越往后越高；速度随分数增长的斜率也逐关增大
  function levelConfig(lv) {
    const k = clamp(lv, 1, TOTAL_LEVELS);
    const i = k - 1;
    return {
      baseSpeed: 185 + i * 12,
      slope: +(0.05 + i * 0.012).toFixed(3),   // 0.050 → 0.158，逐关增大
      cap: 430 + i * 18,                        // 430 → 592
      target: [1800, 2800, 4900, 7000, 9100, 11200, 13400, 15800, 18500, 21600][i], // 约1.5分钟可达
      gap: Math.max(300 - i * 13, 175),
      gapW: Math.max(195 - i * 7, 132),
      wallH: Math.min(44 + i * 3, 72),
      propChance: Math.min(0.04 + k * 0.006, 0.10),  // 道具出现频率降低（约4.6%~10%）
      foodCount: 2
    };
  }
  const MODE_RULES = {
    // 无限模式：速度随分数持续递增（渐进逼近上限，分数越高越快，不会封顶停住）
    endless: {
      showLevelBar: false,
      speed: () => 185 + (MAX_SPEED - 185) * (1 - Math.exp(-score / 1200)),
      difficulty: () => Math.min(10, 1 + score / 300)
    },
    // 关卡模式：速度按本关斜率递增，越后关越快；达到目标分数即通关
    level: {
      showLevelBar: true,
      speed: () => {
        const c = levelConfig(level);
        return Math.min(c.baseSpeed + levelScore * c.slope, c.cap);
      },
      difficulty: () => level
    }
  };
  const rules = () => MODE_RULES[mode];

  function updateLevelHUD() {
    $('level').textContent = level;
    if (mode === 'level') {
      const c = levelConfig(level);
      $('levelGoal').textContent = Math.floor(levelScore) + '/' + c.target;
      $('levelFill').style.width = Math.min(100, levelScore / c.target * 100).toFixed(1) + '%';
    } else {
      $('levelGoal').textContent = '';
      $('levelFill').style.width = '0%';
    }
  }
  function updateTimeHUD() {
    $('timeLabel').textContent = 'TIME';
    $('hudTime').textContent = fmtTime(gameTime);
  }
  /* ============================================================
     6. 游戏流程
     ============================================================ */
  function reset() {
    headWorldY = 0;
    headX = W / 2; targetX = W / 2;
    speed = 185; score = 0; combo = 0; comboTimer = 0;
    eatCount = 0; elapsed = 0; shake = 0;
    gameTime = 0; levelScore = 0; lastSafeX = W / 2;
    nextSpawnY = -280;
    segments = [];
    for (let i = 0; i < 8; i++) segments.push({ x: W / 2, y: i * SPACING });
    foods = []; walls = []; particles = []; powerups = [];
    effects = { shield: 0, magnet: 0, slow: 0, surge: 0 };
    invuln = 0; toast = { text: '', time: 0, color: '#fff' };
    keys.left = keys.right = false;
    bgmStepTime = 0; bgmStep = 0;
    scoreEl.textContent = '0'; lenEl.textContent = '8'; comboEl.textContent = '';
    updateLevelHUD(); updateTimeHUD();
    renderEffects();
  }
  function start(selectedMode, selectedLevel) {
    initAudio();
    mode = selectedMode || 'endless';
    if (mode === 'level' && selectedLevel) level = clamp(Math.floor(selectedLevel), 1, TOTAL_LEVELS);
    else if (mode === 'level') level = clamp(level, 1, TOTAL_LEVELS);
    reset();
    state = 'playing';
    startScreen.classList.add('hidden');
    selectScreen.classList.add('hidden');
    overScreen.classList.add('hidden');
    clearScreen.classList.add('hidden');
    pauseScreen.classList.add('hidden');
    $('levelBar').style.display = rules().showLevelBar ? '' : 'none';
    updateLevelHUD();
    beep(520, 0.12, 'triangle', 0.06);
  }
  function showMenu(which) {
    state = which || 'start';
    overScreen.classList.add('hidden');
    clearScreen.classList.add('hidden');
    pauseScreen.classList.add('hidden');
    selectScreen.classList.add('hidden');
    startScreen.classList.add('hidden');
    if (state === 'select') {
      renderLevelSelect();
      selectScreen.classList.remove('hidden');
    } else {
      renderBoard();
      startScreen.classList.remove('hidden');
    }
  }
  function recordBoard() {
    if (score <= 0) return { rank: 0, ts: 0 };
    const b = loadBoard();
    const entry = {
      score: score, len: segments.length,
      lv: mode === 'level' ? level : 0,
      time: Math.floor(gameTime), mode: mode,
      date: new Date().toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }),
      ts: Date.now()
    };
    b.push(entry);
    b.sort((a, c) => c.score - a.score);
    const rank = b.indexOf(entry) + 1;
    saveBoard(b);
    return { rank: rank, ts: entry.ts };
  }
  function endGame() {
    state = 'over';
    shake = 14;
    beep(180, 0.5, 'sawtooth', 0.1);
    setTimeout(() => beep(110, 0.6, 'sawtooth', 0.08), 120);
    const isBest = score > best;
    const rec = recordBoard();
    if (isBest) best = score;
    bestEl.textContent = best;
    $('overTag').textContent = 'GAME OVER';
    $('finalScore').textContent = score;
    $('finalBest').textContent = best;
    $('finalLevel').textContent = mode === 'level' ? level : '∞';
    $('finalTime').textContent = fmtTime(gameTime);
    $('newBest').textContent = rec.rank && rec.rank <= 8
      ? (isBest ? '★ 新纪录 · 排名第 ' + rec.rank + ' ★' : '本次排名 #' + rec.rank) : '';
    $('againBtn').textContent = mode === 'level' ? '重试本关' : '再来一局';
    $('menuBtn').textContent = mode === 'level' ? '选择关卡' : '选择模式';
    renderBoard(rec.ts);
    overScreen.classList.remove('hidden');
  }
  function gameOver() { endGame(); }
  function passLevel() {
    state = 'clear';
    beep(660, 0.16, 'triangle', 0.08);
    setTimeout(() => beep(880, 0.16, 'triangle', 0.08), 140);
    setTimeout(() => beep(1100, 0.3, 'triangle', 0.08), 280);

    const lvBest = loadLvBest();
    const prev = lvBest[level];
    const isLvBest = !prev || score > (prev.score || 0);
    lvBest[level] = { score: Math.max(score, prev ? prev.score || 0 : 0), pass: true };
    saveLvBest(lvBest);
    const unlocked = loadUnlocked();
    if (level + 1 > unlocked) saveUnlocked(Math.min(level + 1, TOTAL_LEVELS));

    const isLast = level >= TOTAL_LEVELS;
    $('clearTitle').textContent = isLast ? '全部通关！' : '第 ' + level + ' 关通过';
    $('clearScore').textContent = score;
    $('clearTime').textContent = fmtTime(gameTime);
    $('clearTarget').textContent = levelConfig(level).target;
    $('clearBest').textContent = isLvBest ? '★ 本关新纪录 ★' : '';
    $('nextBtn').textContent = isLast ? '再来一轮' : '下一关';
    clearScreen.classList.remove('hidden');
  }
  function togglePause() {
    if (state === 'playing') { state = 'paused'; pauseScreen.classList.remove('hidden'); }
    else if (state === 'paused') { state = 'playing'; pauseScreen.classList.add('hidden'); }
  }
  /* ============================================================
     7. 生成与拾取
     ============================================================ */
  function pickFoodType() {
    const t = clamp((speed - 185) / 225, 0, 1);
    const r = Math.random();
    if (r < 0.06 + t * 0.16) return 2;
    if (r < 0.28 + t * 0.30) return 1;
    return 0;
  }
  function makeFood(x, y) {
    return { x: x, y: y, r: 9, t: Math.random() * 6, type: pickFoodType() };
  }
  function spawnAhead() {
    while (nextSpawnY > headWorldY - H - 240) {
      const y = nextSpawnY;
      const cfg = levelConfig(rules().difficulty());
      const gap = cfg.gap, wallH = cfg.wallH;
      let safeX, safeW;

      if (Math.random() < 0.78) {
        safeW = cfg.gapW;
        const want = 40 + safeW / 2 + Math.random() * (W - 80 - safeW);
        safeX = clamp(want, lastSafeX - 130, lastSafeX + 130);
        safeX = clamp(safeX, 40 + safeW / 2, W - 40 - safeW / 2);
        walls.push({ x: -20, y: y, w: safeX - safeW / 2 + 20, h: wallH, kind: Math.random() < 0.5 ? 0 : 1 });
        walls.push({ x: safeX + safeW / 2, y: y, w: W - safeX - safeW / 2 + 20, h: wallH, kind: Math.random() < 0.5 ? 0 : 1 });
      } else {
        const bw = 70 + Math.random() * 90;
        const onLeft = lastSafeX > W / 2;
        const bx = onLeft ? 12 + Math.random() * 36 : W - bw - 12 - Math.random() * 36;
        walls.push({ x: bx, y: y, w: bw, h: wallH, kind: 0 });
        const freeStart = onLeft ? bx + bw + 16 : 16;
        const freeEnd = onLeft ? W - 16 : bx - 16;
        safeW = freeEnd - freeStart;
        safeX = (freeStart + freeEnd) / 2;
      }

      for (let i = 0; i < cfg.foodCount; i++) {
        const fx = clamp(safeX + (Math.random() - 0.5) * Math.max(20, safeW - 36), 24, W - 24);
        foods.push(makeFood(fx, y + wallH / 2 - i * 46));
      }
      if (Math.random() < cfg.propChance) {
        const px = clamp(safeX + (Math.random() - 0.5) * Math.max(20, safeW - 32), 26, W - 26);
        powerups.push({
          x: px, y: y + wallH / 2 - 95 - Math.random() * 25,
          r: 13, t: Math.random() * 6,
          type: Math.floor(Math.random() * POWERUPS.length)
        });
      }
      lastSafeX = safeX;
      nextSpawnY -= gap;
    }
  }
  function addParticles(x, y, color, n) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = 40 + Math.random() * 130;
      particles.push({
        x: x, y: y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
        life: 0.5 + Math.random() * 0.35, max: 0.85, color: color,
        r: 2 + Math.random() * 2.5
      });
    }
  }
  function eat(food, idx) {
    foods.splice(idx, 1);
    const def = FOOD_TYPES[food.type];
    const speedMul = 1 + (speed - 185) / 225;
    const surgeMul = effects.surge > 0 ? 2 : 1;
    const gained = Math.round(def.base * speedMul * surgeMul);
    score += gained;
    levelScore += gained;
    eatCount++;
    combo++; comboTimer = 1.6;
    const tail = segments[segments.length - 1];
    segments.push({ x: tail.x, y: tail.y + SPACING });
    addParticles(food.x, food.y, def.color, 10 + food.type * 4);
    beep(560 + food.type * 120 + Math.min(combo, 8) * 40, 0.11, 'sine', 0.07);
    toast = { text: '+' + gained, time: 0.7, color: def.color };
    scoreEl.textContent = score;
    lenEl.textContent = segments.length;
    comboEl.textContent = combo >= 3 ? 'COMBO x' + combo : '';
    if (combo >= 5) shake = Math.max(shake, 4);
    updateLevelHUD();
  }
  function takePower(p, idx) {
    powerups.splice(idx, 1);
    const def = POWERUPS[p.type];
    if (def.key === 'shield') effects.shield = Math.min(3, effects.shield + 1);
    else effects[def.key] = Math.max(effects[def.key], def.dur);
    addParticles(p.x, p.y, def.color, 22);
    beep(760 + p.type * 90, 0.2, 'triangle', 0.09);
    toast = { text: def.name + ' · ' + def.desc, time: 1.5, color: def.color };
    renderEffects();
  }
  function renderEffects() {
    const rows = [
      ['effShield', effects.shield, '护盾'],
      ['effMagnet', effects.magnet, '磁铁'],
      ['effSlow', effects.slow, '缓速'],
      ['effSurge', effects.surge, '狂暴']
    ];
    for (const row of rows) {
      const el = $(row[0]), val = row[1];
      if (val > 0) {
        el.style.display = 'block';
        // 护盾显示拥有层数（最多3），其余显示剩余秒数
        el.textContent = row[2] + (row[0] === 'effShield' ? ' ×' + val + ' / 3' : ' ' + val.toFixed(1) + 's');
      } else {
        el.style.display = 'none';
      }
    }
  }
  /* ============================================================
     8. 每帧更新
     ============================================================ */
  function update(dt) {
    elapsed += dt;
    gameTime += dt;
    updateTimeHUD();

    if (comboTimer > 0) { comboTimer -= dt; if (comboTimer <= 0) { combo = 0; comboEl.textContent = ''; } }
    if (shake > 0) shake = Math.max(0, shake - dt * 40);
    if (invuln > 0) invuln = Math.max(0, invuln - dt);
    if (toast.time > 0) toast.time = Math.max(0, toast.time - dt);
    for (const k of ['magnet', 'slow', 'surge']) {
      if (effects[k] > 0) effects[k] = Math.max(0, effects[k] - dt);
    }
    renderEffects();

    // 左右移动
    const moveSpeed = 290;
    if (keys.left) targetX -= moveSpeed * dt;
    if (keys.right) targetX += moveSpeed * dt;
    targetX = clamp(targetX, 16, W - 16);
    headX += (targetX - headX) * Math.min(1, dt * 14);
    headX = clamp(headX, 16, W - 16);

    // 速度由当前模式规则决定，道具再做临时修正
    speed = rules().speed();
    let curSpeed = speed;
    if (effects.slow > 0) curSpeed *= 0.62;
    if (effects.surge > 0) curSpeed *= 1.5;   // 狂暴冲刺更快
    headWorldY -= curSpeed * dt;
    updateBGM(dt, speed);   // 节奏背景音乐随基础速度加快

    // 身体跟随
    segments[0].x = headX;
    segments[0].y = headWorldY;
    for (let i = 1; i < segments.length; i++) {
      const a = segments[i - 1], b = segments[i];
      const dx = a.x - b.x, dy = a.y - b.y;
      const d = Math.hypot(dx, dy);
      if (d > SPACING) {
        const k = (d - SPACING) / d;
        b.x += dx * k; b.y += dy * k;
      }
    }

    spawnAhead();

    // 吸附：磁铁与狂暴只吸附食物，不吸附道具
    const magnetOn = effects.magnet > 0, surgeOn = effects.surge > 0;
    const attractR = surgeOn ? 260 : (magnetOn ? 300 : 0);
    const pullK = surgeOn ? 7 : 10;
    if (attractR > 0) {
      for (const f of foods) {
        const dx = headX - f.x, dy = headWorldY - f.y;
        const d = Math.hypot(dx, dy);
        if (d < attractR && d > 1) {
          const pull = Math.min(1, dt * pullK);
          f.x += dx * pull; f.y += dy * pull;
        }
      }
    }
    // 道具拾取
    for (let i = powerups.length - 1; i >= 0; i--) {
      const p = powerups[i];
      p.t += dt * 2;
      if (Math.hypot(headX - p.x, headWorldY - p.y) < RADIUS + p.r + 4) takePower(p, i);
    }
    // 食物碰撞
    for (let i = foods.length - 1; i >= 0; i--) {
      const f = foods[i];
      f.t += dt * 3;
      if (Math.hypot(headX - f.x, headWorldY - f.y) < RADIUS + f.r + 4) eat(f, i);
    }
    // 障碍碰撞
    const hr = RADIUS - 2;
    if (effects.surge > 0) {
      // 狂暴：无视障碍，撞碎墙体
      for (let i = walls.length - 1; i >= 0; i--) {
        const w = walls[i];
        if (headWorldY + hr > w.y && headWorldY - hr < w.y + w.h &&
            headX + hr > w.x && headX - hr < w.x + w.w) {
          walls.splice(i, 1);
          addParticles(headX, headWorldY, '#ff4d4d', 16);
          beep(320, 0.08, 'square', 0.05);
        }
      }
    } else if (invuln <= 0) {
      for (const w of walls) {
        if (headWorldY + hr > w.y && headWorldY - hr < w.y + w.h &&
            headX + hr > w.x && headX - hr < w.x + w.w) {
          if (effects.shield > 0) {
            effects.shield--;   // 每次碰撞只消耗一层护盾
            invuln = 1.2;
            headWorldY += 55;
            addParticles(headX, headWorldY, '#48e5ff', 24);
            beep(280, 0.25, 'square', 0.07);
            toast = { text: '护盾抵消！', time: 1.0, color: '#48e5ff' };
            renderEffects();
          } else {
            gameOver(); return;
          }
          break;
        }
      }
    }
    if (state !== 'playing') return;

    // 关卡结束判定：达到目标分数即通关（无强制限时）
    if (mode === 'level' && levelScore >= levelConfig(level).target) {
      passLevel();
      return;
    }

    // 清理视野外物体
    const cull = headWorldY + 280;
    foods = foods.filter(f => f.y < cull);
    walls = walls.filter(w => w.y + w.h < cull);
    powerups = powerups.filter(p => p.y < cull);
    // 粒子
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.vx *= 0.96; p.vy *= 0.96;
      if (p.life <= 0) particles.splice(i, 1);
    }
  }
  /* ============================================================
     9. 绘制
     ============================================================ */
  function drawBackground() {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#0d1734'); g.addColorStop(0.55, '#0a1024'); g.addColorStop(1, '#070b18');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    const glow = ctx.createRadialGradient(W / 2, HEAD_SCREEN_Y - 120, 10, W / 2, HEAD_SCREEN_Y - 120, 300);
    glow.addColorStop(0, 'rgba(72,229,255,.09)'); glow.addColorStop(1, 'rgba(72,229,255,0)');
    ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H);
    const cell = 60;
    const shift = ((-headWorldY % cell) + cell) % cell;
    ctx.strokeStyle = 'rgba(120,160,255,.10)'; ctx.lineWidth = 1;
    ctx.beginPath();
    for (let y = shift; y < H; y += cell) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
    for (let x = 0; x <= W; x += cell) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(72,229,255,.22)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(5, 0); ctx.lineTo(5, H); ctx.moveTo(W - 5, 0); ctx.lineTo(W - 5, H); ctx.stroke();
  }
  function drawWalls() {
    for (const w of walls) {
      const sy = screenY(w.y);
      if (sy > H + 60 || sy + w.h < -60) continue;
      const grad = ctx.createLinearGradient(0, sy, 0, sy + w.h);
      if (w.kind === 0) { grad.addColorStop(0, '#ff6f9c'); grad.addColorStop(1, '#a8326b'); }
      else { grad.addColorStop(0, '#b784ff'); grad.addColorStop(1, '#6440b8'); }
      ctx.fillStyle = grad;
      roundRect(w.x, sy, w.w, w.h, 9); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 1.5;
      roundRect(w.x + 1, sy + 1, w.w - 2, w.h - 2, 8); ctx.stroke();
      ctx.save();
      roundRect(w.x, sy, w.w, w.h, 9); ctx.clip();
      ctx.strokeStyle = 'rgba(255,255,255,.13)'; ctx.lineWidth = 5;
      ctx.beginPath();
      for (let x = w.x - w.h; x < w.x + w.w + w.h; x += 18) {
        ctx.moveTo(x, sy + w.h); ctx.lineTo(x + w.h, sy);
      }
      ctx.stroke();
      ctx.restore();
    }
  }
  function drawFoods() {
    for (const f of foods) {
      const sy = screenY(f.y);
      if (sy < -40 || sy > H + 40) continue;
      const def = FOOD_TYPES[f.type];
      const r = f.r * (1 + Math.sin(f.t) * 0.12) * (1 + f.type * 0.08);
      const glow = ctx.createRadialGradient(f.x, sy, 2, f.x, sy, r * 3);
      glow.addColorStop(0, def.glow); glow.addColorStop(1, hexToRgba(def.color, 0));
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(f.x, sy, r * 3, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = def.color;
      ctx.beginPath(); ctx.arc(f.x, sy, r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.85)';
      ctx.beginPath(); ctx.arc(f.x - r * 0.3, sy - r * 0.35, r * 0.28, 0, Math.PI * 2); ctx.fill();
    }
  }
  function drawPowerups() {
    for (const p of powerups) {
      const sy = screenY(p.y);
      if (sy < -40 || sy > H + 40) continue;
      const def = POWERUPS[p.type];
      const r = p.r * (1 + Math.sin(p.t) * 0.08);
      ctx.save();
      ctx.translate(p.x, sy);
      const glow = ctx.createRadialGradient(0, 0, 2, 0, 0, r * 2.5);
      glow.addColorStop(0, hexToRgba(def.color, .5)); glow.addColorStop(1, hexToRgba(def.color, 0));
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(0, 0, r * 2.5, 0, Math.PI * 2); ctx.fill();
      ctx.rotate(p.t * 0.7);
      ctx.fillStyle = def.color;
      ctx.beginPath(); ctx.moveTo(0, -r); ctx.lineTo(r, 0); ctx.lineTo(0, r); ctx.lineTo(-r, 0); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.rotate(-p.t * 0.7);
      ctx.fillStyle = '#0b1220';
      ctx.font = 'bold 12px "PingFang SC", sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(def.symbol, 0, 1);
      ctx.restore();
    }
  }
  // 蛇身上的小护盾标记
  function drawMiniShield(x, y, s) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x, y - s);
    ctx.lineTo(x + s * 0.82, y - s * 0.5);
    ctx.lineTo(x + s * 0.82, y + s * 0.12);
    ctx.quadraticCurveTo(x, y + s * 1.05, x - s * 0.82, y + s * 0.12);
    ctx.lineTo(x - s * 0.82, y - s * 0.5);
    ctx.closePath();
    ctx.fillStyle = 'rgba(72,229,255,.3)';
    ctx.fill();
    ctx.strokeStyle = '#48e5ff';
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.restore();
  }
  function drawSnake() {
    const pts = segments.map(s => ({ x: s.x, y: screenY(s.y) }));
    ctx.save();
    ctx.shadowColor = 'rgba(141,255,90,.75)'; ctx.shadowBlur = 18;
    ctx.strokeStyle = '#8dff5a'; ctx.lineWidth = RADIUS * 2 - 2;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
    ctx.restore();
    const shieldNodes = effects.shield * 3; // 每层护盾覆盖前 3 节蛇身
    for (let i = pts.length - 1; i >= 0; i--) {
      const t = i / Math.max(1, pts.length - 1);
      const r = RADIUS * (1 - t * 0.35);
      ctx.fillStyle = t > 0.55 ? '#8dff5a' : '#48e5ff';
      ctx.beginPath(); ctx.arc(pts[i].x, pts[i].y, r, 0, Math.PI * 2); ctx.fill();
      if (i > 0 && i < shieldNodes) drawMiniShield(pts[i].x, pts[i].y, r * 0.72);
    }
    const h = pts[0], prev = pts[1] || { x: h.x, y: h.y + 10 };
    const dx = h.x - prev.x, dy = h.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = dx / len, ny = dy / len;
    const px = -ny, py = nx;
    ctx.fillStyle = '#b6ff7e';
    ctx.beginPath(); ctx.arc(h.x, h.y, RADIUS + 1.5, 0, Math.PI * 2); ctx.fill();
    for (const side of [-1, 1]) {
      const ex = h.x + nx * 4 + px * 4.2 * side;
      const ey = h.y + ny * 4 + py * 4.2 * side;
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(ex, ey, 3.1, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#0b1a12';
      ctx.beginPath(); ctx.arc(ex + nx * 1.2, ey + ny * 1.2, 1.5, 0, Math.PI * 2); ctx.fill();
    }
  }
  function drawParticles() {
    for (const p of particles) {
      ctx.globalAlpha = Math.max(0, p.life / p.max);
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, screenY(p.y), p.r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  function drawToast() {
    if (toast.time <= 0) return;
    ctx.save();
    ctx.globalAlpha = Math.min(1, toast.time * 2.2);
    ctx.fillStyle = toast.color;
    ctx.font = 'bold 17px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.shadowColor = 'rgba(0,0,0,.85)'; ctx.shadowBlur = 10;
    ctx.fillText(toast.text, W / 2, HEAD_SCREEN_Y - 72);
    ctx.restore();
  }
  function render() {
    ctx.save();
    if (shake > 0) ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
    drawBackground();
    drawWalls();
    drawFoods();
    drawPowerups();
    drawParticles();
    drawSnake();
    if (effects.surge > 0) {
      // 狂暴光环：红色脉动圈 + 吸附范围提示
      const pulse = 1 + Math.sin(elapsed * 16) * 0.12;
      ctx.strokeStyle = 'rgba(255,77,77,' + (0.5 + Math.sin(elapsed * 16) * 0.25) + ')';
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(segments[0].x, HEAD_SCREEN_Y, (RADIUS + 10) * pulse, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,77,77,.14)'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(segments[0].x, HEAD_SCREEN_Y, 90 * pulse, 0, Math.PI * 2); ctx.stroke();
    }
    if (invuln > 0) {
      ctx.strokeStyle = 'rgba(72,229,255,' + (0.35 + Math.sin(elapsed * 20) * 0.2) + ')';
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(segments[0].x, HEAD_SCREEN_Y, RADIUS + 8, 0, Math.PI * 2); ctx.stroke();
    }
    drawToast();
    const fade = ctx.createLinearGradient(0, H - 90, 0, H);
    fade.addColorStop(0, 'rgba(7,11,24,0)'); fade.addColorStop(1, 'rgba(7,11,24,.85)');
    ctx.fillStyle = fade; ctx.fillRect(0, H - 90, W, 90);
    ctx.restore();
  }
  /* ============================================================
     10. 主循环与输入
     ============================================================ */
  function loop(t) {
    requestAnimationFrame(loop);
    if (!lastTime) lastTime = t;
    const dt = Math.min((t - lastTime) / 1000, 0.04);
    lastTime = t;
    if (state === 'playing') update(dt);
    render();
  }
  window.addEventListener('keydown', e => {
    const k = e.key.toLowerCase();
    if (k === 'arrowleft' || k === 'a') { keys.left = true; e.preventDefault(); }
    if (k === 'arrowright' || k === 'd') { keys.right = true; e.preventDefault(); }
    if (k === ' ' || k === 'p') { togglePause(); e.preventDefault(); }
    if (k === 'm') { toggleMusic(); e.preventDefault(); }
    if (k === 'enter') {
      if (state === 'start') start('endless');
      else if (state === 'over') start(mode, level);
      else if (state === 'clear') {
        if (level >= TOTAL_LEVELS) start('level', 1);
        else start('level', level + 1);
      }
    }
  });
  window.addEventListener('keyup', e => {
    const k = e.key.toLowerCase();
    if (k === 'arrowleft' || k === 'a') keys.left = false;
    if (k === 'arrowright' || k === 'd') keys.right = false;
  });
  function touchMove(e) {
    if (state !== 'playing') return;
    const rect = canvas.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    targetX = clamp((clientX - rect.left) / rect.width * W, 16, W - 16);
    e.preventDefault();
  }
  canvas.addEventListener('touchstart', touchMove, { passive: false });
  canvas.addEventListener('touchmove', touchMove, { passive: false });
  canvas.addEventListener('mousemove', e => { if (state === 'playing' && e.buttons) touchMove(e); });

  $('endlessBtn').addEventListener('click', () => start('endless'));
  $('levelBtn').addEventListener('click', () => showMenu('select'));
  $('selectBackBtn').addEventListener('click', () => showMenu('start'));
  $('againBtn').addEventListener('click', () => start(mode, level));
  $('menuBtn').addEventListener('click', () => showMenu(mode === 'level' ? 'select' : 'start'));
  $('nextBtn').addEventListener('click', () => {
    if (level >= TOTAL_LEVELS) start('level', 1);
    else start('level', level + 1);
  });
  $('clearSelectBtn').addEventListener('click', () => showMenu('select'));
  $('pauseSelectBtn').addEventListener('click', () => showMenu(mode === 'level' ? 'select' : 'start'));
  $('resumeBtn').addEventListener('click', togglePause);
  $('pauseBtn').addEventListener('click', togglePause);
  $('musicBtn').addEventListener('click', toggleMusic);

  reset();
  requestAnimationFrame(loop);
})();
