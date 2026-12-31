'use strict';
const $ = (id) => document.getElementById(id),
  TEXTH = 0.8;
const DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/';
const MAPS = ['https://maps1.wien.gv.at', 'https://mapsneu.wien.gv.at'];
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
const FIND = 'https://photon.komoot.io/api/';
let place = { name: 'Summerau', lat: 48.5519, lon: 14.4408 },
  autoEx = true;
const xml = (t) =>
  t.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
// Klasse 0 = Grundfarbe; spätere Klassen überdecken frühere
const CLS = [
  { n: 'Wiesen, Felder, Sockel', c: '#a9c46c', on: true },
  { n: 'Wald', c: '#2f6b3a', on: true },
  { n: 'Siedlung', c: '#8e9296', on: true },
  { n: 'Wasser', c: '#2f7fc1', on: true },
  { n: 'Straßen und Bahn', c: '#e9e6dc', on: false },
];
// Aufbauten: as = Klasse, deren Filament mitbenutzt wird, -1 = eigene Farbe
const EXT = {
  bld: { n: 'Gebäude in 3D', c: '#efe9dc', on: true, as: 2 },
  mark: { n: 'Markierung', c: '#d0312d', on: false, as: -1 },
};
let mark = null; // null = am gesuchten Ort
const markPos = () => mark || place,
  FINE = 3;
const cache = new Map();
let model = null,
  run = 0,
  osm = null,
  osmTimer = 0;

const say = (t, err) => {
  $('status').textContent = t;
  $('status').className = err ? 'err' : '';
};
const num = (id, lo, hi) => {
  const e = $(id);
  let v = parseFloat(String(e.value).replace(',', '.'));
  if (!isFinite(v)) v = parseFloat(e.defaultValue);
  v = Math.min(hi, Math.max(lo, v));
  e.value = v;
  return v;
};
// Weltpixel (Web Mercator)
const px = (lon, z) => ((lon + 180) / 360) * 256 * 2 ** z;
const py = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * 256 * 2 ** z;
};
// Meter pro Grad auf dem WGS84-Ellipsoid
function mPerDeg(lat) {
  const r = (lat * Math.PI) / 180;
  return {
    lat: 111132.92 - 559.82 * Math.cos(2 * r) + 1.175 * Math.cos(4 * r),
    lon: 111412.84 * Math.cos(r) - 93.5 * Math.cos(3 * r) + 0.118 * Math.cos(5 * r),
  };
}

async function tile(z, x, y) {
  const k = z + '/' + x + '/' + y;
  if (cache.has(k)) return cache.get(k);
  const r = await fetch(DEM + k + '.png');
  if (!r.ok) throw new Error('Kachel ' + k + ': HTTP ' + r.status);
  const bmp = await createImageBitmap(await r.blob(), {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  const d = g.getImageData(0, 0, 256, 256).data,
    o = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) o[i] = d[4 * i] * 256 + d[4 * i + 1] + d[4 * i + 2] / 256 - 32768;
  cache.set(k, o);
  return o;
}

let started = false; // vor dem ersten Klick wird nichts von fremden Servern geholt
async function load() {
  if (!started) return;
  const me = ++run;
  $('save').disabled = $('save3').disabled = true;
  model = null;
  clearTimeout(osmTimer);
  say('Höhendaten werden geladen …');
  const lat = num('lat', -80, 80),
    lon = num('lon', -179, 179),
    km = num('km', 0.5, 20),
    mm = num('mm', 50, 300);
  const z = km <= 8 ? 14 : 13,
    step = Math.max(0.4, mm / 600),
    n = Math.round(mm / step) + 1,
    m = mPerDeg(lat);
  const hLat = (km * 500) / m.lat,
    hLon = (km * 500) / m.lon;
  const geo = { lat, lon, hLat, hLon };
  const x0 = px(lon - hLon, z),
    x1 = px(lon + hLon, z),
    y0 = py(lat + hLat, z),
    y1 = py(lat - hLat, z);
  const T = (v) => Math.floor(v / 256),
    tx0 = T(x0 - 1),
    tx1 = T(x1 + 1),
    ty0 = T(y0 - 1),
    ty1 = T(y1 + 1),
    tiles = {},
    jobs = [];
  for (let y = ty0; y <= ty1; y++)
    for (let x = tx0; x <= tx1; x++)
      jobs.push(
        tile(z, x, y).then((t) => {
          tiles[x + '_' + y] = t;
        }),
      );
  try {
    await Promise.all(jobs);
  } catch (e) {
    if (me === run)
      say(
        'Höhendaten konnten nicht geladen werden (' +
          e.message +
          '). Bitte die Internetverbindung prüfen und „Vorschau aktualisieren“ klicken.',
        true,
      );
    return;
  }
  if (me !== run) return;
  const at = (ix, iy) => tiles[T(ix) + '_' + T(iy)][(iy & 255) * 256 + (ix & 255)];
  const H = new Float32Array(n * n);
  let lo = 1e9,
    hi = -1e9; // Zeile 0 = Süden
  for (let j = 0; j < n; j++) {
    const wy = py(lat - hLat + (2 * hLat * j) / (n - 1), z) - 0.5,
      iy = Math.floor(wy),
      fy = wy - iy;
    for (let i = 0; i < n; i++) {
      const wx = x0 + ((x1 - x0) * i) / (n - 1) - 0.5,
        ix = Math.floor(wx),
        fx = wx - ix;
      const v =
        (at(ix, iy) * (1 - fx) + at(ix + 1, iy) * fx) * (1 - fy) +
        (at(ix, iy + 1) * (1 - fx) + at(ix + 1, iy + 1) * fx) * fy;
      H[j * n + i] = v;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  model = { H0: H, H, n, lo, hi, mm, km, geo, cell: mm / (n - 1) };
  remember();
  resetPane();
  colorize();
  shade();
  drawMap();
  info();
  $('save').disabled = false;
  colors(me);
}

// ---------- Flächennutzung aus OpenStreetMap
const box = (g, f) => ({
  s: g.lat - g.hLat * f,
  n: g.lat + g.hLat * f,
  w: g.lon - g.hLon * f,
  e: g.lon + g.hLon * f,
});
const covers = (o, b, fine) =>
  o && o.b.s <= b.s && o.b.n >= b.n && o.b.w <= b.w && o.b.e >= b.e && (o.fine || !fine);
function colors(me) {
  const need = box(model.geo, 1),
    fine = model.km <= FINE;
  if (covers(osm, need, fine)) {
    ready();
    return;
  }
  say('Relief fertig. Wald, Siedlung und Wasser werden geladen …');
  osmTimer = setTimeout(async () => {
    const b = box(model.geo, model.km <= 8 ? 1.4 : 1.05);
    const road = fine
      ? 'motorway|trunk|primary|secondary|tertiary|unclassified|residential'
      : 'motorway|trunk|primary|secondary|tertiary';
    const q = `[out:json][timeout:60][bbox:${[b.s, b.w, b.n, b.e].map((v) => v.toFixed(5)).join()}];(nwr[landuse~"^(forest|residential|commercial|industrial|retail|farmyard|reservoir|basin)$"];nwr[natural~"^(wood|water)$"];way[waterway~"^(river|stream|canal|riverbank)$"];way[highway~"^(${road})(_link)?$"][tunnel!=yes];way[railway=rail][!service][tunnel!=yes];way[natural=coastline];node[place~"^(city|town|village|hamlet|suburb)$"];${fine ? 'nwr[building];' : ''});out geom;`;
    let err;
    for (const u of OVERPASS) {
      try {
        const r = await fetch(u, {
          method: 'POST',
          body: new URLSearchParams({ data: q }),
          signal: AbortSignal.timeout(70000),
        });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (j.remark && !j.elements.length) throw new Error(j.remark);
        if (me !== run) return;
        osm = { b, fine, el: j.elements };
        colorize();
        shade();
        info();
        ready();
        return;
      } catch (e) {
        err = e;
        if (me !== run) return;
      }
    }
    say(
      'Relief ist da, aber die Farbflächen konnten nicht geladen werden (' +
        err.message +
        '). In einer Minute „Vorschau aktualisieren“ versuchen. Die einfarbige STL geht trotzdem.',
      true,
    );
  }, 600);
}
function ready() {
  $('save3').disabled = false;
  say('Fertig. Ausschnitt prüfen, dann herunterladen.');
}

function classOf(t) {
  if (t.natural === 'coastline' || t.place) return 0;
  if (t.building) return 2;
  if (t.natural === 'water' || t.waterway || /^(reservoir|basin)$/.test(t.landuse)) return 3;
  if (t.landuse === 'forest' || t.natural === 'wood') return 1;
  if (t.landuse) return 2;
  return t.highway || t.railway ? 4 : 0;
}
// Teilstücke eines Multipolygons zu geschlossenen Ringen verbinden
function rings(parts) {
  const out = [],
    key = (p) => p.lat + ',' + p.lon,
    open = parts.map((p) => p.slice());
  while (open.length) {
    let r = open.pop(),
      go = true;
    while (go && key(r[0]) !== key(r[r.length - 1])) {
      go = false;
      for (let i = 0; i < open.length; i++) {
        const o = open[i],
          e = key(r[r.length - 1]);
        if (key(o[0]) === e) {
          r = r.concat(o.slice(1));
        } else if (key(o[o.length - 1]) === e) {
          r = r.concat(o.slice().reverse().slice(1));
        } else continue;
        open.splice(i, 1);
        go = true;
        break;
      }
    }
    if (r.length > 3) out.push(r);
  }
  return out;
}
function area(e, X, Y) {
  const pa = new Path2D(),
    add = (r) => {
      r.forEach((p, i) => (i ? pa.lineTo(X(p), Y(p)) : pa.moveTo(X(p), Y(p))));
      pa.closePath();
    };
  if (e.geometry) add(e.geometry);
  else if (e.members)
    rings(e.members.filter((m) => m.type === 'way' && m.geometry).map((m) => m.geometry)).forEach(add);
  return pa;
}
// ---------- Gebäude und Markierung auf einem doppelt feinen Raster
const buildings = () =>
  EXT.bld.on && model.km <= FINE && model.hasColor
    ? osm.el.filter((e) => e.tags && e.tags.building && e.tags.building !== 'no' && (e.geometry || e.members))
    : [];
function height(t) {
  // Meter
  const h = parseFloat(t.height),
    l = parseFloat(t['building:levels']);
  if (h > 0) return Math.min(h, 400);
  if (l > 0) return l * 3 + 2;
  return /^(church|cathedral)$/.test(t.building)
    ? 18
    : /^(garage|garages|shed|hut|carport|roof|greenhouse)$/.test(t.building)
      ? 3.5
      : /^(apartments|hospital|school|hotel|office)$/.test(t.building)
        ? 11
        : 7.5;
}
function shape(form, u, v) {
  // Umriss der Markierung, u/v von -1 bis 1, v nach oben
  if (form === 'kegel') return Math.hypot(u, v) <= 0.6;
  if (form === 'herz') {
    const x = u * 1.2,
      y = v * 1.15 + 0.15,
      a = x * x + y * y - 1;
    return a * a * a - x * x * y * y * y <= 0;
  }
  const w = Math.PI / 5,
    a = ((Math.atan2(u, v) % (2 * w)) + 2 * w) % (2 * w),
    b = Math.min(a, 2 * w - a),
    q = 0.45; // Stern
  return (
    Math.hypot(u, v) * (Math.sin(b) * (1 - q * Math.cos(w)) + Math.cos(b) * q * Math.sin(w)) <=
    q * Math.sin(w)
  );
}
const markCfg = () => ({ form: EXT.mark.form || 'stern', size: EXT.mark.size || 8 });
function extras(sf, sink) {
  const { n, geo, mm, km } = model,
    { Z, R, s, cell } = sf,
    N = n - 1,
    W = 2 * N,
    M = 2 * (R - 1),
    c = cell / 2,
    s2 = 2 * s,
    out = [],
    ex = num('ex', 1, 6),
    per = mm / (km * 1000);
  // Geländehöhe auf dem feinen Raster, genau auf den Dreiecken des Reliefs
  const zf = (x, y) => {
    const i = x >> 1,
      j = y >> 1,
      a = j * n + i;
    return x & 1
      ? y & 1
        ? (Z[a] + Z[a + n + 1]) / 2
        : (Z[a] + Z[a + 1]) / 2
      : y & 1
        ? (Z[a] + Z[a + n]) / 2
        : Z[a];
  };
  const z = (p) => zf(p % (W + 1), Math.floor(p / (W + 1))),
    lo = (p) => z(p) - sink,
    X = (p) => ((p.lon - geo.lon + geo.hLon) / (2 * geo.hLon)) * W,
    Y = (p) => ((geo.lat + geo.hLat - p.lat) / (2 * geo.hLat)) * W;
  const mk = new Uint8Array(W * M);
  let near = null;
  if (EXT.mark.on) {
    const { form, size } = markCfg(),
      q = markPos(),
      x0 = X(q),
      y0 = s2 + W - Y(q),
      r = size / 2 / c;
    if (x0 >= 0 && x0 < W && y0 >= s2 && y0 < M) {
      let any = false,
        top = -1e9;
      near = [x0, y0, r];
      for (let y = Math.max(s2, Math.floor(y0 - r)); y < Math.min(M, y0 + r + 1); y++)
        for (let x = Math.max(0, Math.floor(x0 - r)); x < Math.min(W, x0 + r + 1); x++)
          if (shape(form, (x + 0.5 - x0) / r, (y + 0.5 - y0) / r)) {
            mk[y * W + x] = 1;
            any = true;
            top = Math.max(top, zf(x, y));
          }
      undiag(mk, W, M);
      const zc = form === 'kegel' ? zf(Math.round(x0), Math.round(y0)) : top + 1.6;
      const hi =
        form === 'kegel'
          ? (p) => {
              const d = Math.hypot((p % (W + 1)) - x0, Math.floor(p / (W + 1)) - y0) / (0.6 * r);
              return Math.max(z(p) + 0.4, zc + size * Math.max(0, 1 - d * 0.95));
            }
          : () => zc;
      if (any)
        out.push({
          name: 'Markierung',
          fil: extFil('mark'),
          m: slab(
            W,
            M,
            c,
            (p) => mk[p],
            lo,
            (p) => Math.max(hi(p), z(p) + 0.4),
          ),
        });
    }
  }
  const list = buildings();
  if (list.length) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = W;
    const g = cv.getContext('2d', { willReadFrequently: true }),
      B = new Uint8Array(W * M),
      T = new Float32Array(W * M);
    // Umriss etwas verbreitern, damit kleine Häuser mit 0,4-mm-Düse druckbar bleiben
    g.lineJoin = 'round';
    g.lineWidth = Math.max(0, Math.min(0.4, 0.9 - 9 * per)) / c;
    for (const e of list) {
      const pa = area(e, X, Y);
      g.fill(pa, 'evenodd');
      if (g.lineWidth > 0.2 && 9 * per < 0.9) g.stroke(pa);
    }
    const d = g.getImageData(0, 0, W, W).data;
    for (let y = 0; y < W; y++)
      for (let x = 0; x < W; x++)
        if (d[4 * ((W - 1 - y) * W + x) + 3] > 127) {
          const X1 = x,
            Y1 = y + s2;
          if (!(near && Math.hypot(X1 + 0.5 - near[0], Y1 + 0.5 - near[1]) < near[2] * 1.15))
            B[Y1 * W + X1] = 1;
        }
    // Höhe je Haus an seiner Mitte merken
    const seeds = list.map((e) => {
      const pts = e.geometry || e.members.filter((m) => m.geometry).flatMap((m) => m.geometry);
      let a = 0,
        b = 0;
      for (const p of pts) {
        a += X(p);
        b += Y(p);
      }
      return [a / pts.length, s2 + W - b / pts.length, height(e.tags)];
    });
    undiag(B, W, M);
    // Zusammenhängende Häuser bekommen eine gemeinsame Höhe (Mittelwert), Krümel fallen weg
    const id = new Int32Array(W * M),
      hs = [0];
    let st = [];
    for (let q = 0; q < W * M; q++) {
      if (!B[q] || id[q]) continue;
      const k = hs.length,
        comp = [];
      st = [q];
      id[q] = k;
      while (st.length) {
        const p = st.pop(),
          x = p % W;
        comp.push(p);
        for (const o of [x ? p - 1 : -1, x < W - 1 ? p + 1 : -1, p - W, p + W])
          if (o >= 0 && o < W * M && B[o] && !id[o]) {
            id[o] = k;
            st.push(o);
          }
      }
      hs.push([]);
      if (comp.length * c * c < 0.35) for (const p of comp) B[p] = 0;
    }
    for (const [x, y, h] of seeds) {
      const p = Math.floor(y) * W + Math.floor(x);
      if (x >= 0 && x < W && y >= s2 && y < M && id[p]) hs[id[p]].push(h);
    }
    const top = hs.map((a) =>
      Math.max(0.6, (a && a.length ? a.reduce((u, v) => u + v, 0) / a.length : 7.5) * per * ex),
    );
    // Dach folgt dem Gelände; nach undiag() teilen sich verschiedene Häuser keine Ecke
    const V = new Float32Array((W + 1) * (M + 1));
    for (let y = 0; y < M; y++)
      for (let x = 0; x < W; x++)
        if (B[y * W + x]) {
          const a = y * (W + 1) + x,
            h = top[id[y * W + x]];
          V[a] = V[a + 1] = V[a + W + 1] = V[a + W + 2] = h;
        }
    if (B.includes(1))
      out.push({
        name: 'Gebäude',
        fil: extFil('bld'),
        m: slab(
          W,
          M,
          c,
          (p) => B[p],
          lo,
          (p) => z(p) + V[p],
        ),
      });
  }
  return out;
}
function colorize() {
  const { n, geo, cell, mm } = model,
    N = n - 1,
    C = (model.cls = new Uint8Array(N * N)); // Zeile 0 = Süden
  model.hasColor = covers(osm, box(geo, 1), model.km <= FINE);
  if (!model.hasColor) return;
  const X = (p) => ((p.lon - geo.lon + geo.hLon) / (2 * geo.hLon)) * N,
    Y = (p) => ((geo.lat + geo.hLat - p.lat) / (2 * geo.hLat)) * N;
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.lineCap = g.lineJoin = 'round';
  for (let k = 1; k < CLS.length; k++) {
    if (!CLS[k].on) continue;
    g.clearRect(0, 0, N, N);
    for (const e of osm.el) {
      const t = e.tags || {};
      if (classOf(t) !== k) continue;
      if (t.building && EXT.bld.on && model.km <= FINE) continue; // steht als Körper auf dem Gelände
      if (
        e.type === 'way' &&
        e.geometry &&
        (k === 4 || (k === 3 && t.waterway && t.waterway !== 'riverbank'))
      ) {
        const pa = new Path2D();
        e.geometry.forEach((p, i) => (i ? pa.lineTo(X(p), Y(p)) : pa.moveTo(X(p), Y(p))));
        g.lineWidth = (k === 3 ? (t.waterway === 'stream' ? 0.8 : 1.2) : 1) / cell;
        g.stroke(pa);
      } else g.fill(area(e, X, Y), 'evenodd');
    }
    const d = g.getImageData(0, 0, N, N).data;
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) if (d[4 * (y * N + x) + 3] > 127) C[(N - 1 - y) * N + x] = k;
  }
  sea(g, C, N, X, Y);
  despeckle(C, N, Math.ceil(1.5 / (cell * cell)));
  undiag(C, N, N);
}
// Meer: OpenStreetMap kennt nur die Küstenlinie, Wasser liegt in Zeichenrichtung rechts davon.
function sea(g, C, N, X, Y) {
  const co = osm.el.filter((e) => e.type === 'way' && e.tags && e.tags.natural === 'coastline' && e.geometry);
  if (!co.length) return;
  g.clearRect(0, 0, N, N);
  g.lineWidth = 1.5;
  for (const e of co) {
    g.beginPath();
    e.geometry.forEach((p, i) => (i ? g.lineTo(X(p), Y(p)) : g.moveTo(X(p), Y(p))));
    g.stroke();
  }
  const d = g.getImageData(0, 0, N, N).data,
    W = new Uint8Array(N * N),
    st = [],
    put = (p) => {
      if (!W[p] && d[4 * p + 3] < 90) {
        W[p] = 1;
        st.push(p);
      }
    };
  for (const e of co)
    for (let i = 1; i < e.geometry.length; i++) {
      const ax = X(e.geometry[i - 1]),
        ay = Y(e.geometry[i - 1]),
        dx = X(e.geometry[i]) - ax,
        dy = Y(e.geometry[i]) - ay,
        l = Math.hypot(dx, dy);
      if (!l) continue;
      for (let t = 0; t <= l; t += 2) {
        const x = Math.floor(ax + (dx * t) / l - (dy / l) * 2.2),
          y = Math.floor(ay + (dy * t) / l + (dx / l) * 2.2);
        if (x >= 0 && y >= 0 && x < N && y < N) put(y * N + x);
      }
    }
  while (st.length) {
    const p = st.pop(),
      x = p % N;
    if (x) put(p - 1);
    if (x < N - 1) put(p + 1);
    if (p >= N) put(p - N);
    if (p < N * (N - 1)) put(p + N);
  }
  // Meeresfläche einfärben und auf 0 m legen, damit nicht der Meeresboden gedruckt wird
  const n = N + 1,
    H = (model.H = model.H0.slice());
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++)
      if (W[y * N + x]) {
        const j = N - 1 - y;
        if (CLS[3].on) C[j * N + x] = 3;
        for (const q of [0, 1, n, n + 1]) H[j * n + x + q] = 0;
      }
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++)
      if (d[4 * (y * N + x) + 3] >= 90)
        for (const q of [0, 1, n, n + 1]) {
          const i = (N - 1 - y) * n + x + q;
          if (H[i] < 0) H[i] = 0;
        }
  let lo = 1e9,
    hi = -1e9;
  for (const v of H) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  model.lo = lo;
  model.hi = hi;
}
// Flecken unter 1,5 mm² sind nicht sauber druckbar und gehen in der Nachbarfarbe auf
function despeckle(C, N, min) {
  const seen = new Uint8Array(N * N),
    st = [];
  for (let s0 = 0; s0 < N * N; s0++) {
    if (seen[s0]) continue;
    const k = C[s0],
      comp = [],
      nb = [0, 0, 0, 0, 0];
    st.push(s0);
    seen[s0] = 1;
    while (st.length) {
      const p = st.pop(),
        x = p % N;
      comp.push(p);
      for (const q of [x ? p - 1 : -1, x < N - 1 ? p + 1 : -1, p - N, p + N]) {
        if (q < 0 || q >= N * N) continue;
        if (C[q] !== k) nb[C[q]]++;
        else if (!seen[q]) {
          seen[q] = 1;
          st.push(q);
        }
      }
    }
    if (comp.length < min) {
      const m = nb.indexOf(Math.max(...nb));
      if (nb[m]) for (const p of comp) C[p] = m;
    }
  }
}
// Zellen, die sich nur über Eck berühren, verbinden (sonst wären die Teile nicht sauber geschlossen)
function undiag(C, N, M) {
  for (let go = true; go;) {
    go = false;
    for (let y = 0; y < M - 1; y++)
      for (let x = 0; x < N - 1; x++) {
        const a = y * N + x,
          b = a + 1,
          c = a + N,
          d = c + 1;
        for (const [p, q, u, v] of [
          [a, d, b, c],
          [b, c, a, d],
        ]) {
          const k = C[p];
          if (k !== C[q] || C[u] === k || C[v] === k) continue;
          if (C[u] < k) C[u] = k;
          else if (C[v] < k) C[v] = k;
          else C[p] = C[u];
          go = true;
        }
      }
  }
}
// Filamentnummer je Klasse (nur aktive Klassen zählen)
function filaments() {
  let f = 0;
  return CLS.map((c) => (c.on ? ++f : 1));
}
const nCls = () => CLS.filter((c) => c.on).length;
function extFil(k) {
  const e = EXT[k];
  if (e.as >= 0) return filaments()[e.as];
  return nCls() + (k === 'mark' && EXT.bld.on && EXT.bld.as < 0 ? 2 : 1);
}
const filCount = () =>
  nCls() + (EXT.bld.on && EXT.bld.as < 0 ? 1 : 0) + (EXT.mark.on && EXT.mark.as < 0 ? 1 : 0);
const extCol = (k) => (EXT[k].as >= 0 ? CLS[CLS[EXT[k].as].on ? EXT[k].as : 0].c : EXT[k].c);

// Ausschnitt in der Adresszeile merken, damit man ihn als Link teilen kann
function remember() {
  try {
    const g = model.geo;
    history.replaceState(
      null,
      '',
      '?' +
        new URLSearchParams({ name: place.name, lat: g.lat.toFixed(4), lon: g.lon.toFixed(4), km: model.km }),
    );
  } catch (e) {}
}
// Vorschlag: Relief etwa 1/16 der Kantenlänge hoch, 1- bis 3-fach überhöht
function suggest() {
  if (!autoEx || !model) return;
  const { lo, hi, mm, km } = model,
    h = ((hi - lo) * mm) / (km * 1000) || 1;
  $('ex').value = Math.min(3, Math.max(1, Math.round((mm / 16 / h) * 2) / 2));
}
function info() {
  suggest();
  if (!model) return;
  const { lo, hi, mm, km } = model,
    ex = num('ex', 1, 6),
    b = num('base', 1, 20),
    S = strip(mm),
    up = (EXT.bld.on && km <= FINE) || EXT.mark.on;
  const h = ((hi - lo) * ex * mm) / (km * 1000),
    k = filCount(),
    f = (v, d = 0) => v.toLocaleString('de-AT', { maximumFractionDigits: d });
  $('info').textContent =
    `Seehöhe ${f(lo)} bis ${f(hi)} m, Maßstab 1:${f((km * 1e6) / mm)}. Druckgröße ${f(mm)} × ${f(mm + S)} × ${f(b + h, 1)} mm, davon Relief ${f(h, 1)} mm${up ? ' (Gebäude und Markierung kommen obendrauf)' : ''}.` +
    (k > 1
      ? ` Mit ${k} Farben und 0,2-mm-Schichten höchstens etwa ${f(Math.ceil((h + 1) / 0.2) * (k - 1))} Filamentwechsel.`
      : '') +
    (b + h > 320 ? ' Achtung: höher als der Druckraum des H2D. Überhöhung verringern.' : '');
}

function shade() {
  const { H, n, km } = model,
    c = $('hs'),
    g = c.getContext('2d'),
    W = c.width,
    im = g.createImageData(W, W),
    d = (km * 1000) / (n - 1),
    q = Math.min(4, Math.max(1.2, (170 * km) / (model.hi - model.lo || 1))),
    N = n - 1;
  const rgb = CLS.map((c) => [1, 3, 5].map((i) => parseInt(c.c.slice(i, i + 2), 16)));
  const h = (i, j) => H[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))];
  for (let y = 0; y < W; y++)
    for (let x = 0; x < W; x++) {
      const i = Math.round((x / (W - 1)) * (n - 1)),
        j = Math.round((1 - y / (W - 1)) * (n - 1));
      const dx = ((h(i + 1, j) - h(i - 1, j)) / (2 * d)) * q,
        dy = ((h(i, j + 1) - h(i, j - 1)) / (2 * d)) * q;
      const s = Math.max(0, (dx * 0.5 - dy * 0.5 + 0.7071) / Math.hypot(dx, dy, 1)),
        k = 4 * (y * W + x),
        l = 0.35 + 0.92 * s,
        col = rgb[model.cls[Math.min(N - 1, j) * N + Math.min(N - 1, i)]];
      im.data[k] = col[0] * l;
      im.data[k + 1] = col[1] * l;
      im.data[k + 2] = col[2] * l;
      im.data[k + 3] = 255;
    }
  g.putImageData(im, 0, 0);
  const o = model.geo,
    PX = (p) => (((p.lon - o.lon) / o.hLon + 1) / 2) * W,
    PY = (p) => ((1 - (p.lat - o.lat) / o.hLat) / 2) * W;
  g.fillStyle = extCol('bld');
  g.strokeStyle = 'rgba(0,0,0,.55)';
  g.lineWidth = 1;
  for (const e of buildings()) {
    const pa = area(e, PX, PY);
    g.fill(pa, 'evenodd');
    g.stroke(pa);
  }
  labels(g, W);
  if (EXT.mark.on) {
    const { form, size } = markCfg(),
      r = Math.max(6, (size / 2 / model.mm) * W),
      x = PX(markPos()),
      y = PY(markPos());
    for (const [grow, col] of [
      [3, '#fff'],
      [0, extCol('mark')],
    ]) {
      g.fillStyle = col;
      const t = r + grow;
      for (let v = -t; v <= t; v++)
        for (let u = -t; u <= t; u++) if (shape(form, u / t, -v / t)) g.fillRect(x + u, y + v, 1.5, 1.5);
    }
  }
}

// Ortsnamen nur zur Orientierung in der Vorschau, sie werden nicht gedruckt
function labels(g, W) {
  const o = model.geo,
    used = [],
    rank = ['city', 'town', 'village', 'suburb', 'hamlet'];
  const list = (
    model.hasColor ? osm.el.filter((e) => e.type === 'node' && e.tags && e.tags.place && e.tags.name) : []
  )
    .map((e) => ({
      n: e.tags['name:de'] || e.tags.name,
      lat: e.lat,
      lon: e.lon,
      r: rank.indexOf(e.tags.place),
    }))
    .sort((a, b) => a.r - b.r);
  g.lineJoin = 'round';
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  let c = 0;
  for (const p of [{ n: place.name, lat: place.lat, lon: place.lon, r: -1 }, ...list]) {
    const x = (((p.lon - o.lon) / o.hLon + 1) / 2) * W,
      y = ((1 - (p.lat - o.lat) / o.hLat) / 2) * W;
    if (x < 4 || y < 4 || x > W - 4 || y > W - 4 || c > 28 || (p.r >= 0 && p.n === place.name)) continue;
    g.font = (p.r < 0 ? '700 21px' : p.r < 3 ? '600 18px' : '500 15px') + ' system-ui,sans-serif';
    const w = g.measureText(p.n).width,
      l = x + w + 16 > W,
      q = l ? x - w - 10 : x + 10,
      b = [Math.min(x - 6, q), y - 12, Math.max(x + 6, q + w), y + 12];
    if (used.some((u) => b[0] < u[2] && b[2] > u[0] && b[1] < u[3] && b[3] > u[1])) continue;
    used.push(b);
    c++;
    g.lineWidth = 4;
    g.strokeStyle = '#fff';
    g.fillStyle = '#111';
    g.beginPath();
    g.arc(x, y, p.r < 0 ? 5 : 3, 0, 7);
    g.stroke();
    g.fill();
    g.strokeText(p.n, q, y);
    g.fillText(p.n, q, y);
  }
}

function drawMap() {
  const c = $('map'),
    g = c.getContext('2d'),
    W = c.width;
  g.clearRect(0, 0, W, W);
  if (!$('showmap').checked || !model) return;
  const { geo, km } = model,
    me = run,
    z = km <= 3 ? 16 : km <= 6 ? 15 : km <= 12 ? 14 : 13;
  const x0 = px(geo.lon - geo.hLon, z),
    x1 = px(geo.lon + geo.hLon, z),
    y0 = py(geo.lat + geo.hLat, z),
    y1 = py(geo.lat - geo.hLat, z),
    sx = W / (x1 - x0),
    sy = W / (y1 - y0);
  for (let y = Math.floor(y0 / 256); y * 256 < y1; y++)
    for (let x = Math.floor(x0 / 256); x * 256 < x1; x++) {
      const im = new Image();
      let k = 0;
      const src = () => MAPS[k] + `/basemap/geolandbasemap/normal/google3857/${z}/${y}/${x}.png`;
      im.onload = () => {
        if (me === run && $('showmap').checked) {
          g.globalAlpha = 0.55;
          g.drawImage(im, (x * 256 - x0) * sx, (y * 256 - y0) * sy, 256 * sx, 256 * sy);
        }
      };
      im.onerror = () => {
        if (++k < MAPS.length) im.src = src();
      };
      im.src = src();
    }
}

// ---------- Beschriftung auf der vorderen Leiste
const scaleText = () =>
  '1:' + String(Math.round((model.km * 1e6) / model.mm)).replace(/\B(?=(\d{3})+$)/g, '.');
const label = () => ({ name: $('txt').value.trim(), scale: $('scale').checked ? scaleText() : '' });
const strip = (mm) => {
  const n = $('txt').value.trim(),
    m = $('scale').checked;
  return n && m && mm < 120 ? 19 : n || m || $('north').checked ? 14 : 0;
};
function textMask(W, H, q) {
  // q = Bildpunkte je mm
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true }),
    { name, scale } = label();
  const put = (t, size, x, y, al, max) => {
    const F = (z) => (g.font = `700 ${z * q}px Arial, Helvetica, sans-serif`);
    F(size);
    const w = g.measureText(t).width / q;
    if (w > max) F((size * max) / w);
    g.textAlign = al;
    const m = g.measureText(t);
    g.fillText(t, x * q, y * q + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
    return Math.min(w, max);
  };
  const w = W / q,
    h = H / q,
    a = $('north').checked ? 10 : 0;
  if (a) {
    const x = (w - 8) * q,
      y = (h / 2) * q,
      t = (...p) => {
        g.beginPath();
        p.forEach(([u, v], i) => (i ? g.lineTo(x + u * q, y + v * q) : g.moveTo(x + u * q, y + v * q)));
        g.fill();
      };
    put('N', 4.8, w - 8, h / 2 - 3.6, 'center', 6);
    t([0, -1.2], [2.8, 5.4], [0, 3.8], [-2.8, 5.4]);
  }
  if (name && scale && w < 120) {
    put(name, 9, w / 2, 6.5, 'center', w - 8 - 2 * a);
    put(scale, 5.5, w / 2, 14.5, 'center', w - 8 - 2 * a);
  } else if (name && scale) {
    const sw = put(scale, 5.5, w - 6 - a, h / 2, 'right', w / 3);
    put(name, 9, 6, h / 2, 'left', w - 18 - sw - a);
  } else if (name || scale) put(name || scale, name ? 9 : 6, w / 2, h / 2, 'center', w - 12 - 2 * a);
  return g.getImageData(0, 0, W, H).data;
}
function surface(withText) {
  const { H, n, lo, mm, km, cell } = model,
    ex = num('ex', 1, 6),
    b = num('base', 1, 20);
  const s = Math.round(strip(mm) / cell),
    R = n + s,
    k = (ex * mm) / (km * 1000),
    Z = new Float32Array(n * R).fill(b); // Zeile 0 = vorne (Süden)
  if (s && withText) {
    const a = textMask(n, s, 1 / cell);
    for (let j = 0; j < s; j++)
      for (let i = 0; i < n; i++) Z[j * n + i] = b + (TEXTH * a[4 * ((s - 1 - j) * n + i) + 3]) / 255;
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) Z[(j + s) * n + i] = b + (H[j * n + i] - lo) * k;
  return { Z, n, R, s, cell, b };
}

function buildSTL() {
  const sf = surface(true),
    { Z, n, R, cell } = sf,
    add = extras(sf, 0.4).map((p) => p.m); // Aufbauten leicht versenkt
  const per = 2 * (n - 1) + 2 * (R - 1),
    count = 2 * (n - 1) * (R - 1) + 3 * per + add.reduce((u, m) => u + m.t.length / 3, 0),
    buf = new ArrayBuffer(84 + 50 * count),
    dv = new DataView(buf);
  dv.setUint32(80, count, true);
  let o = 84;
  const tri = (a, b, c) => {
    const ux = b[0] - a[0],
      uy = b[1] - a[1],
      uz = b[2] - a[2],
      vx = c[0] - a[0],
      vy = c[1] - a[1],
      vz = c[2] - a[2];
    const x = uy * vz - uz * vy,
      y = uz * vx - ux * vz,
      z = ux * vy - uy * vx,
      l = Math.hypot(x, y, z) || 1;
    for (const v of [x / l, y / l, z / l, a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]]) {
      dv.setFloat32(o, v, true);
      o += 4;
    }
    o += 2;
  };
  const P = (i, j) => [i * cell, j * cell, Z[j * n + i]],
    Q = (i, j) => [i * cell, j * cell, 0];
  for (let j = 0; j < R - 1; j++)
    for (let i = 0; i < n - 1; i++) {
      const a = P(i, j),
        c = P(i + 1, j + 1);
      tri(a, P(i + 1, j), c);
      tri(a, c, P(i, j + 1));
    }
  const ring = [];
  for (let i = 0; i < n - 1; i++) ring.push([i, 0]);
  for (let j = 0; j < R - 1; j++) ring.push([n - 1, j]);
  for (let i = n - 1; i > 0; i--) ring.push([i, R - 1]);
  for (let j = R - 1; j > 0; j--) ring.push([0, j]);
  const mid = [((n - 1) * cell) / 2, ((R - 1) * cell) / 2, 0];
  ring.forEach((p, q) => {
    const r = ring[(q + 1) % ring.length],
      a = Q(...p),
      c = Q(...r),
      d = P(...r);
    tri(a, c, d);
    tri(a, d, P(...p));
    tri(mid, c, a);
  });
  for (const { v, t } of add) {
    const g = (i) => [v[3 * i], v[3 * i + 1], v[3 * i + 2]];
    for (let i = 0; i < t.length; i += 3) tri(g(t[i]), g(t[i + 1]), g(t[i + 2]));
  }
  return new Blob([buf], { type: 'model/stl' });
}

// ---------- 3MF: ein Objekt aus mehreren geschlossenen Teilen, die lückenlos aneinander liegen
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();
async function zip(files) {
  const enc = new TextEncoder(),
    out = [],
    dir = [];
  let off = 0;
  for (const [name, chunks] of files) {
    const pack = typeof CompressionStream !== 'undefined',
      cs = pack ? new CompressionStream('deflate-raw') : new TransformStream(),
      w = cs.writable.getWriter(),
      res = new Response(cs.readable).blob();
    let crc = 0xffffffff,
      size = 0;
    for (const c of chunks) {
      const u = enc.encode(c);
      for (let i = 0; i < u.length; i++) crc = CRC[(crc ^ u[i]) & 255] ^ (crc >>> 8);
      size += u.length;
      await w.write(u);
    }
    await w.close();
    const body = await res,
      nm = enc.encode(name);
    crc = (crc ^ 0xffffffff) >>> 0;
    const h = new DataView(new ArrayBuffer(26));
    h.setUint16(0, 20, true);
    h.setUint16(4, pack ? 8 : 0, true);
    h.setUint16(8, 0x21, true);
    h.setUint32(10, crc, true);
    h.setUint32(14, body.size, true);
    h.setUint32(18, size, true);
    h.setUint16(22, nm.length, true);
    const sig = (v) => {
      const d = new DataView(new ArrayBuffer(4));
      d.setUint32(0, v, true);
      return d;
    };
    const tail = new DataView(new ArrayBuffer(14));
    tail.setUint32(10, off, true);
    out.push(sig(0x04034b50), h, nm, body);
    dir.push(sig(0x02014b50), new Uint8Array([20, 0]), h, tail, nm);
    off += 30 + nm.length + body.size;
  }
  const ds = new Blob(dir).size,
    e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(12, ds, true);
  e.setUint32(16, off, true);
  return new Blob([...out, ...dir, e], { type: 'model/3mf' });
}
class Mesh {
  constructor() {
    this.v = [];
    this.t = [];
  }
  add(x, y, z) {
    this.v.push(x, y, z);
    return this.v.length / 3 - 1;
  }
  quad(a, b, c, d) {
    this.t.push(a, b, c, a, c, d);
  }
}
// Punktgitter, das Ecken nur bei Bedarf anlegt
const grid = (m, n, R, cell, z) => {
  const id = new Int32Array(n * R).fill(-1);
  return (p) => (id[p] < 0 ? (id[p] = m.add((p % n) * cell, Math.floor(p / n) * cell, z(p))) : id[p]);
};
const edges = (i, j, n) => {
  const a = j * n + i,
    b = a + 1,
    c = b + n,
    d = a + n;
  return [
    [a, b, i, j - 1],
    [b, c, i + 1, j],
    [c, d, i, j + 1],
    [d, a, i - 1, j],
  ];
};
// Körper über allen Zellen, für die inside() gilt, zwischen lo und hi
function slab(N, M, cell, inside, lo, hi) {
  const m = new Mesh(),
    n = N + 1,
    L = grid(m, n, M + 1, cell, lo),
    T = grid(m, n, M + 1, cell, hi),
    is = (i, j) => i >= 0 && j >= 0 && i < N && j < M && inside(j * N + i);
  for (let j = 0; j < M; j++)
    for (let i = 0; i < N; i++) {
      if (!inside(j * N + i)) continue;
      const a = j * n + i;
      m.quad(T(a), T(a + 1), T(a + 1 + n), T(a + n));
      m.t.push(L(a), L(a + 1 + n), L(a + 1), L(a), L(a + n), L(a + 1 + n));
      for (const [p, q, x, y] of edges(i, j, n)) if (!is(x, y)) m.quad(L(p), L(q), T(q), T(p));
    }
  return m;
}
function parts() {
  const sf = surface(false),
    { Z, n, R, s, cell, b } = sf,
    N = n - 1,
    M = R - 1,
    F = new Uint8Array(N * M),
    fil = filaments(),
    cap = Math.min(1, b / 2),
    out = [];
  F.set(model.cls, s * N);
  const lo = (p) => Z[p] - cap,
    hi = (p) => Z[p];
  // Grundkörper: unter Farbflächen um die Kappendicke vertieft
  const m = new Mesh(),
    B = grid(m, n, R, cell, () => 0),
    L = grid(m, n, R, cell, lo),
    T = grid(m, n, R, cell, hi),
    mid = m.add((N * cell) / 2, (M * cell) / 2, 0);
  for (let j = 0; j < M; j++)
    for (let i = 0; i < N; i++) {
      const a = j * n + i,
        g = !F[j * N + i],
        Q = g ? T : L;
      m.quad(Q(a), Q(a + 1), Q(a + 1 + n), Q(a + n));
      if (g || !i || !j || i === N - 1 || j === M - 1)
        for (const [p, q, x, y] of edges(i, j, n)) {
          const rim = x < 0 || y < 0 || x >= N || y >= M;
          if (rim) {
            m.quad(B(p), B(q), L(q), L(p));
            m.t.push(mid, B(q), B(p));
          }
          if (g && (rim || F[y * N + x])) m.quad(L(p), L(q), T(q), T(p));
        }
    }
  out.push({ name: 'Wiesen, Felder, Sockel', fil: 1, m });
  for (let k = 1; k < CLS.length; k++)
    if (F.includes(k))
      out.push({ name: CLS[k].n, fil: fil[k], m: slab(N, M, cell, (p) => F[p] === k, lo, hi) });
  if (s) {
    const q = 5,
      W = Math.round(N * cell * q),
      H = Math.round(s * cell * q),
      a = textMask(W, H, q),
      C = new Uint8Array(W * H);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) C[(H - 1 - y) * W + x] = a[4 * (y * W + x) + 3] > 127 ? 1 : 0;
    undiag(C, W, H);
    if (C.includes(1))
      out.push({
        name: 'Schrift',
        fil: fil.includes(2) ? 2 : 1,
        m: slab(
          W,
          H,
          1 / q,
          (p) => C[p],
          () => b,
          () => b + TEXTH,
        ),
      });
  }
  out.push(...extras(sf, 0));
  return { list: out, w: N * cell, d: M * cell };
}
function* modelXML({ list, w, d }) {
  const f3 = (v) => Math.round(v * 1000) / 1000,
    K = 6000;
  yield `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="de" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n<metadata name="Title">${xml('Relief ' + place.name)}</metadata>\n<resources>\n`;
  for (const [
    i,
    {
      name,
      m: { v, t },
    },
  ] of list.entries()) {
    yield `<object id="${i + 1}" name="${name}" type="model"><mesh><vertices>\n`;
    for (let p = 0; p < v.length; p += K) {
      let o = '';
      for (let q = p; q < Math.min(p + K, v.length); q += 3)
        o += `<vertex x="${f3(v[q])}" y="${f3(v[q + 1])}" z="${f3(v[q + 2])}"/>\n`;
      yield o;
    }
    yield '</vertices><triangles>\n';
    for (let p = 0; p < t.length; p += K) {
      let o = '';
      for (let q = p; q < Math.min(p + K, t.length); q += 3)
        o += `<triangle v1="${t[q]}" v2="${t[q + 1]}" v3="${t[q + 2]}"/>\n`;
      yield o;
    }
    yield '</triangles></mesh></object>\n';
  }
  const id = list.length + 1;
  yield `<object id="${id}" name="${xml('Relief ' + place.name)}" type="model"><components>${list.map((_, i) => `<component objectid="${i + 1}"/>`).join('')}</components></object>\n</resources>\n<build><item objectid="${id}" transform="1 0 0 0 1 0 0 0 1 ${f3(175 - w / 2)} ${f3(160 - d / 2)} 0"/></build>\n</model>\n`;
}
// Teilenamen und Filamente im Format von Bambu Studio
const settings = ({ list }) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<config>\n<object id="${list.length + 1}">\n<metadata key="name" value="${xml('Relief ' + place.name)}"/>\n<metadata key="extruder" value="1"/>\n${list.map((p, i) => `<part id="${i + 1}" subtype="normal_part">\n<metadata key="name" value="${p.name}"/>\n<metadata key="extruder" value="${p.fil}"/>\n</part>\n`).join('')}</object>\n</config>\n`;
const build3MF = () => {
  const P = parts();
  return zip([
    [
      '[Content_Types].xml',
      [
        '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="config" ContentType="text/xml"/></Types>',
      ],
    ],
    [
      '_rels/.rels',
      [
        '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
      ],
    ],
    ['3D/3dmodel.model', modelXML(P)],
    ['Metadata/model_settings.config', [settings(P)]],
  ]);
};

function give(blob, ext) {
  info();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `Relief_${place.name.replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '') || 'Ort'}_${String(model.km).replace('.', '_')}km_${model.mm}mm.${ext}`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 6e4);
}

// ---------- Ortssuche
let findRun = 0;
$('search').onsubmit = async (e) => {
  e.preventDefault();
  const q = $('q').value.trim(),
    box = $('hits'),
    me = ++findRun;
  if (!q) return;
  box.textContent = 'Suche läuft …';
  try {
    const r = await fetch(FIND + '?' + new URLSearchParams({ q, limit: '8', lang: 'de' }), {
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    if (me !== findRun) return;
    const seen = new Set(),
      out = [];
    for (const f of j.features || []) {
      const p = f.properties || {},
        street = [p.street, p.housenumber].filter(Boolean).join(' '),
        name = p.name || street;
      if (!name || !f.geometry) continue;
      const sub = [
        ...new Set([
          p.name && street,
          [p.postcode, p.city !== name && p.city].filter(Boolean).join(' '),
          p.county,
          p.state,
          p.country,
        ]),
      ]
        .filter((x) => x && x !== name)
        .join(', ');
      if (seen.has(name + sub)) continue;
      seen.add(name + sub);
      const town = p.name || p.city || street,
        b = document.createElement('button'),
        k = document.createElement('small');
      b.type = 'button';
      b.append(name);
      k.textContent = sub;
      b.append(k);
      b.onclick = () => go(town, f.geometry.coordinates[1], f.geometry.coordinates[0]);
      out.push(b);
    }
    if (!out.length) {
      box.textContent = 'Nichts gefunden. Schreibweise prüfen oder Koordinaten eingeben.';
      return;
    }
    box.replaceChildren(...out.slice(0, 6));
    if (out.length === 1) out[0].click();
  } catch (err) {
    if (me === findRun)
      box.textContent =
        'Die Ortssuche ist gerade nicht erreichbar (' +
        err.message +
        '). Du kannst Breite und Länge auch direkt eingeben.';
  }
};
function go(name, lat, lon, begin = true) {
  const old = place.name.toLocaleUpperCase('de');
  place = { name, lat, lon };
  mark = null;
  autoEx = true;
  if ($('txt').value.trim() === old) $('txt').value = name.toLocaleUpperCase('de').slice(0, 40);
  $('lat').value = lat.toFixed(4);
  $('lon').value = lon.toFixed(4);
  $('hits').replaceChildren();
  if (begin) start();
}

// ---------- Filamentliste
function filList() {
  const f = filaments();
  $('fils').replaceChildren(
    ...CLS.map((c, i) => {
      const d = document.createElement('div');
      d.className = 'fil' + (c.on ? '' : ' off');
      d.innerHTML = `<input type="checkbox" id="c${i}" ${c.on ? 'checked' : ''} ${i ? '' : 'disabled'}><input type="color" value="${c.c}" aria-label="Farbe ${c.n}"><label for="c${i}">${c.n}</label><b>Nr. ${f[i]}</b>`;
      d.children[0].onchange = (e) => {
        c.on = e.target.checked;
        for (const x of Object.values(EXT)) if (x.as === i && !c.on) x.as = 0;
        filList();
        redo();
      };
      d.children[1].oninput = (e) => {
        c.c = e.target.value;
        if (model) shade();
      };
      return d;
    }),
  );
  extList();
}
function extList() {
  const f = filaments(),
    box = $('exts');
  box.replaceChildren();
  for (const [k, e] of Object.entries(EXT)) {
    const d = document.createElement('div');
    d.className = 'fil' + (e.on ? '' : ' off');
    d.innerHTML = `<input type="checkbox" id="x_${k}" ${e.on ? 'checked' : ''}><input type="color" value="${extCol(k)}" ${e.as < 0 ? '' : 'disabled'} aria-label="Farbe ${e.n}"><label for="x_${k}">${e.n}</label><b>Nr. ${extFil(k)}</b>`;
    d.children[0].onchange = (v) => {
      e.on = v.target.checked;
      extList();
      redo();
    };
    d.children[1].oninput = (v) => {
      e.c = v.target.value;
      if (model) shade();
    };
    box.append(d);
    if (!e.on) continue;
    const u = document.createElement('div');
    u.className = 'sub';
    u.innerHTML =
      `<label>Filament <select>${CLS.map((c, i) => (c.on ? `<option value="${i}" ${e.as === i ? 'selected' : ''}>wie ${c.n.split(',')[0]}</option>` : '')).join('')}<option value="-1" ${e.as < 0 ? 'selected' : ''}>eigene Farbe</option></select></label>` +
      (k === 'bld'
        ? `<span>Nur bei Ausschnitten bis ${FINE} km.</span>`
        : `<label>Form <select>${[
            ['stern', 'Stern'],
            ['herz', 'Herz'],
            ['kegel', 'Kegel'],
          ]
            .map(([v, t]) => `<option value="${v}" ${markCfg().form === v ? 'selected' : ''}>${t}</option>`)
            .join(
              '',
            )}</select></label><label>Größe (mm) <input type="number" min="4" max="30" step="1" value="${markCfg().size}"></label><span>Steht am gesuchten Ort. Zum Versetzen in die Vorschau klicken.</span>`);
    const q = u.querySelectorAll('select');
    q[0].onchange = (v) => {
      e.as = +v.target.value;
      extList();
      redo();
    };
    if (k === 'mark') {
      q[1].onchange = (v) => {
        e.form = v.target.value;
        redo();
      };
      u.querySelector('input').onchange = (v) => {
        e.size = Math.min(30, Math.max(4, parseFloat(v.target.value) || 8));
        v.target.value = e.size;
        redo();
      };
    }
    box.append(u);
  }
}
const redo = () => {
  if (model) {
    colorize();
    shade();
    info();
  }
};
filList();

$('f').onsubmit = (e) => e.preventDefault();

// ---------- Zoomen und Verschieben
let V = { x: 0, y: 0, s: 1 },
  vt = 0,
  down = null;
const ptr = new Map();
function resetPane() {
  V = { x: 0, y: 0, s: 1 };
  $('pane').style.transform = '';
}
function move() {
  const km = model ? model.km : num('km', 0.5, 20);
  V.s = Math.min(km / 0.5, Math.max(km / 20, V.s));
  $('pane').style.transform = `translate(${V.x * 100}%,${V.y * 100}%) scale(${V.s})`;
  clearTimeout(vt);
  if (!ptr.size) vt = setTimeout(commit, 450);
}
function commit() {
  if (!model || (V.s === 1 && !V.x && !V.y)) return;
  const g = model.geo;
  $('lon').value = (g.lon - (2 * g.hLon * V.x) / V.s).toFixed(4);
  $('lat').value = (g.lat + (2 * g.hLat * V.y) / V.s).toFixed(4);
  $('km').value = Math.min(20, Math.max(0.5, Math.round((model.km / V.s) * 10) / 10));
  load();
}
const zoom = (f) => {
  const o = V.s,
    km = model ? model.km : 6,
    n = Math.min(km / 0.5, Math.max(km / 20, o * f));
  V = { x: (V.x * n) / o, y: (V.y * n) / o, s: n };
  move();
};
$('view').addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    zoom(Math.exp(-Math.max(-100, Math.min(100, e.deltaY)) * 0.0025));
  },
  { passive: false },
);
$('zin').onclick = () => zoom(1.4);
$('zout').onclick = () => zoom(1 / 1.4);
$('view').onpointerdown = (e) => {
  if (e.target.closest('button')) return;
  down = ptr.size ? null : { x: e.clientX, y: e.clientY, V: { ...V } };
  ptr.set(e.pointerId, e);
  $('view').setPointerCapture(e.pointerId);
  $('view').classList.add('drag');
  clearTimeout(vt);
};
$('view').onpointermove = (e) => {
  const p = ptr.get(e.pointerId);
  if (!p) return;
  const W = $('view').clientWidth,
    o = [...ptr.values()].find((q) => q.pointerId !== e.pointerId);
  if (o) {
    const d = (q) => Math.hypot(q.clientX - o.clientX, q.clientY - o.clientY);
    zoom(d(e) / Math.max(1, d(p)));
  } else {
    V.x += (e.clientX - p.clientX) / W;
    V.y += (e.clientY - p.clientY) / W;
  }
  ptr.set(e.pointerId, e);
  move();
};
$('view').onpointerup = $('view').onpointercancel = (e) => {
  if (!ptr.delete(e.pointerId)) return;
  if (down && e.type === 'pointerup' && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) {
    V = down.V; // Klick statt Ziehen
    if (EXT.mark.on && model) {
      const b = $('view').getBoundingClientRect(),
        g = model.geo,
        u = ((e.clientX - b.left) / b.width - 0.5 - V.x) / V.s,
        v = ((e.clientY - b.top) / b.height - 0.5 - V.y) / V.s;
      mark = { lat: g.lat - 2 * g.hLat * v, lon: g.lon + 2 * g.hLon * u };
      shade();
    }
  }
  if (!ptr.size) $('view').classList.remove('drag');
  move();
};

const start = () => {
  started = true;
  $('start').hidden = true;
  load();
};
$('load').onclick = $('go').onclick = start;
$('save3').onclick = async () => {
  const me = run;
  $('save3').disabled = true;
  say('3MF wird erstellt …');
  await new Promise((r) => setTimeout(r, 30));
  try {
    const b = await build3MF();
    if (me !== run) return;
    give(b, '3mf');
    const k = filCount();
    say(
      `3MF gespeichert. In Bambu Studio zuerst ${k} Filamente in der Reihenfolge der Liste anlegen, dann die Datei importieren.`,
    );
  } catch (e) {
    say('3MF konnte nicht erstellt werden: ' + e.message, true);
  }
  if (me === run) $('save3').disabled = false;
};
$('save').onclick = () => {
  give(buildSTL(), 'stl');
  say('STL gespeichert. In Bambu Studio importieren, Einheit ist Millimeter.');
};
$('showmap').onchange = drawMap;
$('ex').addEventListener('input', () => {
  autoEx = false;
});
for (const id of ['ex', 'base', 'txt', 'scale', 'north']) $(id).addEventListener('change', info);
for (const id of ['lat', 'lon', 'km', 'mm']) $(id).addEventListener('change', load);
// Start: Ort aus der Adresszeile, sonst Summerau
(() => {
  const p = new URLSearchParams(location.search),
    lat = parseFloat(p.get('lat')),
    lon = parseFloat(p.get('lon')),
    km = parseFloat(p.get('km'));
  if (km >= 0.5 && km <= 20) $('km').value = km;
  if (Math.abs(lat) <= 80 && Math.abs(lon) <= 179) go((p.get('name') || 'Ort').slice(0, 80), lat, lon, false);
})();
