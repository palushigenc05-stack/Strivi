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
  function viaPoint(a, b, total, side) {
    const c = meters(a, b);
    const h = Math.sqrt(Math.max(0, (total / 2) ** 2 - (c / 2) ** 2));
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const br = Math.atan2((b[0] - a[0]) * Math.cos(rad(mid[1])), b[1] - a[1]) * 180 / Math.PI;
    return destination(mid, br + side * 90, h);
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
  function parsePace(t) {
    const m = String(t).trim().match(/^(\d{1,2})(?:[:.'](\d{1,2}))?$/);
    if (!m || +(m[2] || 0) > 59) return null;
    const s = +m[1] * 60 + +(m[2] || 0);
    return s >= 150 && s <= 900 ? s : null;
  }
  function duration(km, up, pace) {
    const min = Math.round((km + up / 100) * pace / 60);
    return min < 60 ? min + ' min' : Math.floor(min / 60) + ' h ' + String(min % 60).padStart(2, '0');
  }
  function score(r, targetKm, wanted) {
    let s = targetKm ? Math.abs(r.km - targetKm) / targetKm * 10 : 0;
    const u = r.up / r.km;
    if (wanted === 'flat') s += u / 10;
    if (wanted === 'rolling') s += Math.abs(u - 17) / 10;
    if (wanted === 'hilly') s -= u / 20;
    return s + r.main * 6;
  }
  function distinct(list, n) {
    const out = [];
    for (const r of list) {
      const m = sample(r.coords, 9);
      const same = out.some(o => {
        const k = sample(o.coords, 9);
        return m.every((p, i) => k[i] && meters(p, k[i]) < 150);
      });
      if (!same) out.push(r);
      if (out.length === n) break;
    }
    return out;
  }
  function gpx(name, coords, alts) {
    const pts = coords.map((c, i) => {
      const z = alts ? alts[i] : c[2];
      return `<trkpt lat="${c[1].toFixed(6)}" lon="${c[0].toFixed(6)}">${Number.isFinite(z) ? `<ele>${z.toFixed(1)}</ele>` : ''}</trkpt>`;
    }).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Strivi" xmlns="http://www.topografix.com/GPX/1/1">\n<trk><name>${name}</name><trkseg>\n${pts}\n</trkseg></trk>\n</gpx>\n`;
  }
  const api = { meters, length, cut, mirror, ascent, destination, viaPoint, toLV95, sample, mainRoadShare, relief, difficulty, parsePace, duration, score, distinct, gpx };
  if (typeof module !== 'undefined') module.exports = api; else root.Core = api;
})(this);
