(function () {
  'use strict';
  const C = window.Core;
  const $ = id => document.getElementById(id);
  const ORS = 'https://api.heigit.org/openrouteservice/v2/directions/foot-hiking/geojson';
  const PROFILE = 'https://api3.geo.admin.ch/rest/services/profile.json';

  const store = {
    get(k) { try { return localStorage.getItem('strivi.' + k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem('strivi.' + k, v); } catch {} }
  };
  const wide = () => window.matchMedia('(min-width:800px)').matches;

  let view = [46.37, 6.23, 13];
  try { view = JSON.parse(store.get('view')) || view; } catch {}
  const map = L.map('map', { zoomControl: false }).setView([view[0], view[1]], view[2]);
  L.control.zoom({ position: 'topright' }).addTo(map);
  map.attributionControl.setPosition('topright').setPrefix(false);
  L.tileLayer('https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-farbe/default/current/3857/{z}/{x}/{y}.jpeg', {
    maxZoom: 18,
    attribution: '© swisstopo, openrouteservice, OpenStreetMap'
  }).addTo(map);
  map.on('moveend', () => { const c = map.getCenter(); store.set('view', JSON.stringify([c.lat, c.lng, map.getZoom()])); });

  let type = 'loop', wanted = 'any', km = +store.get('km') || 10, start = null, end = null;
  let markers = [], lines = [], routes = [], selected = 0, key = store.get('key') || '', busy = false;

  const fr = x => x.toFixed(1).replace('.', ',');
  function status(text, error) {
    $('status').textContent = text;
    $('status').className = error ? 'error' : '';
  }
  function welcome(error) {
    $('keyError').textContent = error || '';
    $('welcome').hidden = false;
  }
  $('keyForm').onsubmit = e => {
    e.preventDefault();
    const v = $('key').value.trim();
    if (!v) { $('keyError').textContent = 'Colle d’abord ta clé.'; return; }
    key = v;
    store.set('key', key);
    $('welcome').hidden = true;
    status('');
  };

  function pin(p, letter) {
    return L.marker([p[1], p[0]], { icon: L.divIcon({ className: '', html: `<div class="pin">${letter}</div>`, iconSize: [32, 32] }) }).addTo(map);
  }
  function drawPins() {
    markers.forEach(m => m.remove());
    markers = [];
    if (start) markers.push(pin(start, 'D'));
    if (end) markers.push(pin(end, type === 'outback' ? 'R' : 'A'));
    $('btnReset').hidden = !start;
    $('help').textContent = !start ? 'Touche la carte pour placer le départ'
      : type === 'oneway' && !end ? 'Touche la carte pour placer l’arrivée'
      : type === 'outback' && !end ? 'Départ placé. Demi-tour au choix (facultatif)'
      : '';
    $('help').hidden = !$('help').textContent;
  }
  function showForm() {
    lines.forEach(l => l.remove());
    lines = []; routes = [];
    $('results').textContent = '';
    $('found').hidden = true;
    $('form').hidden = false;
    status('');
    drawPins();
  }

  map.on('click', e => {
    if (busy || window.Run.active()) return;
    const p = [e.latlng.lng, e.latlng.lat];
    if (!start || type === 'loop') start = p; else end = p;
    showForm();
  });
  $('btnReset').onclick = () => { start = end = null; showForm(); };
  $('back').onclick = showForm;

  function setKm(v) {
    km = Math.min(30, Math.max(3, v));
    store.set('km', km);
    $('distOut').textContent = km;
    [...$('quick').children].forEach(b => b.classList.toggle('on', +b.dataset.v === km));
  }
  $('less').onclick = () => setKm(km - 1);
  $('more').onclick = () => setKm(km + 1);
  $('quick').onclick = e => { const b = e.target.closest('button'); if (b) setKm(+b.dataset.v); };

  function segment(id, apply) {
    $(id).onclick = e => {
      const b = e.target.closest('button');
      if (!b) return;
      [...$(id).children].forEach(x => x.setAttribute('aria-pressed', x === b));
      apply(b.dataset.v);
    };
  }
  segment('type', v => { type = v; if (v === 'loop') end = null; showForm(); });
  segment('relief', v => { wanted = v; });

  async function request(coordinates, roundTrip) {
    const body = { coordinates, elevation: true, instructions: true, extra_info: ['waytype'], options: { avoid_features: ['ferries', 'steps'] } };
    if (roundTrip) body.options.round_trip = roundTrip;
    const res = await fetch(ORS, { method: 'POST', headers: { Authorization: key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      const badKey = res.status === 401 || (res.status === 403 && !/quota|limit/i.test(detail));
      const err = new Error(
        badKey ? 'Cette clé a été refusée. Vérifie que tu l’as copiée en entier.'
        : res.status === 403 ? 'Quota du jour atteint. Réessaie demain.'
        : res.status === 429 ? 'Trop de recherches d’affilée. Attends une minute.'
        : res.status === 404 || res.status === 400 ? 'Aucun chemin trouvé ici. Déplace un point sur un chemin ou une route.'
        : 'Le service d’itinéraires ne répond pas (erreur ' + res.status + ').');
      err.fatal = [401, 403, 429].includes(res.status);
      err.badKey = badKey;
      throw err;
    }
    const f = (await res.json()).features[0];
    const coords = f.geometry.coordinates, cum = C.cumulative(coords);
    const turns = (f.properties.segments || []).flatMap(s => s.steps || [])
      .filter(s => ![6, 10, 11].includes(s.type)).map(s => ({ at: cum[s.way_points[0]], type: s.type }));
    return { coords, turns, main: C.mainRoadShare(f.properties.extras) };
  }

  /* Renvoie des parcours à la distance demandée, ou un parcours imposé avec son explication */
  async function candidates(target, want) {
    const seed = () => Math.floor(Math.random() * 100000);
    if (type === 'loop') {
      const jobs = Array.from({ length: 10 }, (_, i) => {
        const options = { points: 3 + i % 3, seed: seed() };
        return f => request([start], { ...options, length: Math.round(target * f) });
      });
      return { list: await C.calibrate(jobs, target, { want }) };
    }
    if (type === 'oneway') {
      const direct = await request([start, end]);
      const d = C.length(direct.coords);
      if (d > target * 1.05) return { list: [direct], fixed: `L’arrivée est à ${fr(d / 1000)} km au plus court : impossible de faire ${km} km.` };
      const jobs = [90, -90, 55, -55, 125, -125].map(angle => f => request([start, C.viaPoint(start, end, target * f, angle), end]));
      if (d >= target * 0.95) jobs.unshift(() => Promise.resolve(direct));
      return { list: await C.calibrate(jobs, target, { want }) };
    }
    if (end) {
      const r = await request([start, end]);
      const route = C.outAndBack(r);
      return { list: [route], fixed: 'Demi-tour imposé au point R : la distance dépend de ce point.' };
    }
    const offset = Math.random() * 45;
    const jobs = [0, 45, 90, 135, 180, 225, 270, 315].map(a => async f => {
      const r = await request([start, C.destination(start, a + offset, target / 2 * f)]);
      const full = C.length(r.coords) >= target / 2;
      return C.outAndBack(r, target / 2);
    });
    return { list: await C.calibrate(jobs, target, { want }) };
  }

  async function elevation(route) {
    try {
      const pts = C.sample(route.coords, 600);
      if (pts.some(c => c[0] < 5.9 || c[0] > 10.6 || c[1] < 45.8 || c[1] > 47.9)) throw new Error('hors Suisse');
      const geom = JSON.stringify({ type: 'LineString', coordinates: pts.map(C.toLV95) });
      const res = await fetch(PROFILE, { method: 'POST', body: new URLSearchParams({ geom, sr: '2056', nb_points: '300', distinct_points: 'true' }) });
      if (!res.ok) throw new Error('profil');
      const alts = (await res.json()).map(p => p.alts.COMB ?? p.alts.DTM2 ?? p.alts.DTM25);
      if (alts.length < 2 || !alts.every(Number.isFinite)) throw new Error('profil');
      return { alts, up: C.ascent(alts), estimated: false };
    } catch {
      const alts = route.coords.map(c => c[2]).filter(Number.isFinite);
      return { alts, up: alts.length ? C.ascent(alts, 5) : 0, estimated: true };
    }
  }

  $('btnGo').onclick = async () => {
    if (!key) return welcome();
    if (!start) return status('Place d’abord le départ sur la carte.', true);
    if (type === 'oneway' && !end) return status('Place l’arrivée sur la carte.', true);
    busy = true;
    $('btnGo').disabled = true;
    $('btnGo').textContent = 'Recherche des parcours…';
    status('');
    try {
      const target = km * 1000;
      const { list, fixed } = await candidates(target, wanted === 'any' ? 5 : 8);
      if (!list.length) {
        return status(`Aucun parcours proche de ${km} km ici. Réessaie, ou déplace le départ.`, true);
      }
      for (const r of list) Object.assign(r, { km: C.length(r.coords) / 1000 }, await elevation(r));
      const goal = fixed ? null : km;
      list.sort((a, b) => C.score(a, goal, wanted) - C.score(b, goal, wanted));
      routes = list.slice(0, 5);
      selected = 0;
      render();
      const notes = [];
      if (fixed) notes.push(fixed);
      else if (routes.length < 4) notes.push(`Seulement ${routes.length} parcours à la bonne distance ici. Relance la recherche pour en trouver d’autres.`);
      if (wanted !== 'any' && C.relief(routes[0].up / routes[0].km) !== wanted) notes.push('Pas de parcours avec ce relief ici : voici les plus proches.');
      status(notes.join(' '));
    } catch (e) {
      if (e.badKey) welcome(e.message);
      else status(e instanceof TypeError ? 'Pas de connexion. Vérifie internet et réessaie.' : e.message, true);
    } finally {
      busy = false;
      $('btnGo').disabled = false;
      $('btnGo').textContent = 'Trouver des parcours';
    }
  };

  function profileSvg(alts) {
    if (alts.length < 2) return '';
    const min = Math.min(...alts), span = Math.max(Math.max(...alts) - min, 50);
    const pts = alts.map((z, i) => `${(i / (alts.length - 1) * 300).toFixed(1)},${(40 - (z - min) / span * 36).toFixed(1)}`).join(' ');
    return `<svg viewBox="0 0 300 42" preserveAspectRatio="none" role="img" aria-label="Profil d'altitude"><polygon points="0,42 ${pts} 300,42" fill="rgba(22,22,15,.14)"/><polyline points="${pts}" fill="none" stroke="#16160f" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
  }

  async function exportGpx(r) {
    const name = `strivi-${r.km.toFixed(1).replace('.', '-')}km.gpx`;
    const file = new File([C.gpx('Strivi ' + fr(r.km) + ' km', r.coords)], name, { type: 'application/gpx+xml' });
    if (/iPhone|iPad/.test(navigator.userAgent) && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function select(i) {
    selected = i;
    lines.forEach((l, k) => l.setStyle({ color: k === i ? '#d8001f' : '#55554d', weight: k === i ? 6 : 3, opacity: k === i ? 0.95 : 0.4 }));
    lines[i].bringToFront();
    [...$('results').children].forEach((c, k) => c.classList.toggle('on', k === i));
    const pad = wide() ? { paddingTopLeft: [420, 40], paddingBottomRight: [40, 40] }
      : { paddingTopLeft: [24, 50], paddingBottomRight: [24, $('panel').offsetHeight + 16] };
    map.fitBounds(lines[i].getBounds(), pad);
  }

  function render() {
    lines = routes.map((r, i) => L.polyline(r.coords.map(c => [c[1], c[0]])).on('click', e => { L.DomEvent.stop(e); select(i); }).addTo(map));
    $('results').textContent = '';
    routes.forEach((r, i) => {
      const item = document.createElement('li');
      item.tabIndex = 0;
      item.innerHTML = `<div class="line"><strong>${fr(r.km)} km</strong><span>↗ ${Math.round(r.up)} m</span></div>
        <p class="sub">${C.difficulty(r.km, r.up)}${r.main >= 0.1 ? `, ${Math.round(r.main * 100)} % de grande route` : ''}${r.estimated ? ', dénivelé estimé' : ''}</p>
        ${profileSvg(r.alts)}<div class="actions"><button type="button" class="start">Démarrer</button>
        ${C.isLoop(r.coords) ? '<button type="button" class="turn">Inverser le sens</button>' : ''}
        <button type="button" class="gpx">GPX</button></div><p class="way"></p>`;
      item.onclick = () => select(i);
      item.onkeydown = e => { if (e.key === 'Enter' && e.target === item) select(i); };
      item.querySelector('.gpx').onclick = e => { e.stopPropagation(); exportGpx(routes[i]); };
      item.querySelector('.start').onclick = e => { e.stopPropagation(); window.Run.start(routes[i]); };
      const turn = item.querySelector('.turn');
      if (turn) turn.onclick = e => {
        e.stopPropagation();
        routes[i] = C.reverseRoute(routes[i]);
        item.querySelector('svg')?.remove();
        item.querySelector('.actions').insertAdjacentHTML('beforebegin', profileSvg(routes[i].alts));
        const flipped = item.dataset.flipped !== '1';
        item.dataset.flipped = flipped ? '1' : '';
        item.querySelector('.way').textContent = flipped ? 'Sens inversé' : '';
        select(i);
      };
      $('results').appendChild(item);
    });
    $('title').textContent = routes.length > 1 ? routes.length + ' parcours' : '1 parcours';
    $('form').hidden = true;
    $('found').hidden = false;
    $('help').hidden = true;
    select(selected);
  }

  window.Strivi = { map, fr, profileSvg };
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  setKm(km);
  drawPins();
  if (!key) welcome();
})();
