'use strict';
/* ===================== APPLICATION (rendu + orchestration) =====================
   La logique pure vit dans logic.js (chargé avant ce fichier). */

const DEFAULT_PLACE = { name: 'Gérone', admin1: 'Catalogne', country: 'Espagne', lat: 41.9831, lon: 2.8249 };
const CACHE_TTL_MS = 30 * 60 * 1000;        // données prévision
const HIST_TTL_MS = 24 * 60 * 60 * 1000;    // archive 12 mois
const NORM_TTL_MS = 7 * 24 * 60 * 60 * 1000; // normales 10 ans
const $ = s => document.querySelector(s);

const state = {
  place: null,
  data: null,      // {fc, env, ens, aq, fetchedAt}
  archive: null,   // {hist, normals, fetchedAt}
  errors: {},
  view: { hourlyVar: 'temperature', selDay: null, feels: false, weekMode: 'day', calYM: null, trendsVar: 'temperature' },
};

let CTX = null; // modelContext du lieu courant
function mlabel(m) { return (CTX && CTX.labels[m]) || MODEL_LABEL[m]; }

/* ---------- utilitaires DOM / format ---------- */

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}
const SVGNS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs, ...children) {
  const node = document.createElementNS(SVGNS, tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}
function fmt(v, digits = 0, suffix = '') {
  return v === null || v === undefined ? '–' : v.toFixed(digits) + suffix;
}
function placeLabel(p) { return [p.name, p.admin1, p.country].filter(Boolean).join(', '); }
function dayName(iso, opts) {
  const d = new Date(iso + 'T12:00:00');
  return d.toLocaleDateString('fr-FR', opts || { weekday: 'short', day: 'numeric', month: 'short' });
}
function momentLabel(hour) {
  if (hour < 6) return 'la nuit';
  if (hour < 12) return 'en matinée';
  if (hour < 18) return 'l’après-midi';
  return 'en soirée';
}
function relDayLabel(iso, todayIso) {
  if (iso === todayIso) return 'aujourd’hui';
  const diff = Math.round((new Date(iso) - new Date(todayIso)) / 86400000);
  if (diff === 1) return 'demain';
  return dayName(iso, { weekday: 'long' });
}
/** Heure locale DU LIEU, maintenant. Toujours depuis Date.now() + décalage du lieu
    (jamais current.time, qui est l'heure de la dernière récupération : faux sur un cache). */
function nowIsoLocal() {
  let off = null;
  if (state.data) {
    if (state.data.env && isNum(state.data.env.utc_offset_seconds)) off = state.data.env.utc_offset_seconds;
    else if (state.data.fc && isNum(state.data.fc.utc_offset_seconds)) off = state.data.fc.utc_offset_seconds;
  }
  if (off === null) off = -new Date().getTimezoneOffset() * 60; // repli : fuseau du navigateur
  return new Date(Date.now() + off * 1000).toISOString().slice(0, 16);
}

/* ---------- persistance ---------- */

function lsGet(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
  catch { return fallback; }
}
function lsSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch {
    purgeStorage(); // quota atteint : purge puis une seconde tentative
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* stockage indisponible */ }
  }
}
/** Purge les caches d'anciennes versions et des lieux sortis des récents. */
function purgeStorage() {
  try {
    const keep = new Set(lsGet('meteo:recents', []).map(llKey));
    if (state.place) keep.add(llKey(state.place));
    const doomed = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith('meteo:')) continue;
      const m = k.match(/^meteo:(data|hist|norm):(v\d+):(.+)$/);
      if (!m) { if (/^meteo:(data|hist|norm):/.test(k)) doomed.push(k); continue; } // clés v1 sans version
      if (m[2] !== CACHE_VER[m[1]] || !keep.has(m[3])) doomed.push(k);
    }
    doomed.forEach(k => localStorage.removeItem(k));
  } catch { /* stockage indisponible */ }
}
function llKey(p) { return `${p.lat.toFixed(3)},${p.lon.toFixed(3)}`; }
// version par type : à incrémenter à chaque changement de forme des données en cache
const CACHE_VER = { data: 'v3' /* past_days=1 */, hist: 'v2', norm: 'v2' };
function cacheKey(p) { return `meteo:data:${CACHE_VER.data}:${llKey(p)}`; }
function histKey(p) { return `meteo:hist:${CACHE_VER.hist}:${llKey(p)}`; }
function normKey(p) { return `meteo:norm:${CACHE_VER.norm}:${llKey(p)}`; }
function pushRecent(p) {
  const sameSpot = r => r.lat.toFixed(3) === p.lat.toFixed(3) && r.lon.toFixed(3) === p.lon.toFixed(3);
  const samePos = r => p.name === 'Ma position' && r.name === 'Ma position';
  const rec = lsGet('meteo:recents', []).filter(r => !sameSpot(r) && !samePos(r));
  rec.unshift({ name: p.name, admin1: p.admin1, country: p.country, lat: p.lat, lon: p.lon });
  lsSet('meteo:recents', rec.slice(0, 6));
}

/* ---------- appels API ---------- */

const HOURLY_VARS = 'temperature_2m,precipitation,precipitation_probability,weather_code,wind_speed_10m';
const DAILY_VARS = 'temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,weather_code,wind_speed_10m_max';
const ENV_HOURLY = 'apparent_temperature,relative_humidity_2m,dew_point_2m,pressure_msl,visibility,uv_index,cloud_cover,wind_direction_10m,wind_gusts_10m';

function urls(p) {
  const ll = `latitude=${p.lat}&longitude=${p.lon}`;
  return {
    // past_days=1 partout : la carte « Hier » de la barre de jours (analyse des modèles)
    fc: `https://api.open-meteo.com/v1/forecast?${ll}&hourly=${HOURLY_VARS}&daily=${DAILY_VARS}`
      + `&models=${MODELS.join(',')}&forecast_days=16&past_days=1&timezone=auto`,
    env: `https://api.open-meteo.com/v1/forecast?${ll}`
      + `&current=temperature_2m,apparent_temperature,relative_humidity_2m,dew_point_2m,pressure_msl,cloud_cover,visibility,uv_index,wind_speed_10m,wind_direction_10m,wind_gusts_10m,weather_code,precipitation`
      + `&hourly=${ENV_HOURLY}&daily=sunrise,sunset,uv_index_max&forecast_days=16&past_days=1&timezone=auto`,
    ens: `https://ensemble-api.open-meteo.com/v1/ensemble?${ll}&daily=temperature_2m_max,temperature_2m_min,precipitation_sum`
      + `&models=ecmwf_ifs025&forecast_days=16&timezone=auto`,
    aq: `https://air-quality-api.open-meteo.com/v1/air-quality?${ll}`
      + `&current=european_aqi,pm10,pm2_5,ozone,nitrogen_dioxide`
      + `&hourly=european_aqi,alder_pollen,birch_pollen,grass_pollen,mugwort_pollen,olive_pollen,ragweed_pollen`
      + `&forecast_days=3&past_days=1&timezone=auto`,
  };
}
function archiveUrls(p, todayIso) {
  const ll = `latitude=${p.lat}&longitude=${p.lon}`;
  const day = (iso, delta) => {
    const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + delta);
    return d.toISOString().slice(0, 10);
  };
  const yearsBack = (iso, n) => `${Number(iso.slice(0, 4)) - n}${iso.slice(4)}`;
  return {
    hist: `https://archive-api.open-meteo.com/v1/archive?${ll}&start_date=${day(yearsBack(todayIso, 1), 1)}&end_date=${todayIso}`
      + `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max,weather_code&timezone=auto`,
    normals: `https://archive-api.open-meteo.com/v1/archive?${ll}&start_date=${yearsBack(todayIso, 11)}&end_date=${day(yearsBack(todayIso, 1), 0)}`
      + `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum&timezone=auto`,
  };
}

async function fetchJson(url) {
  const r = await fetch(url);
  if (!r.ok) {
    let msg = `HTTP ${r.status}`;
    try { const j = await r.json(); if (j.reason) msg += ` – ${j.reason}`; } catch { /* pas de corps JSON */ }
    throw new Error(msg);
  }
  return r.json();
}

let loadSeq = 0; // jeton de génération : seul le dernier loadPlace a le droit d'écrire l'état

async function loadPlace(place, { force = false } = {}) {
  if (!place || !isNum(place.lat) || !isNum(place.lon)) place = DEFAULT_PLACE;
  const seq = ++loadSeq;
  const placeChanged = !state.place || llKey(state.place) !== llKey(place);
  state.place = place;
  state.view.calYM = null; // recadre le calendrier sur le mois courant
  if (placeChanged) {
    // JAMAIS de données d'une autre ville sous le nouveau nom : on vide tout,
    // les sections retombent sur leurs états « chargement/indisponible »
    state.data = null;
    state.archive = null;
    state.errors = {};
    state.view.selDay = null;
    renderAll();
  }
  lsSet('meteo:last-place', place);
  pushRecent(place);
  renderRecents();

  const cached = lsGet(cacheKey(place), null);
  if (cached && !force && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    state.data = cached; state.errors = {};
    renderAll();
    loadArchive(place, seq);
    return;
  }
  if (cached) { state.data = cached; state.errors = {}; renderAll(); } // rendu immédiat, refetch derrière
  document.body.classList.add('loading');
  setStatus('chargement…');
  loadArchive(place, seq);

  const u = urls(place);
  const [fc, env, ens, aq] = await Promise.allSettled([fetchJson(u.fc), fetchJson(u.env), fetchJson(u.ens), fetchJson(u.aq)]);
  if (seq !== loadSeq) return; // un autre lieu a été demandé entre-temps

  // ne pas écraser l'erreur archive posée par loadArchive (qui court en parallèle)
  state.errors = state.errors.archive ? { archive: state.errors.archive } : {};
  const data = { fetchedAt: Date.now() };
  const keep = (name, res) => { if (res.status === 'fulfilled') data[name] = res.value; else state.errors[name] = res.reason.message; };
  keep('fc', fc); keep('env', env); keep('ens', ens); keep('aq', aq);

  if (data.fc || data.env || data.ens || data.aq) {
    // fusion des morceaux du cache pour les appels qui ont échoué, SANS rajeunir le timestamp
    if (cached && (!data.fc || !data.env || !data.ens || !data.aq)) {
      for (const k of ['fc', 'env', 'ens', 'aq']) data[k] = data[k] || cached[k];
      data.fetchedAt = cached.fetchedAt;
    }
    state.data = data;
    lsSet(cacheKey(place), data);
  }
  document.body.classList.remove('loading');
  renderAll();
}

/** Archive (12 mois + normales) : chargée en parallèle, re-rend calendrier/tendances seulement. */
async function loadArchive(place, seq) {
  const todayIso = new Date().toISOString().slice(0, 10);
  const cachedH = lsGet(histKey(place), null);
  const cachedN = lsGet(normKey(place), null);
  const arch = { hist: null, normals: null };
  if (cachedH && Date.now() - cachedH.fetchedAt < HIST_TTL_MS) arch.hist = cachedH.hist;
  if (cachedN && Date.now() - cachedN.fetchedAt < NORM_TTL_MS) arch.normals = cachedN.normals;
  if (arch.hist && arch.normals) {
    if (seq === loadSeq) { state.archive = arch; renderArchiveSections(); }
    return;
  }
  const u = archiveUrls(place, todayIso);
  const jobs = [
    arch.hist ? null : fetchJson(u.hist).then(j => { arch.hist = j.daily; lsSet(histKey(place), { fetchedAt: Date.now(), hist: j.daily }); }),
    arch.normals ? null : fetchJson(u.normals).then(j => { arch.normals = j.daily; lsSet(normKey(place), { fetchedAt: Date.now(), normals: j.daily }); }),
  ].filter(Boolean);
  const results = await Promise.allSettled(jobs);
  if (seq !== loadSeq) return;
  state.archive = arch;
  const failed = results.filter(r => r.status === 'rejected');
  if (failed.length) state.errors.archive = failed[0].reason.message;
  renderArchiveSections();
}

/* ---------- recherche de lieu ---------- */

let searchTimer = null;
async function searchNow(q, selectFirst = false) {
  try {
    const j = await fetchJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=fr&format=json`);
    if ($('#place-input').value.trim() !== q) return; // réponse croisée : on jette
    const results = j.results || [];
    if (selectFirst && results.length) {
      const r = results[0];
      selectPlace({ name: r.name, admin1: r.admin1 || '', country: r.country || '', lat: r.latitude, lon: r.longitude });
      return;
    }
    renderSuggestions(results);
  } catch { renderSuggestions([]); }
}
function onSearchInput() {
  clearTimeout(searchTimer);
  const q = $('#place-input').value.trim();
  if (q.length < 2) { $('#suggestions').replaceChildren(); return; }
  searchTimer = setTimeout(() => searchNow(q), 300);
}
function renderSuggestions(results) {
  const ul = $('#suggestions');
  ul.replaceChildren(...results.map(r => {
    const p = { name: r.name, admin1: r.admin1 || '', country: r.country || '', lat: r.latitude, lon: r.longitude };
    const b = el('button', { type: 'button', onclick: () => selectPlace(p) });
    b.append(el('strong', { text: p.name }), ' ');
    b.append(el('span', { class: 'muted', text: [p.admin1, p.country].filter(Boolean).join(', ') }));
    return el('li', {}, b);
  }));
}
function selectPlace(p) {
  clearTimeout(searchTimer);
  $('#suggestions').replaceChildren();
  $('#place-input').value = '';
  loadPlace(p);
}
function renderRecents() {
  const rec = lsGet('meteo:recents', []);
  $('#recents').replaceChildren(...rec.map(p =>
    el('button', { type: 'button', text: p.name, title: placeLabel(p), onclick: () => loadPlace(p) })));
}

/* ---------- statut + signaux ---------- */

function setStatus(extra) {
  const line = $('#status-line');
  line.replaceChildren();
  if (!state.place) return;
  line.append(placeLabel(state.place));
  if (state.data && state.data.fetchedAt) {
    const dt = new Date(state.data.fetchedAt);
    const t = dt.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    // si les données datent d'un autre jour, le dire clairement
    const sameDay = dt.toDateString() === new Date().toDateString();
    line.append(sameDay ? ` · actualisé à ${t}` : ` · ⚠ données du ${dt.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} ${t}`);
  }
  if (extra) line.append(` · ${extra}`);
  if (CTX && CTX.note) line.append(' · ', el('span', { class: 'muted', text: CTX.note }));
  for (const [k, msg] of Object.entries(state.errors)) {
    const what = { fc: 'prévisions', env: 'conditions', ens: 'ensemble', aq: 'air/pollens', archive: 'historique' }[k] || k;
    line.append(' · ', el('span', { class: 'err', text: `${what} : ${msg}` }));
  }
}

/** Orage le plus « vu » sur la fenêtre (même sélection pour hero et signaux). */
function pickStorm(points, hours = 48) {
  const todayIso = nowIsoLocal().slice(0, 10);
  let storm = null;
  for (const p of points.slice(0, hours)) {
    if (!p.stormModels.length) continue;
    if (!storm || p.stormModels.length > storm.n) {
      storm = {
        n: p.stormModels.length, total: p.nModels,
        when: `${relDayLabel(p.time.slice(0, 10), todayIso)} ${momentLabel(parseInt(p.time.slice(11, 13), 10))}`,
      };
    }
  }
  return storm;
}

function renderSignals() {
  const box = $('#signals');
  box.replaceChildren();
  if (!state.data || !state.data.fc) return;
  const now = nowIsoLocal();
  const d0 = computeDayConsensus(now.slice(0, 10));
  const pts = hourlyWindow().points;
  // pluie 24 h et orage 48 h depuis le consensus horaire
  let rain24 = null;
  const p24 = pts.slice(0, 24).map(p => p.precip).filter(isNum);
  if (p24.length) rain24 = p24.reduce((a, b) => a + b, 0);
  const storm = pickStorm(pts, 48);
  const envH = state.data.env && state.data.env.hourly;
  let gustMax = null;
  if (envH && envH.wind_gusts_10m) {
    const i0 = envH.time.findIndex(t => t >= now.slice(0, 13));
    const g = envH.wind_gusts_10m.slice(Math.max(0, i0), Math.max(0, i0) + 24).filter(isNum);
    if (g.length) gustMax = Math.max(...g);
  }
  const uvMax = state.data.env && state.data.env.daily && isNum(state.data.env.daily.uv_index_max[0])
    ? state.data.env.daily.uv_index_max[0] : null;

  const signals = computeSignals({ tmax: d0 ? d0.tmax : null, gustMax, rain24, uvMax, storm });
  for (const s of signals.slice(0, 2)) {
    box.append(el('div', { class: `signal ${s.level}` },
      el('span', { text: s.icon }), el('span', { text: s.text }),
      el('span', { class: 'tag', text: 'signal calculé depuis les modèles - pas une vigilance officielle' })));
  }
}

/* ---------- consensus quotidien (partagé strip / semaine / calendrier / signaux) ---------- */

function addDaysIso(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function computeDayConsensus(iso) {
  const fc = state.data && state.data.fc;
  if (!fc) return null;
  const daily = extractDaily(fc.daily);
  const d = daily.times.indexOf(iso);
  if (d < 0) return null;
  const todayIso = nowIsoLocal().slice(0, 10);
  const dayDiff = Math.max(0, Math.round((Date.parse(iso) - Date.parse(todayIso)) / 86400000));
  const weights = weightsForDay(dayDiff, CTX);
  const perModelDaily = {};
  for (const m of MODELS) {
    const s = daily.perModel[m];
    if (!s) continue;
    perModelDaily[m] = {
      tmax: s.tmax[d], tmin: s.tmin[d], psum: s.psum[d], probMax: s.probMax[d],
      code: s.code[d], windMax: s.windMax[d], storm: isNum(s.code[d]) && s.code[d] >= 95,
    };
  }
  const rel = reliability(perModelDaily, weights);
  const pairs = k => MODELS.map(m => ({ v: perModelDaily[m] ? perModelDaily[m][k] : null, w: weights[m] }));
  const cp = consensusPoint(Object.fromEntries(MODELS.map(m => [m, perModelDaily[m] ? {
    t: perModelDaily[m].tmax, precip: perModelDaily[m].psum, prob: perModelDaily[m].probMax,
    code: perModelDaily[m].code, wind: perModelDaily[m].windMax,
  } : null]).filter(([, v]) => v)), weights);
  const availN = MODELS.filter(m => perModelDaily[m] && (isNum(perModelDaily[m].tmax) || isNum(perModelDaily[m].psum))).length;
  return {
    iso: daily.times[d],
    tmax: weightedMean(pairs('tmax')), tmin: weightedMean(pairs('tmin')),
    psum: weightedMean(pairs('psum')), prob: weightedMean(pairs('probMax')),
    wind: weightedMean(pairs('windMax')),
    psRange: minMax(MODELS.map(m => perModelDaily[m] ? perModelDaily[m].psum : null)),
    code: cp.code, rel, availN,
    stormModels: MODELS.filter(m => perModelDaily[m] && perModelDaily[m].storm),
    perModelDaily, weights,
  };
}

/* ---------- hero ---------- */

function renderHero() {
  const box = $('#hero');
  box.replaceChildren();
  const env = state.data && state.data.env;
  const cur = env && env.current;
  if (!cur) { box.append(el('span', { class: 'muted', text: 'Conditions actuelles indisponibles.' })); return; }
  const info = wmoInfo(cur.weather_code);
  const d0 = computeDayConsensus(nowIsoLocal().slice(0, 10));
  const pts = hourlyWindow().points;
  const storm = pickStorm(pts, 24); // même sélection que le bandeau signaux (cohérence)
  const aqCur = state.data.aq && state.data.aq.current;
  const aqInfo = aqCur ? eaqiInfo(aqCur.european_aqi) : null;
  const vis = visibilityInfo(cur.visibility);
  const main = el('div', { class: 'main' },
    el('span', { class: 'emoji', text: info.emoji, role: 'img', 'aria-label': info.label }),
    el('span', { class: 'big' }, `${Math.round(cur.temperature_2m)}`, el('sup', { text: '°C' })),
    el('div', {},
      el('div', { class: 'cond', text: info.label[0].toUpperCase() + info.label.slice(1) }),
      el('div', { class: 'feels', text: `Ressenti ${fmt(cur.apparent_temperature, 0, '°')}` }),
    ),
  );
  const phrase = el('p', { class: 'phrase', text: heroPhrase({ label: info.label, tmax: d0 ? d0.tmax : null, storm }) });
  const metrics = el('div', { class: 'metrics' });
  const metric = (k, v, dotColor) => {
    const val = el('span', { class: 'v' });
    if (dotColor) val.append(el('span', { class: 'dot', style: `background:${dotColor}` }));
    val.append(v);
    metrics.append(el('div', { class: 'metric' }, el('div', { class: 'k', text: k }), val));
  };
  if (aqInfo) metric('Qualité de l’air', `${Math.round(aqCur.european_aqi)} ${aqInfo.label}`, `var(--sc-${aqInfo.band || 1})`);
  metric('Vent', `${fmt(cur.wind_speed_10m, 0, ' km/h')} ${windCardinal(cur.wind_direction_10m)}`);
  metric('Humidité', fmt(cur.relative_humidity_2m, 0, ' %'));
  if (vis) metric('Visibilité', `${vis.km.toFixed(0)} km`);
  metric('Pression', fmt(cur.pressure_msl, 0, ' hPa'));
  metric('Point de rosée', fmt(cur.dew_point_2m, 0, '°'));
  if (isNum(cur.uv_index)) metric('UV', `${cur.uv_index.toFixed(0)}`);
  box.append(main, phrase, metrics);
}

/* ---------- barre de jours ---------- */

function selectDay(iso) {
  state.view.selDay = iso;
  renderDayStrip();
  renderHourly();
}

function renderDayStrip() {
  const strip = $('#daystrip');
  strip.replaceChildren();
  if (!state.data || !state.data.fc) return;
  const todayIso = nowIsoLocal().slice(0, 10);
  if (!state.view.selDay) state.view.selDay = todayIso;
  const sel = state.view.selDay;
  const isos = state.data.fc.daily.time.filter(iso => iso >= addDaysIso(todayIso, -1) && iso <= addDaysIso(todayIso, 6));
  for (const iso of isos) {
    const c = computeDayConsensus(iso);
    if (!c) continue;
    const info = wmoInfo(c.code);
    const dn = iso < todayIso ? 'Hier' : iso === todayIso ? 'Aujourd’hui' : dayName(iso, { weekday: 'short', day: 'numeric' });
    const card = el('button', {
      class: `dcard${iso === todayIso ? ' today' : ''}${iso < todayIso ? ' past' : ''}${iso === sel ? ' sel' : ''}`,
      type: 'button', 'aria-pressed': String(iso === sel),
      'aria-label': `${dayName(iso)} : ${info.label}, ${fmt(c.tmax, 0, '°')} / ${fmt(c.tmin, 0, '°')}, accord ${c.rel.label}`,
      onclick: () => selectDay(iso),
    },
      el('div', { class: 'dn', text: dn }),
      el('div', { class: 'ic', text: info.emoji, title: info.label }),
      el('div', { class: 'tt' }, `${fmt(c.tmax, 0, '°')} `, el('small', { text: fmt(c.tmin, 0, '°') })),
      el('div', {}, el('span', { class: `rel ${c.rel.level}`, title: `modèles : ${c.rel.label}` })),
    );
    strip.append(card);
  }
  // J+7 -> J+14 : ensemble (médiane + % de scénarios), sélectionnable avec avertissement
  const ens = state.data.ens && state.data.ens.daily;
  if (!ens) return;
  const tmax = extractEnsemble(ens, 'temperature_2m_max');
  const prec = extractEnsemble(ens, 'precipitation_sum');
  for (let i = 7; i < Math.min(15, tmax.times.length); i++) {
    const t = ensembleStats(tmax.byDay[i]);
    const pw = wetFraction(prec.byDay[i]);
    if (!t && pw === null) continue;
    const iso = tmax.times[i];
    const card = el('button', {
      class: `dcard ens${iso === sel ? ' sel' : ''}`, type: 'button', 'aria-pressed': String(iso === sel),
      'aria-label': `${dayName(iso)} : ensemble, médiane ${t ? Math.round(t.median) + '°' : '?'}, ${pw !== null ? Math.round(pw * 100) + ' % de scénarios pluvieux' : ''}`,
      onclick: () => selectDay(iso),
      title: 'Horizon ensemble : médiane des 51 scénarios, pas une prévision précise',
    },
      el('div', { class: 'dn', text: dayName(iso, { weekday: 'short', day: 'numeric' }) }),
      el('div', { class: 'ic', text: t ? `${Math.round(t.median)}°` : '–' }),
      el('div', { class: 'pw', text: pw !== null ? `💧 ${Math.round(pw * 100)} %` : '' }),
      el('div', { class: 'muted', style: 'font-size:.62rem', text: 'ensemble' }),
    );
    strip.append(card);
  }
}

/* ---------- 48 h : fenêtre + variables ---------- */

function hourlyWindow() {
  const fc = state.data && state.data.fc;
  if (!fc || !fc.hourly) return { points: [], curTime: nowIsoLocal() }; // fc en panne : les sections dégradent
  const { times, perModel } = extractHourly(fc.hourly);
  let start = 0;
  const curTime = nowIsoLocal();
  const cutoff = curTime.slice(0, 13);
  const idx = times.findIndex(t => t.slice(0, 13) >= cutoff);
  if (idx > 0) start = idx - 1;
  const end = Math.min(start + 48, times.length);
  const points = [];
  for (let i = start; i < end; i++) {
    const pm = {};
    for (const m of MODELS) {
      if (!perModel[m]) continue;
      pm[m] = { t: perModel[m].t[i], precip: perModel[m].precip[i], prob: perModel[m].prob[i], code: perModel[m].code[i], wind: perModel[m].wind[i] };
    }
    points.push({ time: times[i], ...consensusPoint(pm, CTX ? CTX.wShort : W_SHORT) });
  }
  return { points, curTime };
}

/** Fenêtre d'une journée sélectionnée (00 h -> 23 h), pondérée selon son horizon. */
function dayWindow(dayIso, dayDiff) {
  const fc = state.data && state.data.fc;
  if (!fc || !fc.hourly) return { points: [], curTime: nowIsoLocal() };
  const { times, perModel } = extractHourly(fc.hourly);
  const weights = weightsForDay(Math.max(0, dayDiff || 0), CTX);
  const points = [];
  for (let i = 0; i < times.length; i++) {
    if (times[i].slice(0, 10) !== dayIso) continue;
    const pm = {};
    for (const m of MODELS) {
      if (!perModel[m]) continue;
      pm[m] = { t: perModel[m].t[i], precip: perModel[m].precip[i], prob: perModel[m].prob[i], code: perModel[m].code[i], wind: perModel[m].wind[i] };
    }
    points.push({ time: times[i], ...consensusPoint(pm, weights) });
  }
  return { points, curTime: nowIsoLocal() };
}

/** Aligne une série horaire de l'appel env (ou aq) sur les timestamps des points. */
function alignSeries(hourlyBlock, varName, points) {
  if (!hourlyBlock || !hourlyBlock[varName]) return points.map(() => null);
  const map = new Map(hourlyBlock.time.map((t, i) => [t, hourlyBlock[varName][i]]));
  return points.map(p => { const v = map.get(p.time); return isNum(v) ? v : null; });
}

const HOURLY_VARS_UI = [
  { key: 'temperature', label: 'Vue d’ensemble', short: 'température', unit: '°', kind: 'line', color: 'var(--c-temp-bright)', decimals: 1 },
  { key: 'precip', label: 'Précipitations', short: 'pluie', unit: ' mm', kind: 'bars', color: 'var(--c-precip)', decimals: 1 },
  { key: 'wind', label: 'Vent', short: 'vent', unit: ' km/h', kind: 'line', color: 'var(--c-temp-bright)', decimals: 0 },
  { key: 'aqi', label: 'Qualité de l’air', short: 'EAQI', unit: '', kind: 'line', color: 'var(--c-precip-soft)', decimals: 0 },
  { key: 'humidity', label: 'Humidité', short: 'humidité', unit: ' %', kind: 'line', color: 'var(--c-precip-soft)', decimals: 0, max: 100 },
  { key: 'cloud', label: 'Couverture nuageuse', short: 'nuages', unit: ' %', kind: 'line', color: 'var(--c-precip-soft)', decimals: 0, max: 100 },
  { key: 'pressure', label: 'Pression', short: 'pression', unit: ' hPa', kind: 'line', color: 'var(--c-temp-bright)', decimals: 0 },
  { key: 'uv', label: 'UV', short: 'UV', unit: '', kind: 'line', color: 'var(--c-temp-bright)', decimals: 1 },
];

function hourlySeries(key, points) {
  const env = state.data.env && state.data.env.hourly;
  const aq = state.data.aq && state.data.aq.hourly;
  switch (key) {
    case 'temperature': return { values: points.map(p => p.t), band: points.map(p => p.tBand) };
    case 'precip': return { values: points.map(p => p.precip), prob: points.map(p => p.prob) };
    case 'wind': return { values: points.map(p => p.wind), gusts: alignSeries(env, 'wind_gusts_10m', points) };
    case 'humidity': return { values: alignSeries(env, 'relative_humidity_2m', points) };
    case 'pressure': return { values: alignSeries(env, 'pressure_msl', points) };
    case 'uv': return { values: alignSeries(env, 'uv_index', points) };
    case 'cloud': return { values: alignSeries(env, 'cloud_cover', points) };
    case 'aqi': return { values: alignSeries(aq, 'european_aqi', points) };
    default: return { values: points.map(() => null) };
  }
}

function renderHourlyPills() {
  const box = $('#hourly-pills');
  box.replaceChildren(...HOURLY_VARS_UI.map(v =>
    el('button', {
      type: 'button', 'aria-pressed': String(state.view.hourlyVar === v.key), text: v.label,
      onclick: () => {
        state.view.hourlyVar = v.key;
        renderHourly();
        const b = $('#hourly-pills button[aria-pressed="true"]');
        if (b) b.focus(); // le re-rendu détruit le bouton focalisé
      },
    })));
}

function renderHourly() {
  renderHourlyPills();
  $('#hourly-sub').textContent = CTX && !CTX.inAROME
    ? 'Consensus de 4 modèles globaux, ECMWF en tête (lieu hors zone haute résolution). La bande = désaccord entre modèles.'
    : 'Consensus de 4 modèles, pondéré haute-résolution (AROME > ICON > ECMWF > GFS). La bande = désaccord entre modèles.';
  const body = $('#hourly-body');
  body.replaceChildren();
  if (!state.data || !state.data.fc) {
    body.append(el('p', { class: 'err-card', text: 'Prévisions indisponibles pour ce lieu.' }));
    return;
  }
  const todayIso = nowIsoLocal().slice(0, 10);
  if (!state.view.selDay) state.view.selDay = todayIso;
  const selDay = state.view.selDay;
  const dayDiff = Math.round((Date.parse(selDay) - Date.parse(todayIso)) / 86400000);
  const { points, curTime } = dayWindow(selDay, dayDiff);
  if (!points.length) { body.append(el('p', { class: 'err-card', text: 'Pas de données horaires pour cette journée.' })); return; }
  const vd = HOURLY_VARS_UI.find(v => v.key === state.view.hourlyVar) || HOURLY_VARS_UI[0];
  const feelsOn = state.view.feels && vd.key === 'temperature';
  let serie = hourlySeries(vd.key, points);
  if (feelsOn) serie = { values: alignSeries(state.data.env && state.data.env.hourly, 'apparent_temperature', points) };
  if (!serie.values.some(isNum)) {
    body.append(el('p', { class: 'err-card', text: `« ${vd.label} » indisponible pour cette journée.` }));
    return;
  }

  // en-tête : jour sélectionné + toggle ressenti (vue température uniquement)
  const dayTitle = dayDiff === 0 ? 'aujourd’hui' : dayDiff === -1 ? 'hier'
    : dayName(selDay, { weekday: 'long', day: 'numeric', month: 'long' });
  const head = el('div', { class: 'ov-head' },
    el('h3', { text: `${vd.key === 'temperature' ? 'Vue d’ensemble' : vd.label} · ${dayTitle}` }));
  if (vd.key === 'temperature') {
    const cb = el('input', { type: 'checkbox' });
    cb.checked = state.view.feels;
    cb.addEventListener('change', () => { state.view.feels = cb.checked; renderHourly(); });
    head.append(el('label', { class: 'toggle' }, cb, 'Ressenti'));
  }
  body.append(head);
  if (dayDiff >= 7) body.append(el('p', { class: 'ov-warn', text: `⚠ J+${dayDiff} : à cet horizon, l’heure par heure n’est pas fiable - fiez-vous à la section « Tendance » (ensemble).` }));
  if (dayDiff === -1) body.append(el('p', { class: 'ov-warn', text: 'Hier : reconstruction des modèles, pas un relevé de station.' }));

  const HW = 34, PADL = 40, PADR = 12;
  const W = PADL + points.length * HW + PADR;
  const ICONS_H = 44, PLOT_H = 170, XAXIS_H = 40, PROB_H = 30;
  const H = ICONS_H + PLOT_H + XAXIS_H + PROB_H;
  const x = i => PADL + i * HW + HW / 2;

  // échelle Y
  const allVals = serie.values.filter(isNum)
    .concat(vd.key === 'temperature' ? points.flatMap(p => p.tBand ? [p.tBand.min, p.tBand.max] : []) : [])
    .concat(vd.key === 'wind' ? (serie.gusts || []).filter(isNum) : []);
  let vMin = Math.min(...allVals), vMax = Math.max(...allVals);
  if (vd.kind === 'bars') { vMin = 0; vMax = Math.max(1, Math.ceil(vMax)); }
  else {
    const pad = Math.max((vMax - vMin) * 0.15, vd.key === 'pressure' ? 1 : 0.5);
    vMin = vd.max === 100 ? 0 : Math.floor(vMin - pad);
    vMax = vd.max === 100 ? 100 : Math.ceil(vMax + pad);
  }
  const yV = v => ICONS_H + 8 + (PLOT_H - 16) * (1 - (v - vMin) / Math.max(1e-9, vMax - vMin));

  const svg = svgEl('svg', { width: W, height: H, role: 'img', 'aria-label': `${vd.label} sur 48 heures` });

  // nuits ombrées
  svg.append(...nightRects(points, x, ICONS_H, PLOT_H));

  // grille + labels Y
  const stepCount = 4;
  for (let s = 0; s <= stepCount; s++) {
    const v = vMin + (vMax - vMin) * s / stepCount;
    svg.append(svgEl('line', { x1: PADL - 4, x2: W - PADR, y1: yV(v), y2: yV(v), stroke: 'var(--grid)', 'stroke-width': 1 }));
    svg.append(svgEl('text', { x: PADL - 8, y: yV(v) + 3, 'text-anchor': 'end', 'font-size': 10, fill: 'var(--muted)', text: `${Math.round(v)}${vd.unit.trim() === '°' ? '°' : ''}` }));
  }

  // rangée d'icônes (consensus) toutes les 2 h
  points.forEach((p, i) => {
    const h = parseInt(p.time.slice(11, 13), 10);
    if (h % 2 !== 0) return;
    svg.append(svgEl('text', { x: x(i), y: 18, 'text-anchor': 'middle', 'font-size': 13, text: wmoInfo(p.code).emoji }));
    if (isNum(p.t)) svg.append(svgEl('text', { x: x(i), y: 34, 'text-anchor': 'middle', 'font-size': 10, fill: 'var(--ink-2)', text: `${Math.round(p.t)}°` }));
  });

  // séries
  if (vd.kind === 'bars') {
    points.forEach((p, i) => {
      const v = serie.values[i];
      if (serie.prob && isNum(serie.prob[i]) && serie.prob[i] >= 40) {
        svg.append(svgEl('rect', { x: x(i) - HW / 2 + 1, y: ICONS_H + 8, width: HW - 2, height: yV(vMin) - ICONS_H - 8, fill: 'var(--c-precip)', opacity: '0.10' }));
      }
      if (isNum(v) && v > 0.05) {
        const hgt = Math.max(2, yV(vMin) - yV(Math.min(v, vMax)));
        const bw = Math.min(18, HW - 10);
        svg.append(svgEl('path', { d: roundedTopBar(x(i) - bw / 2, yV(vMin) - hgt, bw, hgt, 3), fill: vd.color }));
      }
    });
  } else {
    if (vd.key === 'temperature' && !feelsOn) {
      const withBand = points.map((p, i) => ({ i, b: p.tBand })).filter(o => o.b);
      if (withBand.length > 1) {
        const d = 'M' + withBand.map(o => `${x(o.i)},${yV(o.b.max)}`).join(' L')
          + ' L' + withBand.slice().reverse().map(o => `${x(o.i)},${yV(o.b.min)}`).join(' L') + ' Z';
        svg.append(svgEl('path', { d, fill: 'var(--c-temp)', opacity: '0.2' }));
      }
    }
    if (vd.key === 'wind' && serie.gusts) {
      const wg = serie.gusts.map((g, i) => ({ i, g })).filter(o => isNum(o.g));
      if (wg.length > 1) svg.append(svgEl('polyline', {
        points: wg.map(o => `${x(o.i)},${yV(o.g)}`).join(' '),
        fill: 'none', stroke: vd.color, 'stroke-width': 1, opacity: '0.6',
      }));
    }
    const withV = serie.values.map((v, i) => ({ i, v })).filter(o => isNum(o.v));
    if (withV.length > 1) {
      // aire douce sous la courbe + ligne
      const area = 'M' + withV.map(o => `${x(o.i)},${yV(o.v)}`).join(' L')
        + ` L${x(withV[withV.length - 1].i)},${yV(vMin)} L${x(withV[0].i)},${yV(vMin)} Z`;
      svg.append(svgEl('path', { d: area, fill: vd.color, opacity: '0.10' }));
      svg.append(svgEl('polyline', {
        points: withV.map(o => `${x(o.i)},${yV(o.v)}`).join(' '),
        fill: 'none', stroke: vd.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      }));
      const last = withV[withV.length - 1];
      svg.append(svgEl('circle', { cx: x(last.i), cy: yV(last.v), r: 4, fill: vd.color, stroke: 'var(--surface)', 'stroke-width': 2 }));
      svg.append(svgEl('text', { x: x(last.i) - 6, y: yV(last.v) - 8, 'text-anchor': 'end', 'font-size': 11, 'font-weight': 600, fill: 'var(--ink)', text: fmt(last.v, 0, vd.unit) }));
    }
  }

  // orage vu par >= 1 modèle
  points.forEach((p, i) => {
    if (p.stormModels.length) svg.append(svgEl('text', { x: x(i), y: ICONS_H + 2, 'text-anchor': 'middle', 'font-size': 11, text: '⚡' }));
  });

  // axe X + frontières de jours + lever/coucher
  const gX = svgEl('g', { transform: `translate(0,${ICONS_H + PLOT_H})` });
  points.forEach((p, i) => {
    const h = parseInt(p.time.slice(11, 13), 10);
    if (h % 3 === 0) gX.append(svgEl('text', { x: x(i), y: 14, 'text-anchor': 'middle', 'font-size': 10, fill: 'var(--muted)', text: `${h}h` }));
    if (h === 0 && i > 0) {
      svg.append(svgEl('line', { x1: x(i) - HW / 2, x2: x(i) - HW / 2, y1: 0, y2: ICONS_H + PLOT_H, stroke: 'var(--axis)', 'stroke-width': 1 }));
      svg.append(svgEl('text', { x: x(i) - HW / 2 + 5, y: 12, 'font-size': 10, 'font-weight': 600, fill: 'var(--ink-2)', text: dayName(p.time.slice(0, 10), { weekday: 'long', day: 'numeric' }) }));
    }
  });
  // lever / coucher du soleil dans la fenêtre
  const sun = state.data.env && state.data.env.daily;
  if (sun && sun.sunrise) {
    const t0 = points[0].time, t1 = points[points.length - 1].time;
    const toX = t => {
      const j = points.findIndex(p => p.time >= t);
      return j < 0 ? null : x(Math.max(0, j));
    };
    for (let i = 0; i < sun.time.length; i++) {
      for (const [key, emoji] of [['sunrise', '🌅'], ['sunset', '🌇']]) {
        const t = sun[key] && sun[key][i];
        if (!t || t < t0 || t > t1) continue;
        const px = toX(t);
        if (px === null) continue;
        gX.append(svgEl('text', { x: px, y: 32, 'text-anchor': 'middle', 'font-size': 10, fill: 'var(--ink-2)', text: `${emoji} ${t.slice(11, 16)}` }));
      }
    }
  }
  svg.append(gX);

  // bandeau probabilité de pluie (segments de 3 h, style MSN)
  const gProb = svgEl('g', { transform: `translate(0,${ICONS_H + PLOT_H + XAXIS_H})` });
  for (let s = 0; s < points.length; s += 3) {
    const seg = points.slice(s, s + 3);
    const probs = seg.map(p => p.prob).filter(isNum);
    if (!probs.length) continue;
    const pmax = Math.max(...probs);
    const x0 = x(s) - HW / 2 + 2;
    const x1 = x(Math.min(points.length - 1, s + 2)) + HW / 2 - 2;
    const strong = pmax >= 30;
    gProb.append(svgEl('rect', { x: x0, y: 2, width: Math.max(8, x1 - x0), height: 20, rx: 10, fill: strong ? 'var(--c-precip)' : 'var(--surface-3)' }));
    gProb.append(svgEl('text', { x: (x0 + x1) / 2, y: 16, 'text-anchor': 'middle', 'font-size': 10, fill: strong ? '#fff' : 'var(--muted)', text: `💧 ${Math.round(pmax)} %` }));
  }
  svg.append(gProb);

  // repère maintenant
  const nowIdx = points.findIndex(p => p.time.slice(0, 13) === curTime.slice(0, 13));
  if (nowIdx >= 0) {
    svg.append(svgEl('line', { x1: x(nowIdx), x2: x(nowIdx), y1: 0, y2: ICONS_H + PLOT_H, stroke: 'var(--ink-2)', 'stroke-width': 1, opacity: '0.55' }));
    const firstBoundary = points.findIndex((p, i) => i > 0 && parseInt(p.time.slice(11, 13), 10) === 0);
    if (firstBoundary === -1 || Math.abs(nowIdx - firstBoundary) >= 4) {
      svg.append(svgEl('text', { x: x(nowIdx) + 4, y: 12, 'font-size': 9, fill: 'var(--ink-2)', text: 'maintenant' }));
    }
  }

  /* interaction : crosshair + tooltip */
  const wrap = el('div', { class: 'chart-wrap' });
  const scroll = el('div', { class: 'chart-scroll', tabindex: '0', 'aria-label': 'Graphique 48 h, utilisez les flèches pour parcourir' });
  const tip = el('div', { class: 'tooltip', role: 'status' });
  const cross = svgEl('line', { y1: 0, y2: ICONS_H + PLOT_H, stroke: 'var(--ink-2)', 'stroke-width': 1, opacity: 0, 'pointer-events': 'none' });
  svg.append(cross);
  let tipIdx = -1;
  function showTip(i, clientX) {
    const p = points[i];
    if (!p) return;
    tipIdx = i;
    cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('opacity', '0.5');
    const rows = [el('div', { class: 'tt-title', text: `${dayName(p.time.slice(0, 10))} ${p.time.slice(11, 16)}` })];
    const v = serie.values[i];
    rows.push(ttRow(feelsOn ? 'ressenti' : vd.short, fmt(v, vd.decimals, vd.unit), vd.color));
    if (vd.key === 'temperature' && !feelsOn && p.tBand) rows.push(ttRow('écart modèles', `${fmt(p.tBand.min, 1)}° à ${fmt(p.tBand.max, 1)}°`, null));
    if (vd.key === 'wind' && serie.gusts && isNum(serie.gusts[i])) rows.push(ttRow('rafales', fmt(serie.gusts[i], 0, ' km/h'), null));
    if (vd.key !== 'precip' && isNum(p.precip) && p.precip > 0.05) rows.push(ttRow('pluie', fmt(p.precip, 1, ' mm'), 'var(--c-precip)'));
    if (vd.key === 'precip') {
      if (p.pBand && p.pBand.max - p.pBand.min > 1) rows.push(ttRow('pluie min-max', `${fmt(p.pBand.min, 1)}–${fmt(p.pBand.max, 1)} mm`, null));
      rows.push(ttRow('probabilité', fmt(p.prob, 0, ' %'), null));
    }
    if (p.stormModels.length) rows.push(ttRow('⚡ orage vu par', p.stormModels.map(m => mlabel(m).split(' ')[0]).join(', '), null));
    tip.replaceChildren(...rows);
    tip.style.display = 'block';
    const r = wrap.getBoundingClientRect();
    let left = clientX - r.left + 14;
    if (left + 180 > r.width) left = clientX - r.left - 190;
    left = Math.min(Math.max(4, left), Math.max(4, r.width - 190));
    tip.style.left = `${left}px`;
    tip.style.top = `${ICONS_H + 8}px`;
  }
  function hideTip() { tip.style.display = 'none'; cross.setAttribute('opacity', '0'); tipIdx = -1; }
  const onPoint = ev => {
    const rect = svg.getBoundingClientRect();
    const i = Math.round((ev.clientX - rect.left - PADL - HW / 2) / HW);
    if (i >= 0 && i < points.length) showTip(i, ev.clientX); else hideTip();
  };
  svg.addEventListener('pointermove', onPoint);
  svg.addEventListener('pointerdown', onPoint);
  svg.addEventListener('pointerleave', ev => { if (ev.pointerType === 'mouse') hideTip(); });
  scroll.addEventListener('keydown', ev => {
    if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
    ev.preventDefault();
    const next = Math.min(points.length - 1, Math.max(0, (tipIdx < 0 ? 0 : tipIdx) + (ev.key === 'ArrowRight' ? 1 : -1)));
    scroll.scrollLeft = Math.max(0, x(next) - scroll.clientWidth / 2);
    const rect = svg.getBoundingClientRect();
    showTip(next, rect.left + x(next));
  });
  scroll.addEventListener('blur', hideTip);

  scroll.append(svg);
  wrap.append(scroll, tip);

  const legend = el('div', { class: 'legend' });
  if (vd.key === 'temperature' && feelsOn) {
    legend.append(el('span', { class: 'key' }, el('i', { class: 'line' }), 'ressenti (meilleur modèle)'));
  } else if (vd.key === 'temperature') {
    legend.append(
      el('span', { class: 'key' }, el('i', { class: 'line' }), 'température (consensus)'),
      el('span', { class: 'key' }, el('i', { class: 'band' }), 'écart entre modèles'),
    );
  } else if (vd.key === 'precip') {
    legend.append(
      el('span', { class: 'key' }, el('i', { class: 'bar' }), 'pluie (mm/h, consensus)'),
      el('span', { class: 'key' }, el('i', { class: 'wash' }), 'proba ≥ 40 %'),
    );
  } else if (vd.key === 'wind') {
    legend.append(
      el('span', { class: 'key' }, el('i', { class: 'line' }), 'vent (consensus 4 modèles)'),
      el('span', { class: 'key' }, el('i', { class: 'line', style: 'height:1px;opacity:.6' }), 'rafales (meilleur modèle)'),
    );
  } else {
    legend.append(el('span', { class: 'key', text: `${vd.label} : série du meilleur modèle disponible` }));
  }
  legend.append(el('span', { class: 'key', text: '⚡ orage vu par ≥ 1 modèle' }));

  const gustsAll = alignSeries(state.data.env && state.data.env.hourly, 'wind_gusts_10m', points);
  body.append(legend, wrap, hourlyTable(points, gustsAll));
  if (nowIdx > 3) scroll.scrollLeft = x(nowIdx) - 90;
}

function ttRow(label, value, color) {
  const k = el('span', { class: 'k' });
  if (color) k.append(el('i', { style: `background:${color}` }));
  k.append(label);
  return el('div', { class: 'row' }, k, el('span', { class: 'v', text: value }));
}

function roundedTopBar(x, y, w, h, r) {
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h} L${x},${y + r} Q${x},${y} ${x + r},${y} L${x + w - r},${y} Q${x + w},${y} ${x + w},${y + r} L${x + w},${y + h} Z`;
}

function nightRects(points, x, top, height) {
  const sun = state.data.env && state.data.env.daily;
  if (!sun || !sun.sunrise || !points.length) return [];
  const events = [];
  for (let i = 0; i < sun.time.length; i++) {
    if (sun.sunrise[i]) events.push({ t: sun.sunrise[i], type: 'rise' });
    if (sun.sunset[i]) events.push({ t: sun.sunset[i], type: 'set' });
  }
  events.sort((a, b) => a.t < b.t ? -1 : 1);
  const t0 = points[0].time, t1 = points[points.length - 1].time;
  const rects = [];
  let dark = null;
  const firstAfter = events.find(e => e.t > t0);
  if (!firstAfter || firstAfter.type === 'rise') dark = t0;
  for (const e of events) {
    if (e.t <= t0 || e.t > t1) continue;
    if (e.type === 'set' && dark === null) dark = e.t;
    if (e.type === 'rise' && dark !== null) { rects.push([dark, e.t]); dark = null; }
  }
  if (dark !== null) rects.push([dark, t1]);
  const toX = t => {
    const idx = points.findIndex(p => p.time >= t);
    return idx < 0 ? x(points.length - 1) : x(Math.max(0, idx));
  };
  return rects.map(([a, b]) => svgEl('rect', {
    x: toX(a), y: top, width: Math.max(0, toX(b) - toX(a)), height,
    fill: '#000', class: 'night', // opacité par thème dans style.css
  }));
}

function hourlyTable(points, gusts) {
  const det = el('details', { class: 'tablev' }, el('summary', { text: 'Voir en tableau' }));
  const tbl = el('table');
  tbl.append(el('tr', {},
    el('th', { text: 'Heure' }), el('th', { text: 'T° cons.' }), el('th', { text: 'T° min-max' }),
    el('th', { text: 'Pluie' }), el('th', { text: 'Proba' }), el('th', { text: 'Vent' }),
    el('th', { text: 'Rafales' }), el('th', { text: 'Orage' })));
  points.forEach((p, i) => {
    tbl.append(el('tr', {},
      el('td', { text: `${dayName(p.time.slice(0, 10), { weekday: 'short' })} ${p.time.slice(11, 16)}` }),
      el('td', { text: fmt(p.t, 1, '°') }),
      el('td', { text: p.tBand ? `${fmt(p.tBand.min, 1)}–${fmt(p.tBand.max, 1)}°` : '–' }),
      el('td', { text: fmt(p.precip, 1, ' mm') }),
      el('td', { text: fmt(p.prob, 0, ' %') }),
      el('td', { text: fmt(p.wind, 0, ' km/h') }),
      el('td', { text: gusts && isNum(gusts[i]) ? fmt(gusts[i], 0, ' km/h') : '–' }),
      el('td', { text: p.stormModels.length ? `${p.stormModels.length}/${p.nModels}` : '–' }),
    ));
  });
  det.append(el('div', { class: 'table-scroll' }, tbl));
  return det;
}

/* ---------- tuiles conditions ---------- */

function gaugeArc(frac, color, segments) {
  // demi-cercle 180° ; segments: [{to: 0..1, color}] optionnel (échelles sémantiques)
  const W = 150, H = 88, cx = W / 2, cy = H - 8, r = 60;
  const angle = f => Math.PI * (1 - f);
  const pt = f => [cx + r * Math.cos(angle(f)), cy - r * Math.sin(angle(f))];
  const arc = (f0, f1, col, width) => {
    const [x0, y0] = pt(f0), [x1, y1] = pt(f1);
    return svgEl('path', {
      d: `M${x0},${y0} A${r},${r} 0 0 1 ${x1},${y1}`,
      fill: 'none', stroke: col, 'stroke-width': width, 'stroke-linecap': 'round',
    });
  };
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, width: 150, height: 88, 'aria-hidden': 'true' });
  if (segments) {
    let from = 0;
    for (const s of segments) { svg.append(arc(from + 0.005, s.to - 0.005, s.color, 7)); from = s.to; }
  } else {
    svg.append(arc(0, 1, 'var(--surface-3)', 7));
    if (isNum(frac) && frac > 0) svg.append(arc(0, Math.max(0.02, Math.min(1, frac)), color, 7));
  }
  if (isNum(frac)) {
    const [mx, my] = pt(Math.max(0, Math.min(1, frac)));
    svg.append(svgEl('circle', { cx: mx, cy: my, r: 6, fill: color, stroke: 'var(--surface-2)', 'stroke-width': 3 }));
  }
  return svg;
}

function sparkline(values, color, w = 150, h = 44) {
  const xs = values.map((v, i) => ({ i, v })).filter(o => isNum(o.v));
  const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, width: w, height: h, 'aria-hidden': 'true' });
  if (xs.length < 2) return svg;
  const vMin = Math.min(...xs.map(o => o.v)), vMax = Math.max(...xs.map(o => o.v));
  const x = i => 4 + (w - 8) * i / (values.length - 1);
  const y = v => 6 + (h - 12) * (1 - (v - vMin) / Math.max(1e-9, vMax - vMin));
  svg.append(svgEl('polyline', {
    points: xs.map(o => `${x(o.i)},${y(o.v)}`).join(' '),
    fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
  }));
  svg.append(svgEl('circle', { cx: x(xs[0].i), cy: y(xs[0].v), r: 4, fill: color, stroke: 'var(--surface-2)', 'stroke-width': 2 }));
  return svg;
}

function compassSvg(deg, speed) {
  const W = 110, c = W / 2, r = 44;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${W}`, width: 110, height: 110, 'aria-hidden': 'true' });
  svg.append(svgEl('circle', { cx: c, cy: c, r, fill: 'none', stroke: 'var(--surface-3)', 'stroke-width': 2 }));
  const dirs = [['N', 0], ['E', 90], ['S', 180], ['O', 270]];
  for (const [lbl, a] of dirs) {
    const rad = (a - 90) * Math.PI / 180;
    svg.append(svgEl('text', {
      x: c + (r - 11) * Math.cos(rad), y: c + (r - 11) * Math.sin(rad) + 3,
      'text-anchor': 'middle', 'font-size': 10, fill: 'var(--muted)', text: lbl,
    }));
  }
  if (isNum(deg)) {
    // flèche pointant vers OÙ VA le vent (direction API = d'où il vient)
    const a = (deg + 180 - 90) * Math.PI / 180;
    const x1 = c - 26 * Math.cos(a), y1 = c - 26 * Math.sin(a);
    const x2 = c + 26 * Math.cos(a), y2 = c + 26 * Math.sin(a);
    svg.append(svgEl('line', { x1, y1, x2, y2, stroke: 'var(--c-temp-bright)', 'stroke-width': 2.5, 'stroke-linecap': 'round' }));
    const ah = 7, aa = a;
    svg.append(svgEl('path', {
      d: `M${x2},${y2} L${x2 - ah * Math.cos(aa - 0.45)},${y2 - ah * Math.sin(aa - 0.45)} L${x2 - ah * Math.cos(aa + 0.45)},${y2 - ah * Math.sin(aa + 0.45)} Z`,
      fill: 'var(--c-temp-bright)',
    }));
  }
  if (isNum(speed)) svg.append(svgEl('text', { x: c, y: c + 4, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 650, fill: 'var(--ink)', text: Math.round(speed) }));
  return svg;
}

function tile(title, vizNode, bigText, lvlText, descText) {
  const t = el('div', { class: 'tile' }, el('h3', { text: title }));
  if (vizNode) t.append(el('div', { class: 'viz' }, vizNode));
  if (bigText) t.append(el('div', { class: 'bigv' }, ...bigText));
  if (lvlText) t.append(el('div', { class: 'lvl', text: lvlText }));
  if (descText) t.append(el('div', { class: 'desc', text: descText }));
  return t;
}

function renderTiles() {
  const box = $('#tiles');
  box.replaceChildren();
  const env = state.data && state.data.env;
  if (!env || !env.current) { box.append(el('p', { class: 'err-card', text: 'Conditions indisponibles.' })); return; }
  const cur = env.current;
  $('#tiles-sub').textContent = `À ${nowIsoLocal().slice(11, 16)} · consensus + observations modèles`;
  const { points } = hourlyWindow();
  const p24 = points.slice(0, 24);
  const envH = env.hourly;
  const nowH = nowIsoLocal().slice(0, 13);
  const iEnv = envH ? Math.max(0, envH.time.findIndex(t => t.slice(0, 13) >= nowH)) : 0;
  const env24 = key => envH && envH[key] ? envH[key].slice(iEnv, iEnv + 24) : [];

  /* Température */
  {
    const temps = p24.map(p => p.t);
    const withT = temps.map((v, i) => ({ v, i })).filter(o => isNum(o.v));
    let desc = '';
    if (withT.length) {
      const min = withT.reduce((a, b) => b.v < a.v ? b : a);
      desc = `Minimum de ${Math.round(min.v)}° vers ${p24[min.i].time.slice(11, 16)}.`;
    }
    box.append(tile('Température', sparkline(temps, 'var(--c-temp-bright)'),
      [`${Math.round(cur.temperature_2m)}°`], null, `Prochaines 24 h. ${desc}`));
  }
  /* Ressentie */
  {
    const app = env24('apparent_temperature');
    const diff = cur.apparent_temperature - cur.temperature_2m;
    const why = diff >= 1.5 ? 'supérieure à la température réelle (humidité / soleil)' :
      diff <= -1.5 ? 'inférieure à la température réelle (vent)' : 'proche de la température réelle';
    box.append(tile('Ressentie', sparkline(app, 'var(--c-temp-bright)'),
      [`${Math.round(cur.apparent_temperature)}°`], null, `Température ressentie ${why}.`));
  }
  /* Couverture nuageuse */
  {
    const cc = cur.cloud_cover;
    const label = !isNum(cc) ? '?' : cc < 20 ? 'Ensoleillé' : cc < 45 ? 'Peu nuageux' : cc < 80 ? 'Nuageux' : 'Couvert';
    box.append(tile('Couverture nuageuse', gaugeArc(isNum(cc) ? cc / 100 : null, 'var(--c-precip-soft)'),
      [`${fmt(cc, 0, ' %')}`], label, 'Part du ciel couverte par les nuages en ce moment.'));
  }
  /* Précipitations 24 h */
  {
    const sum = p24.map(p => p.precip).filter(isNum).reduce((a, b) => a + b, 0);
    const probMax = Math.max(0, ...p24.map(p => p.prob).filter(isNum));
    const desc = sum < 0.1 ? 'Pas de précipitations attendues dans les prochaines 24 h.'
      : `Cumul consensus sur 24 h · probabilité max ${Math.round(probMax)} %.`;
    box.append(tile('Précipitations', gaugeArc(Math.min(1, sum / 20), 'var(--c-precip)'),
      [`${sum < 0.1 ? '0' : sum.toFixed(1)}`, el('small', { text: ' mm / 24 h' })], null, desc));
  }
  /* Vent */
  {
    const bf = beaufort(cur.wind_speed_10m);
    box.append(tile('Vent', compassSvg(cur.wind_direction_10m, cur.wind_speed_10m),
      null, bf ? `Force ${bf.force} (${bf.label})` : null,
      `De ${windCardinal(cur.wind_direction_10m)} (${fmt(cur.wind_direction_10m, 0, '°')}) · ${fmt(cur.wind_speed_10m, 0, ' km/h')}, rafales ${fmt(cur.wind_gusts_10m, 0, ' km/h')}.`));
  }
  /* Humidité */
  {
    const hum = env24('relative_humidity_2m');
    const bars = svgEl('svg', { viewBox: '0 0 150 44', width: 150, height: 44, 'aria-hidden': 'true' });
    for (let i = 0; i < 8; i++) {
      const v = hum[i * 3];
      if (!isNum(v)) continue;
      const h = 36 * v / 100;
      bars.append(svgEl('rect', { x: 6 + i * 18, y: 40 - h, width: 10, height: h, rx: 2, fill: 'var(--c-precip-soft)' }));
    }
    const rh = cur.relative_humidity_2m;
    const label = !isNum(rh) ? '' : rh < 30 ? 'Sec' : rh <= 60 ? 'Normal' : 'Humide';
    box.append(tile('Humidité', bars, [`${fmt(rh, 0, ' %')}`], label,
      `Point de rosée ${fmt(cur.dew_point_2m, 0, '°')} · prochaines 24 h en barres (pas de 3 h).`));
  }
  /* UV */
  {
    const uvMax = env.daily && isNum(env.daily.uv_index_max[0]) ? env.daily.uv_index_max[0] : null;
    const uvNow = cur.uv_index;
    const info = uvInfo(isNum(uvNow) ? uvNow : uvMax);
    const segs = [
      { to: 2 / 12, color: 'var(--sc-2)' }, { to: 5 / 12, color: 'var(--sc-3)' }, { to: 7 / 12, color: 'var(--sc-4)' },
      { to: 10 / 12, color: 'var(--sc-5)' }, { to: 1, color: 'var(--sc-6)' },
    ];
    box.append(tile('UV', gaugeArc(info.frac, `var(--sc-${info.band || 2})`, segs),
      [`${fmt(uvNow, 0)}`], info.label,
      uvMax !== null ? `Maximum ${Math.round(uvMax)} aujourd'hui. Échelle OMS (0-11+).` : 'Échelle OMS (0-11+).'));
  }
  /* Qualité de l'air */
  {
    const aq = state.data.aq && state.data.aq.current;
    if (aq && isNum(aq.european_aqi)) {
      const info = eaqiInfo(aq.european_aqi);
      const segs = [
        { to: 0.2, color: 'var(--sc-1)' }, { to: 0.4, color: 'var(--sc-2)' }, { to: 0.6, color: 'var(--sc-3)' },
        { to: 0.8, color: 'var(--sc-4)' }, { to: 1, color: 'var(--sc-5)' },
      ];
      // sous-indices approchés : tous normalisés sur le plafond de la MÊME bande EAQI
      // (bande 3 « dégradée » : O₃ 130, PM2.5 25, PM10 50, NO₂ 120 µg/m³)
      const ratios = [['O₃', aq.ozone / 130], ['PM2.5', aq.pm2_5 / 25], ['PM10', aq.pm10 / 50], ['NO₂', aq.nitrogen_dioxide / 120]]
        .filter(([, r]) => isNum(r));
      const dom = ratios.length ? ratios.reduce((a, b) => b[1] > a[1] ? b : a)[0] : null;
      box.append(tile('Qualité de l’air', gaugeArc(info.frac, `var(--sc-${info.band || 1})`, segs),
        [`${Math.round(aq.european_aqi)}`], info.label,
        `Indice européen EAQI${dom ? ` · polluant dominant (approché) : ${dom}` : ''}.`));
    } else {
      box.append(tile('Qualité de l’air', null, null, null, 'Indisponible pour ce lieu.'));
    }
  }
  /* Pollens */
  {
    const aqH = state.data.aq && state.data.aq.hourly;
    let pol = null;
    if (aqH) {
      const iAq = Math.max(0, aqH.time.findIndex(t => t.slice(0, 13) >= nowH));
      const values = {};
      for (const k of Object.keys(POLLEN_TYPES)) if (aqH[k]) values[k] = aqH[k][iAq];
      pol = pollenInfo(values);
    }
    if (pol) {
      box.append(tile('Pollen', gaugeArc(pol.index / 100, pol.index < 20 ? 'var(--sc-2)' : pol.index < 50 ? 'var(--sc-3)' : 'var(--sc-4)'),
        [`${pol.index}`], pol.label, `Allergène principal : ${pol.dominant} (${pol.raw.toFixed(1)} grains/m³). Échelle indicative.`));
    } else {
      box.append(tile('Pollen', null, null, null, 'Indisponible pour ce lieu (couverture Europe).'));
    }
  }
  /* Visibilité */
  {
    const vis = visibilityInfo(cur.visibility);
    const lines = svgEl('svg', { viewBox: '0 0 150 44', width: 150, height: 44, 'aria-hidden': 'true' });
    if (vis) for (let i = 0; i < 5; i++) {
      const wl = 30 + 110 * Math.min(1, vis.km / 40) * (1 - i * 0.13);
      lines.append(svgEl('rect', { x: (150 - wl) / 2, y: 4 + i * 8, width: wl, height: 4, rx: 2, fill: 'var(--st-good)', opacity: String(1 - i * 0.15) }));
    }
    box.append(tile('Visibilité', lines, vis ? [`${vis.km.toFixed(0)}`, el('small', { text: ' km' })] : null,
      vis ? vis.label : null, 'Distance de visibilité estimée en ce moment.'));
  }
  /* Pression */
  {
    const press = env24('pressure_msl');
    // tendance = 3 h PASSÉES uniquement (convention barométrique) ; avant 3 h du matin
    // l'historique manque dans la réponse -> pas de tendance plutôt qu'un delta futur
    const delta3h = envH && envH.pressure_msl && iEnv >= 3 ? envH.pressure_msl[iEnv] - envH.pressure_msl[iEnv - 3] : null;
    const trend = pressureTrendInfo(delta3h);
    box.append(tile('Pression atmosphérique', sparkline(press, 'var(--c-precip-soft)'),
      [`${fmt(cur.pressure_msl, 0)}`, el('small', { text: ' hPa' })], `${trend.arrow} ${trend.label}`,
      'Niveau mer · prochaines 24 h en courbe.'));
  }
  /* Lune */
  {
    const moon = moonPhase(Date.now());
    const dOpt = { day: 'numeric', month: 'long' };
    const nextFull = new Date(moon.nextFullMs).toLocaleDateString('fr-FR', dOpt);
    const nextNew = new Date(moon.nextNewMs).toLocaleDateString('fr-FR', dOpt);
    box.append(tile('Lune', el('div', { style: 'font-size:3rem; line-height:1.2', text: moon.emoji, role: 'img', 'aria-label': moon.name }),
      null, moon.name, `Illumination ${Math.round(moon.illum * 100)} % · pleine lune le ${nextFull} · nouvelle lune le ${nextNew}.`));
  }
}

/* ---------- semaine ---------- */

function renderWeek() {
  const body = $('#week-body');
  body.replaceChildren();
  if (!state.data || !state.data.fc) {
    body.append(el('p', { class: 'err-card', text: 'Prévisions indisponibles.' }));
    return;
  }
  const hourly = extractHourly(state.data.fc.hourly);
  const todayIso = nowIsoLocal().slice(0, 10);
  const isos = state.data.fc.daily.time.filter(iso => iso >= todayIso).slice(0, 7);

  isos.forEach((iso, d) => {
    const c = computeDayConsensus(iso);
    if (!c) return;
    const info = wmoInfo(c.code);
    const showRange = c.psRange && c.psRange.max - c.psRange.min >= 4;
    const card = el('div', { class: 'day-card', id: `day-card-${d}` });
    const head = el('div', { class: 'day-head' },
      el('span', { class: 'dname', text: dayName(c.iso) }),
      el('span', { class: 'demoji', text: info.emoji, title: info.label, role: 'img', 'aria-label': info.label }),
      el('span', { class: 'dtemp' }, `${fmt(c.tmax, 0, '°')} `, el('small', { text: `/ ${fmt(c.tmin, 0, '°')}` })),
      el('span', { class: 'dmeta', text: `💧 ${fmt(c.psum, 1, ' mm')}${isNum(c.prob) ? ` (${fmt(c.prob, 0, ' %')})` : ''}${showRange ? ` · ${fmt(c.psRange.min, 0)}–${fmt(c.psRange.max, 0)} mm selon modèle` : ''} · 💨 ${fmt(c.wind, 0, ' km/h')}` }),
      relBadge(c.rel),
    );
    card.append(head);
    if (c.stormModels.length) {
      card.append(el('div', { class: 'storm-line', text: `⚡ Risque d'orage - vu par ${c.stormModels.length}/${c.availN} modèle${c.availN > 1 ? 's' : ''} (${c.stormModels.map(m => mlabel(m).split(' ')[0]).join(', ')})` }));
    }
    if (state.view.weekMode === 'thirds') {
      card.append(renderThirds(hourly, c.iso, c.weights));
    }
    card.append(modelDetails(c.perModelDaily, c.rel));
    body.append(card);
  });
}

function relBadge(rel) {
  const icon = rel.level === 'good' ? '✓' : (rel.level === 'warn' ? '△' : '✗');
  return el('span', { class: `badge ${rel.level}`, title: rel.detail }, `${icon} ${rel.label}`);
}

function renderThirds(hourly, dayIso, weights) {
  const wrap = el('div', { class: 'thirds' });
  const defs = [['matin', 6, 12], ['après-midi', 12, 18], ['soir', 18, 24]];
  for (const [label, h0, h1] of defs) {
    const i0 = hourly.times.findIndex(t => t.slice(0, 10) === dayIso && parseInt(t.slice(11, 13), 10) >= h0);
    let i1 = hourly.times.findIndex(t => t.slice(0, 10) === dayIso && parseInt(t.slice(11, 13), 10) >= h1);
    if (i1 < 0) i1 = hourly.times.findIndex(t => t.slice(0, 10) > dayIso);
    if (i1 < 0) i1 = hourly.times.length;
    const cell = el('div', { class: 'third' }, el('span', { class: 't-label', text: label }));
    if (i0 < 0) { cell.append(el('span', { class: 'muted', text: '–' })); wrap.append(cell); continue; }
    const perModelSeg = {};
    for (const m of MODELS) {
      if (!hourly.perModel[m]) continue;
      const seg = aggregateSegment(hourly.perModel[m], i0, i1);
      if (seg) perModelSeg[m] = seg;
    }
    const ms = Object.keys(perModelSeg);
    if (!ms.length) { cell.append(el('span', { class: 'muted', text: '–' })); wrap.append(cell); continue; }
    const wPairs = k => ms.map(m => ({ v: perModelSeg[m][k], w: weights[m] }));
    const tmax = weightedMean(wPairs('tmax'));
    const psum = weightedMean(wPairs('psum'));
    const storms = ms.filter(m => perModelSeg[m].storm);
    let worst = null, worstSev = -1;
    for (const m of ms) {
      const s = wmoInfo(perModelSeg[m].codeWorst).sev;
      if (s > worstSev) { worstSev = s; worst = perModelSeg[m].codeWorst; }
    }
    const wetW = ms.filter(m => rainCategory(perModelSeg[m].codeWorst, perModelSeg[m].psum) === 'wet')
      .reduce((a, m) => a + weights[m], 0);
    const totW = ms.reduce((a, m) => a + weights[m], 0);
    const dryCodes = ms.map(m => perModelSeg[m].codeWorst).filter(isNum);
    const icon = (wetW / totW >= 0.5) ? wmoInfo(worst) : wmoInfo(dryCodes.length ? Math.min(...dryCodes) : null);
    const main = el('div', { class: 't-main' },
      el('span', { text: icon.emoji }),
      el('strong', { text: fmt(tmax, 0, '°') }),
      el('span', { class: 'muted', text: isNum(psum) && psum >= 0.1 ? `${fmt(psum, 1)} mm` : 'sec' }),
    );
    cell.append(main);
    if (storms.length) cell.append(el('span', { style: 'color:var(--st-crit-text)', text: `⚡ ${storms.length}/${ms.length} modèles` }));
    wrap.append(cell);
  }
  return wrap;
}

function modelDetails(perModelDaily, rel) {
  const det = el('details', { class: 'models' }, el('summary', { text: 'Détail par modèle' }));
  if (rel) det.append(el('div', { class: 'muted', style: 'margin-top:6px', text: `Badge « ${rel.label} » : ${rel.detail}` }));
  const tbl = el('table');
  tbl.append(el('tr', {},
    el('th', { text: 'Modèle' }), el('th', { text: 'Tmax' }), el('th', { text: 'Tmin' }),
    el('th', { text: 'Pluie' }), el('th', { text: 'Proba' }), el('th', { text: 'Orage' })));
  for (const m of MODELS) {
    const d = perModelDaily[m];
    if (!d || (!isNum(d.tmax) && !isNum(d.psum))) continue;
    tbl.append(el('tr', {},
      el('td', { text: mlabel(m) }),
      el('td', { text: fmt(d.tmax, 1, '°') }),
      el('td', { text: fmt(d.tmin, 1, '°') }),
      el('td', { text: fmt(d.psum, 1, ' mm') }),
      el('td', { text: fmt(d.probMax, 0, ' %') }),
      el('td', { text: d.storm ? '⚡ oui' : 'non' }),
    ));
  }
  det.append(el('div', { class: 'table-scroll' }, tbl));
  return det;
}

/* ---------- tendance ensemble J+7..J+14 ---------- */

function renderTrend() {
  const body = $('#trend-body');
  body.replaceChildren();
  if (!state.data || !state.data.ens) {
    body.append(el('p', { class: 'err-card', text: `Ensemble ECMWF indisponible${state.errors.ens ? ` (${state.errors.ens})` : ''}.` }));
    return;
  }
  const daily = state.data.ens.daily;
  const tmax = extractEnsemble(daily, 'temperature_2m_max');
  const prec = extractEnsemble(daily, 'precipitation_sum');
  const idx = [];
  for (let i = 7; i < Math.min(16, tmax.times.length); i++) idx.push(i);
  const days = idx.map(i => ({
    iso: tmax.times[i],
    t: ensembleStats(tmax.byDay[i]),
    pWet: wetFraction(prec.byDay[i]),
  })).filter(d => d.t || d.pWet !== null);
  if (!days.length) { body.append(el('p', { class: 'err-card', text: 'Pas assez de jours d’ensemble.' })); return; }

  const W = 680, H = 180, PADL = 36, PADR = 14;
  const xs = i => PADL + (W - PADL - PADR) * (i + 0.5) / days.length;
  const allT = days.flatMap(d => d.t ? [d.t.q10, d.t.q90] : []);
  const tMin = Math.floor(Math.min(...allT) - 1), tMax_ = Math.ceil(Math.max(...allT) + 1);
  const yT = v => 16 + (H - 46) * (1 - (v - tMin) / Math.max(1, tMax_ - tMin));

  const svg1 = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, style: 'width:100%;height:auto', role: 'img', 'aria-label': 'Température maximale, médiane et bande 10-90 % de l’ensemble' });
  for (const v of niceSteps(tMin, tMax_, 4)) {
    svg1.append(svgEl('line', { x1: PADL - 4, x2: W - PADR, y1: yT(v), y2: yT(v), stroke: 'var(--grid)', 'stroke-width': 1 }));
    svg1.append(svgEl('text', { x: PADL - 8, y: yT(v) + 3, 'text-anchor': 'end', 'font-size': 10, fill: 'var(--muted)', text: `${v}°` }));
  }
  const withT = days.map((d, i) => ({ i, t: d.t })).filter(o => o.t);
  if (withT.length > 1) {
    const band = 'M' + withT.map(o => `${xs(o.i)},${yT(o.t.q90)}`).join(' L')
      + ' L' + withT.slice().reverse().map(o => `${xs(o.i)},${yT(o.t.q10)}`).join(' L') + ' Z';
    svg1.append(svgEl('path', { d: band, fill: 'var(--c-temp)', opacity: '0.2' }));
    svg1.append(svgEl('polyline', {
      points: withT.map(o => `${xs(o.i)},${yT(o.t.median)}`).join(' '),
      fill: 'none', stroke: 'var(--c-temp-bright)', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
    }));
    const last = withT[withT.length - 1];
    svg1.append(svgEl('text', { x: xs(last.i), y: yT(last.t.median) - 8, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 600, fill: 'var(--ink)', text: `${Math.round(last.t.median)}°` }));
  }
  days.forEach((d, i) => {
    svg1.append(svgEl('text', { x: xs(i), y: H - 6, 'text-anchor': 'middle', 'font-size': 10, fill: 'var(--muted)', text: dayName(d.iso, { weekday: 'short', day: 'numeric' }) }));
  });

  const H2 = 130;
  const yB = v => 14 + (H2 - 44) * (1 - v);
  const svg2 = svgEl('svg', { viewBox: `0 0 ${W} ${H2}`, style: 'width:100%;height:auto', role: 'img', 'aria-label': 'Pourcentage de scénarios avec pluie' });
  for (const v of [0, 0.5, 1]) {
    svg2.append(svgEl('line', { x1: PADL - 4, x2: W - PADR, y1: yB(v), y2: yB(v), stroke: v === 0 ? 'var(--axis)' : 'var(--grid)', 'stroke-width': 1 }));
    svg2.append(svgEl('text', { x: PADL - 8, y: yB(v) + 3, 'text-anchor': 'end', 'font-size': 10, fill: 'var(--muted)', text: `${v * 100} %` }));
  }
  const bw = Math.min(26, (W - PADL - PADR) / days.length - 8);
  days.forEach((d, i) => {
    if (d.pWet === null) return;
    const h = Math.max(2, yB(0) - yB(d.pWet));
    svg2.append(svgEl('path', { d: roundedTopBar(xs(i) - bw / 2, yB(0) - h, bw, h, 4), fill: 'var(--c-precip)', opacity: String(1 - i * 0.04) }));
    if (d.pWet >= 0.5) {
      svg2.append(svgEl('text', { x: xs(i), y: yB(d.pWet) - 4, 'text-anchor': 'middle', 'font-size': 10, fill: 'var(--ink-2)', text: `${Math.round(d.pWet * 100)} %` }));
    }
    svg2.append(svgEl('text', { x: xs(i), y: H2 - 6, 'text-anchor': 'middle', 'font-size': 10, fill: 'var(--muted)', text: dayName(d.iso, { weekday: 'short', day: 'numeric' }) }));
  });

  svg1.setAttribute('style', 'width:100%;height:auto;min-width:560px');
  svg2.setAttribute('style', 'width:100%;height:auto;min-width:560px');
  const wrap1 = el('div', { class: 'chart-wrap' });
  const wrap2 = el('div', { class: 'chart-wrap' });
  attachDayTooltip(wrap1, svg1, days, xs, W, d => [
    ['Tmax médiane', d.t ? fmt(d.t.median, 1, '°') : '–', 'var(--c-temp-bright)'],
    ['bande 10-90 %', d.t ? `${fmt(d.t.q10, 0)}° à ${fmt(d.t.q90, 0)}°` : '–', null],
    ['scénarios pluvieux', d.pWet === null ? '–' : `${Math.round(d.pWet * 100)} %`, 'var(--c-precip)'],
  ]);
  attachDayTooltip(wrap2, svg2, days, xs, W, d => [
    ['scénarios pluvieux', d.pWet === null ? '–' : `${Math.round(d.pWet * 100)} %`, 'var(--c-precip)'],
    ['verdict', trendVerdict(d.pWet).label, null],
  ]);
  wrap1.append(el('div', { class: 'chart-scroll' }, svg1));
  wrap2.append(el('div', { class: 'chart-scroll' }, svg2));

  const legend = el('div', { class: 'legend' },
    el('span', { class: 'key' }, el('i', { class: 'line' }), 'Tmax médiane (51 scénarios)'),
    el('span', { class: 'key' }, el('i', { class: 'band' }), 'bande 10-90 %'),
    el('span', { class: 'key' }, el('i', { class: 'bar' }), '% de scénarios avec pluie (≥ 1 mm)'),
  );

  const verd = el('div', { class: 'verdicts' });
  for (const d of days) {
    const v = trendVerdict(d.pWet);
    verd.append(el('div', { class: `verdict ${v.key}` },
      el('div', { class: 'v-day', text: dayName(d.iso, { weekday: 'short', day: 'numeric' }) }),
      el('div', { text: v.key === 'wet' ? '🌧 ' + v.label : (v.key === 'dry' ? '☀ ' + v.label : '≈ ' + v.label) }),
    ));
  }

  const det = el('details', { class: 'tablev' }, el('summary', { text: 'Voir en tableau' }));
  const tbl = el('table');
  tbl.append(el('tr', {},
    el('th', { text: 'Jour' }), el('th', { text: 'Tmax médiane' }), el('th', { text: 'Bande 10-90 %' }),
    el('th', { text: 'Scénarios pluvieux' }), el('th', { text: 'Verdict' })));
  for (const d of days) {
    tbl.append(el('tr', {},
      el('td', { text: dayName(d.iso) }),
      el('td', { text: d.t ? fmt(d.t.median, 1, '°') : '–' }),
      el('td', { text: d.t ? `${fmt(d.t.q10, 0)}–${fmt(d.t.q90, 0)}°` : '–' }),
      el('td', { text: d.pWet === null ? '–' : `${Math.round(d.pWet * 100)} %` }),
      el('td', { text: trendVerdict(d.pWet).label }),
    ));
  }
  det.append(el('div', { class: 'table-scroll' }, tbl));

  body.append(legend, wrap1, wrap2, verd, det);
}

function niceSteps(min, max, target) {
  const span = Math.max(1, max - min);
  const raw = span / target;
  const step = Math.max(1, Math.round(raw / 2) * 2);
  const out = [];
  for (let v = Math.ceil(min / step) * step; v <= max; v += step) out.push(v);
  return out;
}

function attachDayTooltip(wrap, svg, days, xs, W, rowsFn) {
  const tip = el('div', { class: 'tooltip', role: 'status' });
  wrap.append(tip);
  const onPoint = ev => {
    const rect = svg.getBoundingClientRect();
    const relX = (ev.clientX - rect.left) / rect.width * W;
    let best = -1, bestDist = 1e9;
    days.forEach((d, i) => { const dd = Math.abs(xs(i) - relX); if (dd < bestDist) { bestDist = dd; best = i; } });
    if (best < 0) { tip.style.display = 'none'; return; }
    const d = days[best];
    tip.replaceChildren(el('div', { class: 'tt-title', text: dayName(d.iso) }),
      ...rowsFn(d).map(([k, v, c]) => ttRow(k, v, c)));
    tip.style.display = 'block';
    const r = wrap.getBoundingClientRect();
    let left = ev.clientX - r.left + 14;
    if (left + 180 > r.width) left = ev.clientX - r.left - 190;
    left = Math.min(Math.max(4, left), Math.max(4, r.width - 190));
    tip.style.left = `${left}px`;
    tip.style.top = '8px';
  };
  svg.addEventListener('pointermove', onPoint);
  svg.addEventListener('pointerdown', onPoint); // au doigt : un tap fixe le tooltip
  svg.addEventListener('pointerleave', ev => { if (ev.pointerType === 'mouse') tip.style.display = 'none'; });
}

/* ---------- carte Windy ---------- */

let mapOpen = false;
function windySrc(p) {
  return 'https://embed.windy.com/embed2.html?' + new URLSearchParams({
    lat: p.lat.toFixed(3), lon: p.lon.toFixed(3), detailLat: p.lat.toFixed(3), detailLon: p.lon.toFixed(3),
    zoom: '7', level: 'surface', overlay: 'radar', menu: '', message: 'true', marker: 'true',
    calendar: 'now', type: 'map', location: 'coordinates', metricWind: 'km/h', metricTemp: '°C',
  }).toString();
}
function renderMap() {
  const body = $('#map-body');
  body.replaceChildren();
  if (!state.place) return;
  if (!mapOpen) {
    body.append(el('button', {
      id: 'map-open', type: 'button',
      onclick: () => { mapOpen = true; renderMap(); },
    }, '🗺️ Afficher la carte radar (charge Windy.com)'));
    return;
  }
  body.append(el('iframe', {
    src: windySrc(state.place), title: 'Carte radar Windy',
    loading: 'lazy', allow: 'fullscreen',
  }));
}

/* ---------- calendrier ---------- */

function calBounds() {
  const today = nowIsoLocal().slice(0, 7);
  const shift = (ym, d) => {
    const [y, m] = ym.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1 + d, 1));
    return dt.toISOString().slice(0, 7);
  };
  return { min: shift(today, -11), max: shift(today, 11), today };
}
function renderCalendar() {
  const bounds = calBounds();
  if (!state.view.calYM) state.view.calYM = bounds.today;
  const ym = state.view.calYM;
  $('#cal-title').textContent = new Date(ym + '-15T12:00:00').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
  $('#cal-prev').disabled = ym <= bounds.min;
  $('#cal-next').disabled = ym >= bounds.max;

  const grid = $('#cal-grid');
  grid.replaceChildren();
  const summary = $('#cal-summary');
  summary.replaceChildren();

  const todayIso = nowIsoLocal().slice(0, 10);
  // sources
  const pastByDate = new Map();
  const hist = state.archive && state.archive.hist;
  if (hist) {
    for (let i = 0; i < hist.time.length; i++) {
      pastByDate.set(hist.time[i], {
        tmax: hist.temperature_2m_max[i], tmin: hist.temperature_2m_min[i],
        psum: hist.precipitation_sum[i], code: hist.weather_code ? hist.weather_code[i] : null,
      });
    }
  }
  const fcByDate = new Map();
  if (state.data && state.data.fc) {
    // seul aujourd'hui et le futur viennent de la prévision ; hier (past_days) reste à l'archive
    for (const iso of state.data.fc.daily.time) {
      if (iso < todayIso) continue;
      const c = computeDayConsensus(iso);
      if (c && (isNum(c.tmax) || isNum(c.psum))) fcByDate.set(c.iso, { tmax: c.tmax, tmin: c.tmin, psum: c.psum, code: c.code });
    }
  }
  const normals = state.archive && state.archive.normals ? dayOfYearNormals(state.archive.normals) : new Map();

  const weeks = buildMonthGrid(ym, todayIso, pastByDate, fcByDate, normals);
  const head = el('tr', {});
  for (const d of ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim']) head.append(el('th', { text: d }));
  grid.append(head);
  for (const week of weeks) {
    const tr = el('tr', {});
    for (const c of week) {
      const cls = [
        !c.inMonth ? 'out' : '',
        c.source === 'normals' ? 'normals' : '',
        c.source === 'none' ? 'none' : '',
        c.iso === todayIso ? 'today' : '',
      ].filter(Boolean).join(' ');
      const td = el('td', { class: cls });
      td.append(el('div', { class: 'cal-day', text: String(c.day) }));
      if (c.source === 'past' || c.source === 'forecast') {
        const rainy = (isNum(c.psum) && c.psum >= 1) || (isNum(c.code) && wmoInfo(c.code).sev >= 4);
        const emoji = isNum(c.code) ? wmoInfo(c.code).emoji : (rainy ? '🌧️' : '☀️');
        td.append(el('div', { class: 'cal-ic', text: emoji }));
        td.append(el('div', { class: 'cal-t' }, `${fmt(c.tmax, 0, '°')} `, el('small', { text: fmt(c.tmin, 0, '°') })));
        const info = `${dayName(c.iso)} · ${c.source === 'past' ? 'relevé' : 'prévision consensus'} · ${fmt(c.tmax, 0, '°')}/${fmt(c.tmin, 0, '°')} · pluie ${fmt(c.psum, 1, ' mm')}`;
        td.title = info;
        td.setAttribute('tabindex', '0');
        td.setAttribute('aria-label', info);
      } else if (c.source === 'normals') {
        td.append(el('div', { class: 'cal-ic', text: isNum(c.wetFreq) && c.wetFreq >= 0.4 ? '🌦️' : '🌤️' }));
        td.append(el('div', { class: 'cal-t' }, `${fmt(c.tmax, 0, '°')} `, el('small', { text: fmt(c.tmin, 0, '°') })));
        td.append(el('div', { class: 'cal-nrm', text: 'normale' }));
        const info = `${dayName(c.iso)} · normale des 10 dernières années · ${fmt(c.tmax, 0, '°')}/${fmt(c.tmin, 0, '°')} · pluie ${isNum(c.wetFreq) ? Math.round(c.wetFreq * 100) : '?'} % des années`;
        td.title = info;
        td.setAttribute('tabindex', '0');
        td.setAttribute('aria-label', info);
      }
      tr.append(td);
    }
    grid.append(tr);
  }

  const sum = monthSummary(weeks);
  if (sum) {
    const frac = sum.sunny / Math.max(1, sum.sunny + sum.rainy);
    const R = 34, C = 2 * Math.PI * R;
    const donut = svgEl('svg', { viewBox: '0 0 90 90', width: 90, height: 90, class: 'donut', 'aria-hidden': 'true' },
      svgEl('circle', { cx: 45, cy: 45, r: R, fill: 'none', stroke: 'var(--c-precip)', 'stroke-width': 9 }),
      svgEl('circle', {
        cx: 45, cy: 45, r: R, fill: 'none', stroke: 'var(--c-temp-bright)', 'stroke-width': 9,
        'stroke-dasharray': `${(C * frac).toFixed(1)} ${C.toFixed(1)}`, transform: 'rotate(-90 45 45)', 'stroke-linecap': 'round',
      }),
      svgEl('text', { x: 45, y: 49, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 650, fill: 'var(--ink)', text: `${sum.n} j` }),
    );
    const facts = el('div', { class: 'facts' });
    const fact = (k, v, color) => {
      const kk = el('div', { class: 'k' });
      if (color) kk.append(el('i', { style: `background:${color}` }));
      kk.append(k);
      facts.append(el('div', { class: 'fact' }, kk, el('div', { class: 'v', text: v })));
    };
    fact('Jours ensoleillés / secs', String(sum.sunny), 'var(--c-temp-bright)');
    fact('Jours de pluie', String(sum.rainy), 'var(--c-precip)');
    fact('Moyenne haute', `${Math.round(sum.avgHigh)}°`);
    fact('Moyenne basse', `${Math.round(sum.avgLow)}°`);
    summary.append(donut, facts,
      el('div', { class: 'muted', style: 'font-size:.72rem; flex-basis:100%', text: 'Comptes sur les jours relevés + prévus du mois (les normales ne comptent pas).' }));
  } else if (!state.archive) {
    summary.append(el('span', { class: 'muted', text: 'Historique en cours de chargement…' }));
  }
}
function shiftCalMonth(d) {
  const bounds = calBounds();
  const [y, m] = (state.view.calYM || bounds.today).split('-').map(Number);
  const ym = new Date(Date.UTC(y, m - 1 + d, 1)).toISOString().slice(0, 7);
  if (ym < bounds.min || ym > bounds.max) return;
  state.view.calYM = ym;
  renderCalendar();
}

/* ---------- tendances 12 mois ---------- */

const TRENDS_VARS = [
  { key: 'temperature', label: 'Température' },
  { key: 'precip', label: 'Précipitations' },
  { key: 'wind', label: 'Vent' },
];

function renderTrends12() {
  const box = $('#trends-chart-wrap');
  const tables = $('#trends-tables');
  const pills = $('#trends-pills');
  pills.replaceChildren(...TRENDS_VARS.map(v =>
    el('button', {
      type: 'button', 'aria-pressed': String(state.view.trendsVar === v.key), text: v.label,
      onclick: () => {
        state.view.trendsVar = v.key;
        renderTrends12();
        const b = $('#trends-pills button[aria-pressed="true"]');
        if (b) b.focus();
      },
    })));
  box.replaceChildren();
  tables.replaceChildren();
  const hist = state.archive && state.archive.hist;
  if (!hist) {
    box.append(el('p', { class: 'muted', text: state.errors.archive ? `Historique indisponible (${state.errors.archive}).` : 'Historique en cours de chargement…' }));
    return;
  }
  // séries : historique + prolongement prévision (consensus)
  const histDays = hist.time.map((iso, i) => ({
    iso, tmax: hist.temperature_2m_max[i], tmin: hist.temperature_2m_min[i],
    p: hist.precipitation_sum[i], w: hist.wind_speed_10m_max[i], src: 'hist',
  }));
  const todayIso = nowIsoLocal().slice(0, 10);
  const fcDays = [];
  if (state.data && state.data.fc) {
    for (const iso of state.data.fc.daily.time) {
      if (iso <= todayIso) continue;
      const c = computeDayConsensus(iso);
      if (c) fcDays.push({ iso: c.iso, tmax: c.tmax, tmin: c.tmin, p: c.psum, w: c.wind, src: 'fc' });
    }
  }
  const days = histDays.concat(fcDays);
  if (!days.length) { box.append(el('p', { class: 'muted', text: 'Pas de données.' })); return; }

  const W = 960, H = 300, PADL = 42, PADR = 14, PADT = 16, PADB = 34;
  const x = i => PADL + (W - PADL - PADR) * i / Math.max(1, days.length - 1);
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Tendances sur 12 mois' });
  const vKey = state.view.trendsVar;

  const yFor = (vMin, vMax) => v => PADT + (H - PADT - PADB) * (1 - (v - vMin) / Math.max(1e-9, vMax - vMin));

  // repères mensuels
  let lastMonth = '';
  days.forEach((d, i) => {
    const m = d.iso.slice(0, 7);
    if (m !== lastMonth) {
      lastMonth = m;
      if (d.iso.slice(8) <= '07') {
        svg.append(svgEl('line', { x1: x(i), x2: x(i), y1: PADT, y2: H - PADB, stroke: 'var(--grid)', 'stroke-width': 1 }));
        svg.append(svgEl('text', {
          x: x(i) + 3, y: H - PADB + 14, 'font-size': 10, fill: 'var(--muted)',
          text: MONTHS_FR[Number(d.iso.slice(5, 7)) - 1].slice(0, 4),
        }));
      }
    }
  });

  const drawLine = (vals, color, dashedFrom) => {
    const pts = vals.map((o, i) => ({ i, v: o })).filter(o => isNum(o.v));
    if (pts.length < 2) return;
    const histPts = pts.filter(o => days[o.i].src === 'hist');
    const fcPts = pts.filter(o => days[o.i].src === 'fc');
    if (histPts.length > 1) svg.append(svgEl('polyline', {
      points: histPts.map(o => `${x(o.i)},${dashedFrom(o.v)}`).join(' '),
      fill: 'none', stroke: color, 'stroke-width': 1.4, 'stroke-linejoin': 'round',
    }));
    if (fcPts.length > 1) svg.append(svgEl('polyline', {
      points: (histPts.length ? [histPts[histPts.length - 1]] : []).concat(fcPts).map(o => `${x(o.i)},${dashedFrom(o.v)}`).join(' '),
      fill: 'none', stroke: color, 'stroke-width': 1.6, 'stroke-dasharray': '3 3',
    }));
  };

  if (vKey === 'temperature') {
    const all = days.flatMap(d => [d.tmax, d.tmin]).filter(isNum);
    const vMin = Math.floor(Math.min(...all) - 2), vMax = Math.ceil(Math.max(...all) + 2);
    const y = yFor(vMin, vMax);
    for (const v of niceSteps(vMin, vMax, 6)) {
      svg.append(svgEl('line', { x1: PADL - 4, x2: W - PADR, y1: y(v), y2: y(v), stroke: 'var(--grid)', 'stroke-width': 1 }));
      svg.append(svgEl('text', { x: PADL - 8, y: y(v) + 3, 'text-anchor': 'end', 'font-size': 10, fill: 'var(--muted)', text: `${v}°` }));
    }
    drawLine(days.map(d => d.tmax), 'var(--c-temp-bright)', y);
    drawLine(days.map(d => d.tmin), 'var(--c-precip-soft)', y);
  } else if (vKey === 'precip') {
    const all = days.map(d => d.p).filter(isNum);
    const vMax = Math.max(5, Math.ceil(Math.max(...all)));
    const y = yFor(0, vMax);
    for (const v of niceSteps(0, vMax, 5)) {
      svg.append(svgEl('line', { x1: PADL - 4, x2: W - PADR, y1: y(v), y2: y(v), stroke: 'var(--grid)', 'stroke-width': 1 }));
      svg.append(svgEl('text', { x: PADL - 8, y: y(v) + 3, 'text-anchor': 'end', 'font-size': 10, fill: 'var(--muted)', text: `${v}` }));
    }
    days.forEach((d, i) => {
      if (!isNum(d.p) || d.p < 0.2) return;
      svg.append(svgEl('rect', {
        x: x(i) - 0.8, y: y(d.p), width: 1.6, height: Math.max(1, y(0) - y(d.p)),
        fill: 'var(--c-precip)', opacity: d.src === 'fc' ? '0.55' : '0.9',
      }));
    });
  } else {
    const all = days.map(d => d.w).filter(isNum);
    const vMax = Math.max(10, Math.ceil(Math.max(...all)));
    const y = yFor(0, vMax);
    for (const v of niceSteps(0, vMax, 5)) {
      svg.append(svgEl('line', { x1: PADL - 4, x2: W - PADR, y1: y(v), y2: y(v), stroke: 'var(--grid)', 'stroke-width': 1 }));
      svg.append(svgEl('text', { x: PADL - 8, y: y(v) + 3, 'text-anchor': 'end', 'font-size': 10, fill: 'var(--muted)', text: `${v}` }));
    }
    drawLine(days.map(d => d.w), 'var(--c-precip-soft)', y);
  }

  // marqueur aujourd'hui
  const iToday = days.findIndex(d => d.iso === todayIso);
  if (iToday >= 0) {
    svg.append(svgEl('line', { x1: x(iToday), x2: x(iToday), y1: PADT, y2: H - PADB, stroke: 'var(--ink-2)', 'stroke-width': 1, opacity: '0.6' }));
    svg.append(svgEl('text', { x: x(iToday), y: PADT - 4, 'text-anchor': 'middle', 'font-size': 10, fill: 'var(--ink-2)', text: 'aujourd’hui' }));
  }

  const legend = el('div', { class: 'legend' });
  if (vKey === 'temperature') legend.append(
    el('span', { class: 'key' }, el('i', { class: 'line' }), 'Tmax quotidienne'),
    el('span', { class: 'key' }, el('i', { class: 'line', style: 'background:var(--c-precip-soft)' }), 'Tmin quotidienne'),
    el('span', { class: 'key', text: 'pointillés = prévision consensus 16 j' }),
  );
  else if (vKey === 'precip') legend.append(
    el('span', { class: 'key' }, el('i', { class: 'bar' }), 'cumul quotidien (mm)'),
    el('span', { class: 'key', text: 'barres claires = prévision 16 j' }),
  );
  else legend.append(
    el('span', { class: 'key' }, el('i', { class: 'line', style: 'background:var(--c-precip-soft)' }), 'vent max quotidien (km/h)'),
    el('span', { class: 'key', text: 'pointillés = prévision consensus 16 j' }),
  );

  const wrap = el('div', { class: 'chart-wrap' });
  svg.setAttribute('style', 'width:100%;height:auto;min-width:900px');
  wrap.append(el('div', { class: 'chart-scroll' }, svg));
  attachDayTooltip(wrap, svg, days, i => x(i), W, d => {
    const rows = [];
    if (vKey === 'temperature') { rows.push(['Tmax', fmt(d.tmax, 1, '°'), 'var(--c-temp-bright)'], ['Tmin', fmt(d.tmin, 1, '°'), 'var(--c-precip-soft)']); }
    if (vKey === 'precip') rows.push(['pluie', fmt(d.p, 1, ' mm'), 'var(--c-precip)']);
    if (vKey === 'wind') rows.push(['vent max', fmt(d.w, 0, ' km/h'), 'var(--c-precip-soft)']);
    rows.push([d.src === 'fc' ? 'prévision' : 'relevé ERA5', '', null]);
    return rows;
  });
  box.append(legend, wrap);

  // tableaux
  const stats = trendStats(hist);
  if (stats) {
    const t1 = el('div', { class: 'tblcard' }, el('h3', { text: 'Sur les 12 derniers mois' }));
    const tbl1 = el('table');
    const row = (k, v) => tbl1.append(el('tr', {}, el('td', { text: k }), el('td', { text: v })));
    row('🌡️ Mois le plus chaud', stats.hottestMonth);
    row('❄️ Mois le plus froid', stats.coldestMonth);
    row('💧 Mois le plus humide', stats.wettestMonth);
    row('💨 Mois le plus venteux', stats.windiestMonth);
    t1.append(tbl1);
    const t2 = el('div', { class: 'tblcard' }, el('h3', { text: 'Résumé quotidien (12 derniers mois)' }));
    const tbl2 = el('table');
    tbl2.append(el('tr', {}, el('th', { text: '' }), el('th', { text: 'Max' }), el('th', { text: 'Moyenne' }), el('th', { text: 'Min' })));
    const row2 = (k, s, digits = 1) => s && tbl2.append(el('tr', {},
      el('td', { text: k }), el('td', { text: s.max.toFixed(digits) }), el('td', { text: s.mean.toFixed(digits) }), el('td', { text: s.min.toFixed(digits) })));
    row2('Haute température (°C)', stats.tmax, 0);
    row2('Basse température (°C)', stats.tmin, 0);
    row2('Précipitations (mm)', stats.precip, 1);
    row2('Vent max (km/h)', stats.wind, 1);
    t2.append(tbl2);
    tables.append(t1, t2);
  }

  // équivalent accessible du survol : agrégats par mois
  const det = el('details', { class: 'tablev' }, el('summary', { text: 'Voir en tableau (par mois)' }));
  const tblM = el('table');
  tblM.append(el('tr', {},
    el('th', { text: 'Mois' }), el('th', { text: 'Tmax moy.' }), el('th', { text: 'Tmin moy.' }),
    el('th', { text: 'Pluie (mm)' }), el('th', { text: 'Vent max moy.' })));
  const byM = new Map();
  hist.time.forEach((iso, i) => {
    const ym = iso.slice(0, 7);
    if (!byM.has(ym)) byM.set(ym, { tmax: [], tmin: [], p: 0, w: [] });
    const a = byM.get(ym);
    if (isNum(hist.temperature_2m_max[i])) a.tmax.push(hist.temperature_2m_max[i]);
    if (isNum(hist.temperature_2m_min[i])) a.tmin.push(hist.temperature_2m_min[i]);
    if (isNum(hist.precipitation_sum[i])) a.p += hist.precipitation_sum[i];
    if (isNum(hist.wind_speed_10m_max[i])) a.w.push(hist.wind_speed_10m_max[i]);
  });
  const mean = xs => xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null;
  for (const [ym, a] of byM) {
    tblM.append(el('tr', {},
      el('td', { text: `${MONTHS_FR[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}` }),
      el('td', { text: fmt(mean(a.tmax), 1, '°') }),
      el('td', { text: fmt(mean(a.tmin), 1, '°') }),
      el('td', { text: a.p.toFixed(0) }),
      el('td', { text: fmt(mean(a.w), 0, ' km/h') }),
    ));
  }
  det.append(el('div', { class: 'table-scroll' }, tblM));
  box.append(det);
}

/* ---------- orchestration ---------- */

function safeRender(what, sel, fn) {
  try { fn(); }
  catch (e) {
    console.error(`rendu « ${what} » :`, e);
    const box = $(sel);
    if (box) box.replaceChildren(el('p', { class: 'err-card', text: `Affichage « ${what} » impossible (${e.message}). Essayez ↻.` }));
  }
}

function renderAll() {
  CTX = state.place ? modelContext(state.place.lat, state.place.lon) : null;
  setStatus();
  safeRender('signaux', '#signals', renderSignals);
  safeRender('conditions actuelles', '#hero', renderHero);
  safeRender('barre de jours', '#daystrip', renderDayStrip);
  safeRender('48 heures', '#hourly-body', renderHourly);
  safeRender('tuiles', '#tiles', renderTiles);
  safeRender('semaine', '#week-body', renderWeek);
  safeRender('tendance', '#trend-body', renderTrend);
  safeRender('carte', '#map-body', renderMap);
  renderArchiveSections();
}
function renderArchiveSections() {
  safeRender('calendrier', '#cal-grid', renderCalendar);
  safeRender('tendances 12 mois', '#trends-chart-wrap', renderTrends12);
}

/* ---------- init ---------- */

$('#place-input').addEventListener('input', onSearchInput);
$('#place-input').addEventListener('keydown', ev => {
  if (ev.key === 'Enter') {
    const first = $('#suggestions button');
    if (first) { first.click(); return; }
    const q = $('#place-input').value.trim();
    if (q.length >= 2) { clearTimeout(searchTimer); searchNow(q, true); }
  } else if (ev.key === 'ArrowDown') {
    const first = $('#suggestions button');
    if (first) { ev.preventDefault(); first.focus(); }
  } else if (ev.key === 'Escape') {
    $('#suggestions').replaceChildren();
  }
});
$('#suggestions').addEventListener('keydown', ev => {
  const btns = [...document.querySelectorAll('#suggestions button')];
  const i = btns.indexOf(document.activeElement);
  if (ev.key === 'ArrowDown' && i >= 0 && i < btns.length - 1) { ev.preventDefault(); btns[i + 1].focus(); }
  else if (ev.key === 'ArrowUp') { ev.preventDefault(); if (i > 0) btns[i - 1].focus(); else $('#place-input').focus(); }
  else if (ev.key === 'Escape') { $('#suggestions').replaceChildren(); $('#place-input').focus(); }
});
document.addEventListener('click', ev => {
  if (!ev.target.closest('.searchbox')) $('#suggestions').replaceChildren();
});
$('#geo-btn').addEventListener('click', () => {
  if (!navigator.geolocation) { setStatus('géolocalisation non disponible'); return; }
  setStatus('localisation…');
  navigator.geolocation.getCurrentPosition(
    pos => loadPlace({
      name: 'Ma position', admin1: '', country: `${pos.coords.latitude.toFixed(2)}, ${pos.coords.longitude.toFixed(2)}`,
      lat: pos.coords.latitude, lon: pos.coords.longitude,
    }),
    () => setStatus('localisation refusée ou impossible'),
    { timeout: 10000 },
  );
});
$('#refresh-btn').addEventListener('click', () => state.place && loadPlace(state.place, { force: true }));
$('#mode-day').addEventListener('click', () => setWeekMode('day'));
$('#mode-thirds').addEventListener('click', () => setWeekMode('thirds'));
function setWeekMode(mode) {
  state.view.weekMode = mode;
  $('#mode-day').setAttribute('aria-pressed', String(mode === 'day'));
  $('#mode-thirds').setAttribute('aria-pressed', String(mode === 'thirds'));
  renderWeek();
}
$('#cal-prev').addEventListener('click', () => shiftCalMonth(-1));
$('#cal-next').addEventListener('click', () => shiftCalMonth(1));

purgeStorage(); // vieux caches v1 + lieux sortis des récents
renderRecents();
loadPlace(lsGet('meteo:last-place', DEFAULT_PLACE)).catch(e => setStatus(`erreur : ${e.message}`));
