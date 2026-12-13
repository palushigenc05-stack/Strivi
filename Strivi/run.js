/* Guidage pendant la course : position, flèches, temps, sauvegarde */
(function () {
  'use strict';
  const C = window.Core;
  const { map, fr, profileSvg } = window.Strivi;
  const $ = id => document.getElementById(id);
  const SAVE = 'strivi.run';
  const ANNOUNCE = 50, OFF = 40;

  const PATHS = {
    straight: 'M24 42V8M12 20L24 8l12 12',
    right: 'M14 42V24q0-6 6-6h20M30 8l11 10-11 10',
    left: 'M34 42V24q0-6-6-6H8M18 8L7 18l11 10',
    slightRight: 'M18 42V28L36 10M21 10h15v15',
    slightLeft: 'M30 42V28L12 10M27 10H12v15',
    uturn: 'M32 42V18a9 9 0 00-18 0v16M5 26l9 10 9-10'
  };
  const TURNS = {
    0: ['left', 'Tourne à gauche'], 1: ['right', 'Tourne à droite'],
    2: ['left', 'Virage serré à gauche'], 3: ['right', 'Virage serré à droite'],
    4: ['slightLeft', 'Légèrement à gauche'], 5: ['slightRight', 'Légèrement à droite'],
    7: ['straight', 'Entre dans le rond-point'], 8: ['straight', 'Sors du rond-point'],
    9: ['uturn', 'Fais demi-tour'], 12: ['slightLeft', 'Reste à gauche'], 13: ['slightRight', 'Reste à droite']
  };

  let run = null, watch = null, timer = null, lock = null, audio = null;
  let anchor = null, heading = null, spoken = -1, offCount = 0, fixTime = 0;

  const save = () => { try { if (run) localStorage.setItem(SAVE, JSON.stringify(run)); } catch {} };
  const forget = () => { try { localStorage.removeItem(SAVE); } catch {} };
  const elapsed = () => ((run.pausedAt || Date.now()) - run.startedAt - run.pausedMs) / 1000;
  const clock = s => {
    s = Math.max(0, Math.floor(s));
    const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
  };
  const km = m => fr(Math.max(0, m) / 1000);

  function sheet(title, text, main, onMain, other, onOther) {
    $('sheetTitle').textContent = title;
    $('sheetText').textContent = text;
    $('sheetMain').textContent = main;
    $('sheetOther').textContent = other || '';
    $('sheetOther').hidden = !other;
    $('sheetMain').onclick = () => { $('sheet').hidden = true; onMain && onMain(); };
    $('sheetOther').onclick = () => { $('sheet').hidden = true; onOther && onOther(); };
    $('sheet').hidden = false;
  }

  function sound(times) {
    if (!run.beep || !audio) return;
    audio.resume();
    for (let i = 0; i < times; i++) {
      const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + i * 0.28;
      o.frequency.value = 1100;
      g.gain.value = 0.5;
      o.connect(g).connect(audio.destination);
      o.start(t);
      o.stop(t + 0.18);
    }
  }
  function armSound() {
    try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch {}
  }
  async function keepAwake() {
    try { if (run && 'wakeLock' in navigator && document.visibilityState === 'visible') lock = await navigator.wakeLock.request('screen'); } catch {}
  }

  function cue(path, big, text, rotate = 0, alert = false) {
    $('arrow').setAttribute('d', PATHS[path]);
    $('arrow').parentNode.style.transform = `rotate(${rotate}deg)`;
    $('cueDist').textContent = big;
    $('cueText').textContent = text;
    $('cue').className = alert ? 'alert' : '';
  }

  function sizeMap() {
    const side = Math.ceil(Math.hypot(innerWidth, innerHeight));
    Object.assign($('map').style, { width: side + 'px', height: side + 'px', left: (innerWidth - side) / 2 + 'px', top: (innerHeight - side) / 2 + 'px', right: 'auto', bottom: 'auto' });
    map.invalidateSize({ animate: false });
  }
  function follow(p) {
    map.setView([p[1], p[0]], 17, { animate: false });
    $('map').style.transform = `rotate(${-(heading || 0)}deg)`;
  }

  function stats() {
    $('done').textContent = km(run.at);
    $('left').textContent = km(run.total - run.at);
    $('time').textContent = clock(elapsed());
    $('blackInfo').textContent = `${km(run.at)} km\n${clock(elapsed())}`;
    $('blackInfo').style.whiteSpace = 'pre-line';
    const line = $('runProfile').querySelector('.here');
    if (line) line.setAttribute('transform', `translate(${run.at / run.total * 300} 0)`);
  }

  function onFix(pos) {
    if (!run) return;
    const p = [pos.coords.longitude, pos.coords.latitude];
    const gap = fixTime ? (pos.timestamp - fixTime) / 1000 : (Date.now() - run.seen) / 1000;
    if (pos.coords.accuracy > 60) { if (!anchor) cue('straight', '…', 'Signal GPS faible'); return; }
    fixTime = pos.timestamp;
    if (!anchor) anchor = p;
    else if (C.meters(anchor, p) > 8) { heading = C.bearing(anchor, p); anchor = p; }
    follow(p);
    if (run.pausedAt) return;

    /* Après une longue interruption, on estime où chercher à partir d'une allure de course */
    const expected = run.at + (gap > 20 ? Math.min(gap, 7200) * 2.5 : 0);
    const hit = C.locate(run.route.coords, run.cum, p, { last: run.at, expected, heading });
    run.seen = Date.now();

    if (hit.off > OFF) {
      offCount++;
      if (offCount >= 3) {
        const dir = C.bearing(p, hit.point) - (heading || 0);
        cue('straight', Math.round(hit.off) + ' m', heading === null ? 'Hors parcours' : 'Hors parcours, reviens par là', dir, true);
        if (offCount === 3) sound(3);
      }
      save();
      return;
    }
    offCount = 0;
    run.at = hit.at;
    stats();
    save();

    if (run.total - run.at < 30) return finish(true);
    const turns = run.route.turns || [];
    const i = turns.findIndex(t => t.at > run.at + 5);
    const next = turns[i];
    const dist = (next ? next.at : run.total) - run.at;
    const label = d => d >= 1000 ? fr(d / 1000) + ' km' : (d > 100 ? Math.round(d / 50) * 50 : Math.max(10, Math.round(d / 10) * 10)) + ' m';
    if (!next) cue('straight', label(dist), 'Jusqu’à l’arrivée');
    else if (dist <= ANNOUNCE) {
      const [path, text] = TURNS[next.type] || TURNS[1];
      cue(path, label(dist), text);
      if (spoken !== i) { spoken = i; sound(2); }
    } else cue('straight', label(dist), 'Continue tout droit');
  }

  function onError(e) {
    if (e.code === 1) cue('straight', '!', 'Autorise la localisation dans Réglages', 0, true);
    else cue('straight', '…', 'Recherche du signal GPS');
  }

  function open() {
    document.body.classList.add('running');
    $('run').hidden = false;
    $('black').hidden = true;
    sizeMap();
    ['dragging', 'touchZoom', 'doubleClickZoom', 'scrollWheelZoom', 'boxZoom', 'keyboard'].forEach(k => map[k] && map[k].disable());
    run.layer = L.polyline(run.route.coords.map(c => [c[1], c[0]]), { color: '#d8001f', weight: 7, opacity: 0.85, interactive: false }).addTo(map);
    Object.defineProperty(run, 'layer', { enumerable: false });
    const alts = run.route.alts || [];
    $('runProfile').innerHTML = profileSvg(alts);
    $('runProfile').querySelector('svg')?.insertAdjacentHTML('beforeend', '<line class="here" x1="0" x2="0" y1="0" y2="42" stroke="#d8001f" stroke-width="3" vector-effect="non-scaling-stroke"/>');
    anchor = null; heading = null; spoken = -1; offCount = 0; fixTime = 0;
    buttons();
    cue('straight', '…', 'Recherche du signal GPS');
    follow(run.route.coords[0]);
    stats();
    watch = navigator.geolocation.watchPosition(onFix, onError, { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });
    timer = setInterval(() => run && stats(), 1000);
    keepAwake();
  }

  function close() {
    navigator.geolocation.clearWatch(watch);
    clearInterval(timer);
    lock?.release().catch(() => {});
    run.layer.remove();
    run = null;
    $('run').hidden = true;
    document.body.classList.remove('running');
    $('map').removeAttribute('style');
    $('map').style.position = 'fixed';
    ['dragging', 'touchZoom', 'doubleClickZoom', 'scrollWheelZoom', 'boxZoom', 'keyboard'].forEach(k => map[k] && map[k].enable());
    map.invalidateSize({ animate: false });
  }

  function finish(arrived) {
    const text = `${km(run.at)} km\n${clock(elapsed())}`;
    sound(3);
    forget();
    close();
    sheet(arrived ? 'Arrivé, bravo' : 'Course terminée', text, 'Fermer');
  }

  function buttons() {
    $('pause').textContent = run.pausedAt ? 'Reprendre' : 'Pause';
    $('pause').classList.toggle('hot', !!run.pausedAt);
    $('beep').textContent = run.beep ? 'Bip activé' : 'Bip coupé';
    $('beep').setAttribute('aria-pressed', run.beep);
  }
  $('pause').onclick = () => {
    if (run.pausedAt) { run.pausedMs += Date.now() - run.pausedAt; run.pausedAt = 0; fixTime = 0; run.seen = Date.now(); }
    else { run.pausedAt = Date.now(); cue('straight', 'Pause', 'Le temps est arrêté'); }
    buttons(); stats(); save();
  };
  $('beep').onclick = () => { run.beep = !run.beep; armSound(); buttons(); sound(1); save(); };
  $('stop').onclick = () => sheet('Arrêter la course ?', '', 'Arrêter', () => finish(false), 'Continuer');
  $('pocket').onclick = () => { $('black').hidden = false; };
  let hold = null;
  const release = () => clearTimeout(hold);
  $('unlock').onpointerdown = () => { hold = setTimeout(() => { $('black').hidden = true; }, 1000); };
  $('unlock').onpointerup = $('unlock').onpointerleave = $('unlock').onpointercancel = release;
  $('unlock').oncontextmenu = e => e.preventDefault();

  document.addEventListener('visibilitychange', () => {
    if (!run) return;
    if (document.visibilityState === 'visible') { keepAwake(); audio?.resume(); stats(); }
    else save();
  });
  window.addEventListener('pagehide', save);
  window.addEventListener('resize', () => { if (run) sizeMap(); });

  function begin(route) {
    if (!navigator.geolocation) return sheet('Pas de localisation', 'Cet appareil ne donne pas ta position.', 'Fermer');
    const go = r => {
      const cum = C.cumulative(r.coords);
      run = { route: r, cum, total: cum[cum.length - 1], at: 0, startedAt: Date.now(), pausedMs: 0, pausedAt: 0, seen: Date.now(), beep: false };
      open();
      save();
    };
    if (!C.isLoop(route.coords)) return go(route);
    navigator.geolocation.getCurrentPosition(
      p => go(C.rotateLoop(route, [p.coords.longitude, p.coords.latitude])),
      () => go(route), { enableHighAccuracy: true, timeout: 8000, maximumAge: 10000 });
  }

  window.Run = { start: route => { if (!run) begin(route); }, active: () => !!run };

  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(SAVE)); } catch {}
  if (saved && Date.now() - saved.startedAt < 12 * 3600e3) {
    const since = (saved.pausedAt || Date.now()) - saved.startedAt - saved.pausedMs;
    sheet('Reprendre ta course ?', `${km(saved.at)} km sur ${km(saved.total)}\n${clock(since / 1000)}`,
      'Reprendre', () => { run = saved; if (run.beep) armSound(); open(); }, 'Abandonner', forget);
  }
})();
