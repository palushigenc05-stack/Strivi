/* Recopier un parcours dans Plans : points numérotés, vue d'ensemble puis point par point */
(function () {
  'use strict';
  const C = window.Core;
  const { map, fr } = window.Strivi;
  const $ = id => document.getElementById(id);
  let state = null;
  const ll = c => [c[1], c[0]];

  function show(step) {
    const { points, markers, path, end } = state;
    const last = points.length;            /* étape supplémentaire : la consigne finale */
    state.step = step = Math.max(-1, Math.min(last, step));
    markers.forEach((m, k) => {
      const dot = m.getElement().firstChild;
      dot.classList.toggle('now', k === step);
      dot.classList.toggle('before', k === step - 1);
      m.setZIndexOffset(k === step ? 1000 : k === step - 1 ? 500 : 0);
    });
    path.setLatLngs([]);
    $('copyPrev').disabled = step < 0;
    $('copyNext').disabled = step >= last;
    $('copyNext').textContent = step < 0 ? 'Commencer' : 'Suivant';

    if (step < 0) {
      $('copyTitle').textContent = `${points.length} points à cliquer`;
      $('copyText').textContent = 'Dans Plans sur ton Mac : Bibliothèque, Itinéraires, puis Créer un itinéraire. Clique les points dans l’ordre.';
    } else if (step >= last) {
      $('copyTitle').textContent = 'Terminé';
      $('copyText').textContent = `${end} Enregistre, puis compare la distance : ${fr(state.km)} km dans Strivi.`;
    } else {
      $('copyTitle').textContent = `Point ${step + 1} sur ${points.length}`;
      $('copyText').textContent = step ? 'Clique dans Plans à l’endroit du point jaune.' : 'Ton départ : clique-le dans Plans.';
    }

    const pad = { paddingTopLeft: [40, 40], paddingBottomRight: [40, $('copy').offsetHeight + 40] };
    if (step < 0 || step >= last) return map.fitBounds(state.bounds, { ...pad, animate: false });
    const piece = state.coords.slice(points[Math.max(0, step - 1)], points[step] + 1).map(ll);
    if (step) path.setLatLngs(piece);
    map.fitBounds(L.latLngBounds(piece.length > 1 ? piece : [ll(state.coords[points[step]])]).pad(0.2), { ...pad, maxZoom: 17, animate: false });
  }

  function close() {
    state.layers.forEach(l => l.remove());
    const done = state.done;
    state = null;
    $('copy').hidden = true;
    document.body.classList.remove('copying');
    map.keyboard.enable();
    done();
  }

  function start(route, type, lines, done) {
    let coords = route.coords, end = '';
    const loop = type === 'loop' && C.meters(coords[0], coords[coords.length - 1]) < 60;
    if (type === 'outback') {
      coords = C.cut(coords, C.length(coords) / 2);
      end = 'Clique sur le bouton « Aller-retour ».';
    }
    const points = C.copyPoints(coords);
    if (loop) { points.pop(); end = 'Clique sur le bouton « Fermer la boucle ».'; }

    lines.forEach(l => l.setStyle({ opacity: 0 }));
    const line = L.polyline(coords.map(ll), { color: '#d8001f', weight: 5, opacity: 0.7, interactive: false }).addTo(map);
    const path = L.polyline([], { color: '#16160f', weight: 7, interactive: false }).addTo(map);
    const markers = points.map((i, k) => L.marker(ll(coords[i]), {
      icon: L.divIcon({ className: '', html: `<div class="dot">${k + 1}</div>`, iconSize: [22, 22] })
    }).on('click', () => show(k)).addTo(map));

    state = { coords, points, markers, path, end, km: route.km, bounds: line.getBounds(), layers: [line, path, ...markers], done };
    document.body.classList.add('copying');
    $('copy').hidden = false;
    map.keyboard.disable();
    show(-1);
  }

  $('copyNext').onclick = () => show(state.step + 1);
  $('copyPrev').onclick = () => show(state.step - 1);
  $('copyAll').onclick = () => show(-1);
  $('copyClose').onclick = close;
  document.addEventListener('keydown', e => {
    if (!state) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); show(state.step + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); show(state.step - 1); }
    else if (e.key === 'Escape') close();
  });

  window.Copy = { start, active: () => !!state };
})();
