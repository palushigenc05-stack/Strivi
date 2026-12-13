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

  const map = L.map('map', { zoomControl: false }).setView([46.37, 6.23], 13);
  L.control.zoom({ position: 'topright' }).addTo(map);
  L.tileLayer('https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-farbe/default/current/3857/{z}/{x}/{y}.jpeg', {
    maxZoom: 18,
    attribution: '© swisstopo · itinéraires © openrouteservice, contributeurs OpenStreetMap'
  }).addTo(map);
  new ResizeObserver(() => map.invalidateSize()).observe($('map'));

  let type = 'loop', wanted = 'any', start = null, end = null;
  let markers = [], lines = [], routes = [], selected = 0, key = store.get('key') || '', pace = C.parsePace(store.get('pace') || '') || 330;

  function status(text, error) {
    $('status').textContent = text;
    $('status').className = error ? 'error' : '';
  }
  function pin(p, letter) {
    return L.marker([p[1], p[0]], { icon: L.divIcon({ className: '', html: `<div class="pin">${letter}</div>`, iconSize: [30, 30] }) }).addTo(map);
  }
  function drawPins() {
    markers.forEach(m => m.remove());
    markers = [];
    if (start) markers.push(pin(start, 'D'));
    if (end) markers.push(pin(end, type === 'outback' ? 'R' : 'A'));
    $('btnReset').hidden = !start;
    $('help').textContent = !start ? 'Touche la carte pour placer le départ.'
      : type === 'loop' ? 'Départ placé. Touche la carte pour le déplacer.'
      : type === 'oneway' ? (end ? 'Départ et arrivée placés.' : 'Touche la carte pour placer l’arrivée.')
      : (end ? 'Le demi-tour se fera au point R (la distance choisie est ignorée).' : 'Facultatif : touche la carte pour choisir où faire demi-tour.');
  }
  function clearRoutes() {
    lines.forEach(l => l.remove());
    lines = []; routes = [];
    $('results').textContent = '';
    status('');
  }

  map.on('click', e => {
    const p = [e.latlng.lng, e.latlng.lat];
    if (!start || type === 'loop') start = p; else end = p;
    clearRoutes();
    drawPins();
  });
  $('btnReset').onclick = () => { start = end = null; clearRoutes(); drawPins(); };
  $('dist').oninput = () => { $('distOut').textContent = $('dist').value.replace('.', ','); };

  function segment(id, apply) {
    $(id).onclick = e => {
      const b = e.target.closest('button');
      if (!b) return;
      [...$(id).children].forEach(x => x.classList.toggle('on', x === b));
      apply(b.dataset.v);
    };
  }
  segment('type', v => { type = v; if (v === 'loop') end = null; clearRoutes(); drawPins(); });
  segment('relief', v => { wanted = v; });

  $('pace').value = Math.floor(pace / 60) + ':' + String(pace % 60).padStart(2, '0');
  $('key').value = key;
  $('settings').hidden = !!key;
  $('btnSettings').onclick = () => { $('settings').hidden = !$('settings').hidden; };
  $('btnSave').onclick = () => {
    const p = C.parsePace($('pace').value);
    if (!p) return status('Allure non comprise. Écris par exemple 5:30.', true);
    pace = p;
    key = $('key').value.trim();
    store.set('key', key);
    store.set('pace', $('pace').value.trim());
    $('settings').hidden = !!key;
    status(key ? 'Réglages enregistrés.' : 'Il manque la clé.', !key);
    if (routes.length) render();
  };

  async function request(coordinates, roundTrip) {
    const body = { coordinates, elevation: true, instructions: false, extra_info: ['waytype'], options: { avoid_features: ['ferries', 'steps'] } };
    if (roundTrip) body.options.round_trip = roundTrip;
    const res = await fetch(ORS, { method: 'POST', headers: { Authorization: key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) {
      const err = new Error(
        res.status === 401 || res.status === 403 ? 'Clé refusée ou quota du jour atteint. Vérifie les Réglages.'
        : res.status === 429 ? 'Trop de demandes. Attends une minute puis réessaie.'
        : res.status === 404 || res.status === 400 ? 'Aucun chemin trouvé ici. Déplace un point sur un chemin ou une route.'
        : 'Le service d’itinéraires ne répond pas (erreur ' + res.status + ').');
      err.fatal = [401, 403, 429].includes(res.status);
      throw err;
    }
    const f = (await res.json()).features[0];
    return { coords: f.geometry.coordinates, main: C.mainRoadShare(f.properties.extras) };
  }

  async function many(jobs) {
    const done = await Promise.allSettled(jobs);
    const ok = done.filter(d => d.status === 'fulfilled').map(d => d.value);
    if (!ok.length) throw done[0].reason;
    return ok;
  }

  async function candidates(target) {
    const seed = () => Math.floor(Math.random() * 100000);
    if (type === 'loop') {
      const batch = (len, n) => many(Array.from({ length: n }, () => request([start], { length: Math.round(len), points: 4, seed: seed() })));
      const first = await batch(target, 5);
      const ratios = first.map(r => C.length(r.coords) / target).sort((a, b) => a - b);
      const median = ratios[Math.floor(ratios.length / 2)];
      if (Math.abs(median - 1) < 0.05) return first;
      try { return first.concat(await batch(target / median, 5)); } catch { return first; }
    }
    if (type === 'oneway') {
      const direct = await request([start, end]);
      if (C.length(direct.coords) >= target * 0.95) return [direct];
      const detours = factor => {
        const jobs = [];
        for (const share of [0.85, 0.7]) {
          for (const side of [1, -1]) jobs.push(request([start, C.viaPoint(start, end, target * share * factor, side), end]));
        }
        return many(jobs);
      };
      const first = await detours(1);
      const best = first.map(r => C.length(r.coords)).sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0];
      if (Math.abs(best / target - 1) < 0.07) return [direct].concat(first);
      try { return [direct].concat(first, await detours(target / best)); } catch { return [direct].concat(first); }
    }
    if (end) {
      const r = await request([start, end]);
      return [{ coords: C.mirror(r.coords), main: r.main }];
    }
    const offset = Math.random() * 60;
    const reach = async factor => {
      const found = await many([0, 60, 120, 180, 240, 300].map(a => request([start, C.destination(start, a + offset, target / 2 * factor)])));
      return found.map(r => ({ coords: C.mirror(C.cut(r.coords, target / 2)), main: r.main }));
    };
    const enough = list => list.filter(r => C.length(r.coords) >= target * 0.98);
    const first = await reach(0.85);
    if (enough(first).length >= 3) return enough(first);
    const second = await reach(1.2);
    return enough(first.concat(second)).length ? enough(first.concat(second)) : first.concat(second);
  }

  async function elevation(route) {
    const own = route.coords.map(c => c[2]);
    try {
      const pts = C.sample(route.coords, 600);
      if (pts.some(c => c[0] < 5.9 || c[0] > 10.6 || c[1] < 45.8 || c[1] > 47.9)) throw new Error('hors Suisse');
      const geom = JSON.stringify({ type: 'LineString', coordinates: pts.map(C.toLV95) });
      const res = await fetch(PROFILE, { method: 'POST', body: new URLSearchParams({ geom, sr: '2056', nb_points: '300', distinct_points: 'true' }) });
      if (!res.ok) throw new Error('profil');
      const alts = (await res.json()).map(p => p.alts.COMB ?? p.alts.DTM2 ?? p.alts.DTM25);
      if (alts.length < 2 || !alts.every(Number.isFinite)) throw new Error('profil');
      return { alts, up: C.ascent(alts), source: 'swisstopo' };
    } catch {
      const alts = own.filter(Number.isFinite);
      return { alts, up: alts.length ? C.ascent(alts, 5) : 0, source: 'estimation' };
    }
  }

  $('btnGo').onclick = async () => {
    if (!key) { $('settings').hidden = false; return status('Ajoute d’abord ta clé dans les Réglages.', true); }
    if (!start) return status('Place le départ sur la carte.', true);
    if (type === 'oneway' && !end) return status('Place l’arrivée sur la carte.', true);
    clearRoutes();
    $('btnGo').disabled = true;
    status('Recherche en cours…');
    try {
      const target = +$('dist').value * 1000;
      const fixed = type === 'outback' && end;
      const goal = fixed ? null : target / 1000;
      const raw = (await candidates(target)).map(r => Object.assign(r, { km: C.length(r.coords) / 1000, up: 0 }));
      raw.sort((a, b) => C.score(a, goal, 'any') - C.score(b, goal, 'any'));
      const short = C.distinct(raw, 6);
      for (const r of short) Object.assign(r, await elevation(r));
      short.sort((a, b) => C.score(a, goal, wanted) - C.score(b, goal, wanted));
      routes = short.slice(0, 3);
      selected = 0;
      render();
      const notes = [];
      if (goal && Math.abs(routes[0].km - goal) / goal > 0.1) {
        notes.push(type === 'oneway' && routes[0].km > goal ? 'L’arrivée est trop loin pour cette distance.' : 'Impossible de s’approcher davantage de la distance demandée ici.');
      }
      if (wanted !== 'any' && C.relief(routes[0].up / routes[0].km) !== wanted) notes.push('Aucun parcours trouvé avec le relief voulu : voici les plus proches.');
      status(notes.join(' '));
    } catch (e) {
      status(e instanceof TypeError ? 'Pas de connexion au service d’itinéraires.' : e.message, true);
    } finally {
      $('btnGo').disabled = false;
    }
  };

  function profileSvg(alts) {
    if (alts.length < 2) return '';
    const min = Math.min(...alts), span = Math.max(Math.max(...alts) - min, 50);
    const pts = alts.map((z, i) => `${(i / (alts.length - 1) * 300).toFixed(1)},${(46 - (z - min) / span * 44).toFixed(1)}`).join(' ');
    return `<svg viewBox="0 0 300 48" preserveAspectRatio="none" aria-label="Profil d'altitude"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
  }

  async function exportGpx(r) {
    const name = `strivi-${r.km.toFixed(1).replace('.', '-')}km.gpx`;
    const file = new File([C.gpx('Strivi ' + r.km.toFixed(1) + ' km', r.coords)], name, { type: 'application/gpx+xml' });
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
    lines.forEach((l, k) => l.setStyle({ color: k === i ? '#d6336c' : '#6b7280', weight: k === i ? 6 : 3, opacity: k === i ? 0.95 : 0.55 }));
    lines[i].bringToFront();
    [...$('results').children].forEach((c, k) => c.classList.toggle('on', k === i));
    map.fitBounds(lines[i].getBounds(), { padding: [30, 30] });
  }

  function render() {
    lines.forEach(l => l.remove());
    lines = routes.map((r, i) => L.polyline(r.coords.map(c => [c[1], c[0]])).on('click', e => { L.DomEvent.stop(e); select(i); }).addTo(map));
    $('results').textContent = '';
    routes.forEach((r, i) => {
      const card = document.createElement('article');
      card.className = 'card';
      card.tabIndex = 0;
      card.innerHTML = `<h2>${r.km.toFixed(1).replace('.', ',')} km · ${Math.round(r.up)} m de montée</h2>
        <p>Difficulté : ${C.difficulty(r.km, r.up)} · environ ${C.duration(r.km, r.up, pace)}</p>
        <p>Grandes routes : ${Math.round(r.main * 100)} % · dénivelé ${r.source === 'swisstopo' ? 'swisstopo' : 'estimé'}</p>
        ${profileSvg(r.alts)}<button type="button">Exporter en GPX</button>`;
      card.onclick = () => select(i);
      card.onkeydown = e => { if (e.key === 'Enter' && e.target === card) select(i); };
      card.querySelector('button').onclick = e => { e.stopPropagation(); exportGpx(r); };
      $('results').appendChild(card);
    });
    select(selected);
  }

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  drawPins();
})();
