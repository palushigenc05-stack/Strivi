(function (root) {
  'use strict';
  const R = 6371000;
  const rad = d => d * Math.PI / 180;

  function meters(a, b) {
    const dLat = rad(b[1] - a[1]), dLon = rad(b[0] - a[0]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function length(coords) {
    let s = 0;
    for (let i = 1; i < coords.length; i++) s += meters(coords[i - 1], coords[i]);
    return s;
  }
  function cut(coords, target) {
    const out = [coords[0]];
    let s = 0;
    for (let i = 1; i < coords.length; i++) {
      const a = coords[i - 1], b = coords[i], d = meters(a, b);
      if (s + d >= target) {
        const t = d ? (target - s) / d : 0;
        out.push(a.map((v, k) => v + (b[k] - v) * t));
        return out;
      }
      s += d;
      out.push(b);
    }
    return out;
  }
  const mirror = coords => coords.concat(coords.slice(0, -1).reverse());

  function ascent(alts, threshold = 3) {
    let up = 0, ref = alts[0];
    for (const z of alts) {
      if (z - ref >= threshold) { up += z - ref; ref = z; }
      else if (ref - z >= threshold) ref = z;
    }
    return up;
  }
  function destination(p, bearing, dist) {
    const d = dist / R, br = rad(bearing), la = rad(p[1]), lo = rad(p[0]);
    const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(br));
    const lo2 = lo + Math.atan2(Math.sin(br) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
    return [lo2 * 180 / Math.PI, la2 * 180 / Math.PI];
  }
  function viaPoint(a, b, total, angle) {
    const c = meters(a, b), major = total / 2;
    const minor = Math.sqrt(Math.max(0, major ** 2 - (c / 2) ** 2));
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const axis = Math.atan2((b[0] - a[0]) * Math.cos(rad(mid[1])), b[1] - a[1]) * 180 / Math.PI;
    const along = major * Math.cos(rad(angle)), across = minor * Math.sin(rad(angle));
    return destination(mid, axis + Math.atan2(across, along) * 180 / Math.PI, Math.hypot(along, across));
  }
  function toLV95(c) {
    const p = (c[1] * 3600 - 169028.66) / 10000, l = (c[0] * 3600 - 26782.5) / 10000;
    const e = 2600072.37 + 211455.93 * l - 10938.51 * l * p - 0.36 * l * p * p - 44.54 * l ** 3;
    const n = 1200147.07 + 308807.95 * p + 3745.25 * l * l + 76.63 * p * p - 194.56 * l * l * p + 119.79 * p ** 3;
    return [Math.round(e * 10) / 10, Math.round(n * 10) / 10];
  }
  function sample(coords, max) {
    if (coords.length <= max) return coords;
    const step = (coords.length - 1) / (max - 1);
    return Array.from({ length: max }, (_, i) => coords[Math.round(i * step)]);
  }
  function mainRoadShare(extras) {
    const s = extras && extras.waytype && extras.waytype.summary;
    return s ? s.filter(x => x.value === 1).reduce((a, x) => a + x.amount, 0) / 100 : 0;
  }
  function relief(upPerKm) { return upPerKm < 10 ? 'flat' : upPerKm <= 25 ? 'rolling' : 'hilly'; }
  function difficulty(km, up) {
    const effort = km + up / 100;
    return effort < 7 ? 'Facile' : effort < 13 ? 'Modérée' : effort < 22 ? 'Difficile' : 'Très difficile';
  }
  function score(r, targetKm, wanted) {
    let s = targetKm ? Math.abs(r.km - targetKm) / targetKm * 10 : 0;
    const u = r.up / r.km;
    if (wanted === 'flat') s += u / 10;
    if (wanted === 'rolling') s += Math.abs(u - 17) / 10;
    if (wanted === 'hilly') s -= u / 20;
    return s + r.main * 6;
  }
  const offBy = (coords, target) => Math.abs(length(coords) / target - 1);
  function overlap(a, b) {
    const pa = sample(a, 40), pb = sample(b, 300);
    return pa.filter(p => pb.some(q => meters(p, q) < 80)).length / pa.length;
  }
  const isNew = (route, list) => list.every(o => overlap(route.coords, o.coords) < 0.8);
  function distinct(list, n) {
    const out = [];
    for (const r of list) {
      if (isNew(r, out)) out.push(r);
      if (out.length === n) break;
    }
    return out;
  }

  /* Chaque « job » demande un parcours de longueur ajustable ; on corrige la demande
     jusqu'à tomber près de la distance voulue, sans dépasser le budget de requêtes. */
  async function calibrate(jobs, target, { want = 5, budget = 24, wave = 4 } = {}) {
    const good = [], near = [], queue = jobs.map(run => ({ run, factor: null, tries: 0 }));
    let used = 0, learned = 0.9, failure = null;
    while (queue.length && used < budget && good.length < want) {
      const batch = queue.splice(0, Math.min(wave, budget - used));
      used += batch.length;
      const done = await Promise.allSettled(batch.map(j => j.run(j.factor ?? (j.factor = learned))));
      const retry = [];
      done.forEach((d, i) => {
        const job = batch[i];
        job.tries++;
        if (d.status === 'rejected') { failure = d.reason; return; }
        const route = d.value, ratio = length(route.coords) / target, off = Math.abs(ratio - 1);
        const next = job.factor / ratio;
        learned = (learned + Math.min(1.6, Math.max(0.4, next))) / 2;
        if (off <= 0.05) { if (isNew(route, good)) good.push(route); }
        else {
          if (off <= 0.1) near.push(route);
          if (job.tries < 3) { job.factor = next; retry.push(job); }
        }
      });
      if (failure && failure.fatal) break;
      queue.unshift(...retry);
    }
    const found = distinct(good.concat(near.sort((a, b) => offBy(a.coords, target) - offBy(b.coords, target))), Math.max(want, good.length));
    if (!found.length && failure) throw failure;
    return found;
  }
  /* Lien Plans : des étapes régulières le long du tracé, en nombre pair pour garder le point du milieu */
  function plansUrl(coords, max = 12) {
    const total = length(coords);
    const parts = Math.min(max, Math.max(6, 2 * Math.round(total / 1600)));
    const stops = [];
    let done = 0, next = 1;
    for (let i = 1; i < coords.length && next < parts; i++) {
      const a = coords[i - 1], b = coords[i], d = meters(a, b);
      while (next < parts && done + d >= total * next / parts) {
        const t = d ? (total * next / parts - done) / d : 0;
        stops.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
        next++;
      }
      done += d;
    }
    const at = p => p[1].toFixed(5) + ',' + p[0].toFixed(5);
    return 'https://maps.apple.com/directions?' + stops.map(p => 'waypoint=' + at(p)).join('&') +
      '&destination=' + at(coords[coords.length - 1]) + '&mode=walking';
  }

  function gpx(name, coords, alts) {
    const pts = coords.map((c, i) => {
      const z = alts ? alts[i] : c[2];
      return `<trkpt lat="${c[1].toFixed(6)}" lon="${c[0].toFixed(6)}">${Number.isFinite(z) ? `<ele>${z.toFixed(1)}</ele>` : ''}</trkpt>`;
    }).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Strivi" xmlns="http://www.topografix.com/GPX/1/1">\n<trk><name>${name}</name><trkseg>\n${pts}\n</trkseg></trk>\n</gpx>\n`;
  }
  const api = { meters, length, cut, mirror, ascent, destination, viaPoint, toLV95, sample, mainRoadShare, relief, difficulty, score, offBy, distinct, calibrate, gpx, plansUrl };
  if (typeof module !== 'undefined') module.exports = api; else root.Core = api;
})(this);
