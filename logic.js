/* ===================== LOGIQUE PURE (testable hors navigateur) =====================
   Chargé par index.html via <script src>, et directement par les tests node. */
'use strict';

const MODELS = ['meteofrance_seamless', 'icon_seamless', 'ecmwf_ifs025', 'gfs_seamless'];
const MODEL_LABEL = {
  meteofrance_seamless: 'AROME (Météo-France)',
  icon_seamless: 'ICON (DWD)',
  ecmwf_ifs025: 'ECMWF',
  gfs_seamless: 'GFS (NOAA)',
};
const W_SHORT = { meteofrance_seamless: 1.6, icon_seamless: 1.3, ecmwf_ifs025: 1.2, gfs_seamless: 0.9 };
const W_MID   = { meteofrance_seamless: 1.0, icon_seamless: 1.0, ecmwf_ifs025: 1.6, gfs_seamless: 0.9 };

function isNum(v) { return typeof v === 'number' && isFinite(v); }

function weightsForDay(dayIndex, ctx) {
  if (ctx) return dayIndex <= 1 ? ctx.wShort : ctx.wMid;
  return dayIndex <= 1 ? W_SHORT : W_MID;
}

/**
 * Contexte de couverture des modèles selon le lieu. Hors du domaine AROME,
 * meteofrance_seamless bascule silencieusement sur ARPEGE World (global ~0.25-0.5°,
 * vérifié sur l'API) : il faut le ré-étiqueter et lui retirer son poids haute-résolution.
 * Hors du domaine ICON-EU, ICON est le modèle global (~13 km).
 */
function modelContext(lat, lon) {
  const inAROME = lat >= 37.5 && lat <= 55.4 && lon >= -12 && lon <= 16;
  const inICONEU = lat >= 29.5 && lat <= 70.5 && lon >= -23.5 && lon <= 62.5;
  const labels = { ...MODEL_LABEL };
  const wShort = { ...W_SHORT };
  let note = null;
  if (!inAROME) {
    labels.meteofrance_seamless = 'ARPEGE (Météo-France)';
    wShort.meteofrance_seamless = 0.9;
    wShort.ecmwf_ifs025 = 1.4;
    note = 'Lieu hors zone AROME (Europe de l’Ouest) : pas de modèle haute résolution, consensus basé sur les modèles globaux, ECMWF en tête.';
  }
  if (!inICONEU) wShort.icon_seamless = 1.0;
  return { labels, wShort, wMid: W_MID, note, inAROME };
}

/** Moyenne pondérée en ignorant les valeurs manquantes. pairs: [{v, w}] */
function weightedMean(pairs) {
  let s = 0, sw = 0;
  for (const p of pairs) if (isNum(p.v)) { s += p.v * p.w; sw += p.w; }
  return sw > 0 ? s / sw : null;
}

function minMax(values) {
  const xs = values.filter(isNum);
  if (!xs.length) return null;
  return { min: Math.min(...xs), max: Math.max(...xs) };
}

/** Quantile par interpolation linéaire ; xs déjà trié croissant. */
function quantile(xs, q) {
  if (!xs.length) return null;
  const pos = (xs.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return xs[lo] + (xs[hi] - xs[lo]) * (pos - lo);
}

/** Stats d'un jour d'ensemble (51 valeurs, null tolérés). */
function ensembleStats(values) {
  const xs = values.filter(isNum).sort((a, b) => a - b);
  if (!xs.length) return null;
  return { median: quantile(xs, .5), q10: quantile(xs, .1), q90: quantile(xs, .9), n: xs.length };
}

/** Fraction des membres avec précipitation >= seuil (mm). */
function wetFraction(precips, threshold = 1.0) {
  const xs = precips.filter(isNum);
  if (!xs.length) return null;
  return xs.filter(v => v >= threshold).length / xs.length;
}

function trendVerdict(pWet) {
  if (pWet === null || pWet === undefined) return { key: 'na', label: 'données manquantes' };
  if (pWet >= 0.6) return { key: 'wet', label: 'instable probable' };
  if (pWet <= 0.25) return { key: 'dry', label: 'plutôt sec' };
  return { key: 'unsure', label: 'incertain' };
}

/** Code WMO -> emoji + libellé + sévérité (pour choisir l'icône représentative). */
function wmoInfo(code) {
  const c = isNum(code) ? code : -1;
  if (c >= 95) return { emoji: '⛈️', label: c >= 96 ? 'orage avec grêle' : 'orage', sev: 9 };
  if (c === 85 || c === 86 || (c >= 71 && c <= 77)) return { emoji: '🌨️', label: 'neige', sev: 7 };
  if (c === 82 || c === 65 || c === 67) return { emoji: '🌧️', label: 'pluie forte', sev: 6 };
  if (c === 81 || c === 63 || c === 66) return { emoji: '🌧️', label: 'pluie', sev: 5 };
  if (c === 80 || c === 61) return { emoji: '🌦️', label: 'averses', sev: 4 };
  if (c >= 51 && c <= 57) return { emoji: '🌦️', label: 'bruine', sev: 3 };
  if (c === 45 || c === 48) return { emoji: '🌫️', label: 'brouillard', sev: 2 };
  if (c === 3) return { emoji: '☁️', label: 'couvert', sev: 1.5 };
  if (c === 2) return { emoji: '⛅', label: 'nuageux', sev: 1 };
  if (c === 1) return { emoji: '🌤️', label: 'peu nuageux', sev: 0.5 };
  if (c === 0) return { emoji: '☀️', label: 'ciel clair', sev: 0 };
  return { emoji: '·', label: '?', sev: -1 };
}

/** Catégorie sec/pluie d'un (code, cumul) pour mesurer l'accord entre modèles. */
function rainCategory(code, psum) {
  if (isNum(code) && code >= 95) return 'wet';
  if (isNum(psum) && psum >= 1.0) return 'wet';
  return 'dry';
}

/**
 * Consensus d'un pas horaire.
 * perModel: {model: {t, precip, prob, code, wind}} (valeurs possiblement null)
 */
function consensusPoint(perModel, weights) {
  const pairs = k => MODELS.map(m => ({ v: perModel[m] ? perModel[m][k] : null, w: weights[m] }));
  const tVals = MODELS.map(m => perModel[m] ? perModel[m].t : null);
  const stormModels = MODELS.filter(m => perModel[m] && isNum(perModel[m].code) && perModel[m].code >= 95);
  const avail = MODELS.filter(m => perModel[m] && isNum(perModel[m].t));
  // icône : catégorie majoritaire pondérée, puis code le plus sévère dans cette catégorie
  let wetW = 0, totW = 0, bestSev = -1, bestCode = null;
  for (const m of MODELS) {
    const d = perModel[m];
    if (!d || (!isNum(d.code) && !isNum(d.precip))) continue;
    const w = weights[m];
    totW += w;
    if (rainCategory(d.code, d.precip) === 'wet') wetW += w;
  }
  const majority = totW > 0 && wetW / totW >= 0.5 ? 'wet' : 'dry';
  // icône : parmi les modèles de la catégorie majoritaire, le pire code — mais si la
  // majorité est sèche, on écarte les codes pluvieux résiduels (bruine fugace d'un
  // modèle) pour ne pas afficher une icône pluie sur un jour à ~0 mm.
  let fallbackSev = Infinity, fallbackCode = null;
  for (const m of MODELS) {
    const d = perModel[m];
    if (!d || !isNum(d.code)) continue;
    if (rainCategory(d.code, d.precip) !== majority) continue;
    const sev = wmoInfo(d.code).sev;
    if (sev < fallbackSev) { fallbackSev = sev; fallbackCode = d.code; }
    if (majority === 'dry' && sev > 2) continue;
    if (sev > bestSev) { bestSev = sev; bestCode = d.code; }
  }
  if (bestCode === null) bestCode = fallbackCode;
  return {
    t: weightedMean(pairs('t')),
    tBand: minMax(tVals),
    precip: weightedMean(pairs('precip')),
    pBand: minMax(MODELS.map(m => perModel[m] ? perModel[m].precip : null)),
    prob: weightedMean(pairs('prob')),
    wind: weightedMean(pairs('wind')),
    code: bestCode,
    stormModels,
    nModels: avail.length,
  };
}

/**
 * Agrège les heures [i0, i1) d'un modèle en un segment (jour ou tiers de journée).
 * series: {t:[], precip:[], prob:[], code:[], wind:[]}
 */
function aggregateSegment(series, i0, i1) {
  const slice = k => series[k].slice(i0, i1);
  const ts = slice('t').filter(isNum);
  const ps = slice('precip').filter(isNum);
  const probs = slice('prob').filter(isNum);
  const codes = slice('code').filter(isNum);
  const winds = slice('wind').filter(isNum);
  if (!ts.length && !ps.length && !codes.length) return null;
  let worst = null, worstSev = -1;
  for (const c of codes) { const s = wmoInfo(c).sev; if (s > worstSev) { worstSev = s; worst = c; } }
  return {
    tmax: ts.length ? Math.max(...ts) : null,
    tmin: ts.length ? Math.min(...ts) : null,
    psum: ps.length ? ps.reduce((a, b) => a + b, 0) : null,
    probMax: probs.length ? Math.max(...probs) : null,
    codeWorst: worst,
    windMax: winds.length ? Math.max(...winds) : null,
    storm: codes.some(c => c >= 95),
  };
}

/**
 * Badge de fiabilité d'un jour : accord entre modèles.
 * perModelDaily: {model: {tmax, psum, storm, code}} (modèles absents -> null)
 * Retour: {level: 'good'|'warn'|'bad', label, detail}
 */
function reliability(perModelDaily, weights) {
  const avail = MODELS.filter(m => {
    const d = perModelDaily[m];
    return d && (isNum(d.tmax) || isNum(d.psum));
  });
  if (avail.length === 0) return { level: 'bad', label: 'aucune donnée', detail: '' };

  let wetW = 0, totW = 0, wetN = 0;
  for (const m of avail) {
    const d = perModelDaily[m], w = weights[m];
    totW += w;
    if (rainCategory(d.code, d.psum) === 'wet') { wetW += w; wetN++; }
  }
  const frac = Math.max(wetW, totW - wetW) / totW;
  const tmaxes = avail.map(m => perModelDaily[m].tmax).filter(isNum);
  const tSpread = tmaxes.length >= 2 ? Math.max(...tmaxes) - Math.min(...tmaxes) : null;
  const psums = avail.map(m => perModelDaily[m].psum).filter(isNum);
  const heavySplit = psums.length >= 2 && Math.max(...psums) >= 5 && Math.min(...psums) < 0.5;
  const stormN = avail.filter(m => isNum(perModelDaily[m].code) && perModelDaily[m].code >= 95).length;
  const stormSplit = stormN > 0 && stormN * 2 < avail.length; // minorité de modèles voit l'orage

  let score = 0;
  if (frac >= 0.9) score += 2; else if (frac >= 0.7) score += 1; else score -= 2;
  if (tSpread !== null) { if (tSpread <= 2) score += 1; else if (tSpread > 4) score -= 1; }
  if (heavySplit) score -= 1;
  if (stormSplit) score -= 1;

  // avec moins de 4 modèles, « accord » exige l'unanimité ET des temps serrées (score 3) ;
  // à 2 modèles ou moins on ne peut jamais être mieux que « divergent »
  const goodBar = avail.length >= 4 ? 2 : 3;
  let level = score >= goodBar ? 'good' : (score >= 0 ? 'warn' : 'bad');
  if (avail.length <= 2 && level === 'good') level = 'warn';

  const majority = wetW >= totW - wetW ? 'pluie' : 'sec';
  const detail = `${Math.max(wetN, avail.length - wetN)}/${avail.length} modèles « ${majority} »`
    + (tSpread !== null ? ` · écart Tmax ${tSpread.toFixed(1)}°` : '')
    + (avail.length < 4 ? ` · ${avail.length} modèle${avail.length > 1 ? 's' : ''} seulement` : '');
  const label = level === 'good' ? 'accord' : (level === 'warn' ? 'divergent' : 'contradictoire');
  return { level, label, detail };
}

/**
 * Éclate la réponse multi-modèles d'Open-Meteo ({temperature_2m_ecmwf_ifs025: [...], ...})
 * en séries par modèle : {times, perModel: {model: {t, precip, prob, code, wind}}}
 */
function extractHourly(hourly) {
  const perModel = {};
  const n = hourly.time.length;
  const nulls = () => new Array(n).fill(null);
  const keymap = { t: 'temperature_2m', precip: 'precipitation', prob: 'precipitation_probability', code: 'weather_code', wind: 'wind_speed_10m' };
  for (const m of MODELS) {
    const s = {};
    let any = false;
    for (const [short, api] of Object.entries(keymap)) {
      const arr = hourly[`${api}_${m}`];
      if (arr) { s[short] = arr; any = true; } else s[short] = nulls();
    }
    if (any) perModel[m] = s;
  }
  return { times: hourly.time, perModel };
}

/** Idem pour le bloc daily multi-modèles. */
function extractDaily(daily) {
  const perModel = {};
  const n = daily.time.length;
  const nulls = () => new Array(n).fill(null);
  const keymap = { tmax: 'temperature_2m_max', tmin: 'temperature_2m_min', psum: 'precipitation_sum', probMax: 'precipitation_probability_max', code: 'weather_code', windMax: 'wind_speed_10m_max' };
  for (const m of MODELS) {
    const s = {};
    let any = false;
    for (const [short, api] of Object.entries(keymap)) {
      const arr = daily[`${api}_${m}`];
      if (arr) { s[short] = arr; any = true; } else s[short] = nulls();
    }
    if (any) perModel[m] = s;
  }
  return { times: daily.time, perModel };
}

/** Membres d'ensemble : {time, precipitation_sum: [...], precipitation_sum_member01: [...]} -> [[...], [...]] par jour. */
function extractEnsemble(daily, apiVar) {
  const keys = Object.keys(daily).filter(k => k === apiVar || k.startsWith(apiVar + '_member'));
  const n = daily.time.length;
  const byDay = [];
  for (let i = 0; i < n; i++) byDay.push(keys.map(k => daily[k][i]));
  return { times: daily.time, byDay, nMembers: keys.length };
}

/* ===================== V2 : nouvelles fonctions ===================== */

/**
 * Phase de lune (calcul astronomique simplifié, précision ~quelques heures).
 * dateMs: timestamp UTC en millisecondes.
 * Retour: {phase: 0..1 (0=nouvelle, 0.5=pleine), name, emoji, illum: 0..1,
 *          nextFullMs, nextNewMs}
 */
function moonPhase(dateMs) {
  const SYNODIC = 29.530588853; // jours
  const EPOCH_NEW = Date.UTC(2000, 0, 6, 18, 14); // nouvelle lune de référence
  const days = (dateMs - EPOCH_NEW) / 86400000;
  const phase = ((days % SYNODIC) + SYNODIC) % SYNODIC / SYNODIC;
  const illum = (1 - Math.cos(2 * Math.PI * phase)) / 2;
  const seg = Math.round(phase * 8) % 8;
  const names = ['Nouvelle lune', 'Premier croissant', 'Premier quartier', 'Gibbeuse croissante',
    'Pleine lune', 'Gibbeuse décroissante', 'Dernier quartier', 'Dernier croissant'];
  const emojis = ['🌑', '🌒', '🌓', '🌔', '🌕', '🌖', '🌗', '🌘'];
  const cyclesToNext = t => { // t = phase cible (0 = nouvelle, 0.5 = pleine)
    let d = (t - phase) % 1; if (d <= 0) d += 1;
    return d * SYNODIC * 86400000;
  };
  return {
    phase, illum, name: names[seg], emoji: emojis[seg],
    nextFullMs: dateMs + cyclesToNext(0.5),
    nextNewMs: dateMs + cyclesToNext(1 - 1e-9),
  };
}

/**
 * Signaux calculés depuis le consensus (jamais présentés comme vigilance officielle).
 * input: {tmax, gustMax, rain24, uvMax, storm: {n, total, when}|null}
 * Retour: liste triée par sévérité, max non tronqué (l'app coupe à 2).
 */
function computeSignals(input) {
  const out = [];
  const { tmax, gustMax, rain24, uvMax, storm } = input;
  if (storm && storm.n > 0) {
    out.push({
      level: storm.n * 2 >= storm.total ? 'crit' : 'warn', icon: '⛈️',
      text: `Risque d'orage${storm.when ? ` ${storm.when}` : ''} - vu par ${storm.n}/${storm.total} modèles`,
    });
  }
  if (isNum(tmax) && tmax >= 36) out.push({ level: 'crit', icon: '🥵', text: `Chaleur extrême - Tmax consensus ${Math.round(tmax)}°` });
  else if (isNum(tmax) && tmax >= 33) out.push({ level: 'warn', icon: '🌡️', text: `Forte chaleur - Tmax consensus ${Math.round(tmax)}°` });
  if (isNum(rain24) && rain24 >= 20) out.push({ level: rain24 >= 50 ? 'crit' : 'warn', icon: '🌧️', text: `Pluie forte - ${Math.round(rain24)} mm attendus sous 24 h` });
  if (isNum(gustMax) && gustMax >= 60) out.push({ level: gustMax >= 90 ? 'crit' : 'warn', icon: '💨', text: `Vent fort - rafales jusqu'à ${Math.round(gustMax)} km/h` });
  if (isNum(uvMax) && uvMax >= 8) out.push({ level: 'warn', icon: '🕶️', text: `UV très élevés (indice ${Math.round(uvMax)})` });
  const rank = { crit: 0, warn: 1 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

/** Échelle EAQI (indice européen de qualité de l'air, standardisée).
    band = index 1..6 sur l'échelle sémantique partagée (--sc-N côté CSS). */
function eaqiInfo(aqi) {
  if (!isNum(aqi)) return { label: '?', color: '#8892b8', band: 0, frac: 0 };
  const bands = [
    [20, 'Bonne', '#41c9b8', 1], [40, 'Correcte', '#68c07a', 2], [60, 'Dégradée', '#e5c74a', 3],
    [80, 'Mauvaise', '#e58a4a', 4], [100, 'Très mauvaise', '#d95757', 5], [Infinity, 'Extrême', '#a34ac1', 6],
  ];
  for (const [max, label, color, band] of bands) {
    if (aqi < max || max === Infinity) return { label, color, band, frac: Math.min(1, aqi / 100) };
  }
}

/** Échelle UV (standard OMS). band = index 2..6 sur l'échelle sémantique partagée. */
function uvInfo(uv) {
  if (!isNum(uv)) return { label: '?', color: '#8892b8', band: 0, frac: 0 };
  const v = Math.round(uv);
  if (v <= 2) return { label: 'Faibles', color: '#68c07a', band: 2, frac: uv / 12 };
  if (v <= 5) return { label: 'Modérés', color: '#e5c74a', band: 3, frac: uv / 12 };
  if (v <= 7) return { label: 'Élevés', color: '#e58a4a', band: 4, frac: uv / 12 };
  if (v <= 10) return { label: 'Très élevés', color: '#d95757', band: 5, frac: uv / 12 };
  return { label: 'Extrêmes', color: '#a34ac1', band: 6, frac: Math.min(1, uv / 12) };
}

const POLLEN_TYPES = {
  alder_pollen: { fr: 'Aulne', high: 100 },
  birch_pollen: { fr: 'Bouleau', high: 300 },
  grass_pollen: { fr: 'Graminées', high: 50 },
  mugwort_pollen: { fr: 'Armoise', high: 50 },
  olive_pollen: { fr: 'Olivier', high: 200 },
  ragweed_pollen: { fr: 'Ambroisie', high: 50 },
};

/**
 * Indice pollen 0-100 (échelle indicative : 100 = seuil « fort » du type dominant).
 * values: {alder_pollen: grains/m³, ...}
 */
function pollenInfo(values) {
  let best = null;
  for (const [key, meta] of Object.entries(POLLEN_TYPES)) {
    const v = values ? values[key] : null;
    if (!isNum(v)) continue;
    const idx = Math.min(100, v / meta.high * 100);
    if (!best || idx > best.index) best = { index: idx, dominant: meta.fr, raw: v };
  }
  if (!best) return null;
  const label = best.index < 20 ? 'Faible' : best.index < 50 ? 'Modéré' : best.index < 75 ? 'Élevé' : 'Très élevé';
  return { ...best, index: Math.round(best.index), label };
}

/** Visibilité en mètres -> libellé. */
function visibilityInfo(meters) {
  if (!isNum(meters)) return null;
  const km = meters / 1000;
  const label = km >= 20 ? 'Excellente' : km >= 10 ? 'Bonne' : km >= 4 ? 'Moyenne' : 'Faible';
  return { km, label };
}

/** Tendance de pression sur ~3 h (delta hPa). */
function pressureTrendInfo(delta3h) {
  if (!isNum(delta3h)) return { label: '', arrow: '' };
  if (delta3h >= 1.5) return { label: 'Hausse rapide', arrow: '↑' };
  if (delta3h >= 0.5) return { label: 'Hausse lente', arrow: '↗' };
  if (delta3h <= -1.5) return { label: 'Chute rapide', arrow: '↓' };
  if (delta3h <= -0.5) return { label: 'Chute lente', arrow: '↘' };
  return { label: 'Stable', arrow: '→' };
}

/** Degrés -> cardinal français (16 secteurs). */
function windCardinal(deg) {
  if (!isNum(deg)) return '';
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
  return dirs[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
}

/** Échelle de Beaufort (km/h). */
function beaufort(kmh) {
  if (!isNum(kmh)) return null;
  const scale = [
    [1, 'Calme'], [5, 'Très légère brise'], [11, 'Légère brise'], [19, 'Petite brise'],
    [28, 'Jolie brise'], [38, 'Bonne brise'], [49, 'Vent frais'], [61, 'Grand frais'],
    [74, 'Coup de vent'], [88, 'Fort coup de vent'], [102, 'Tempête'], [117, 'Violente tempête'], [Infinity, 'Ouragan'],
  ];
  for (let f = 0; f < scale.length; f++) if (kmh <= scale[f][0]) return { force: f, label: scale[f][1] };
}

/**
 * Normales par jour de l'année depuis plusieurs années d'archive.
 * archive: {time: ['2016-08-13', ...], temperature_2m_max: [...], temperature_2m_min: [...], precipitation_sum: [...]}
 * Retour: Map 'MM-DD' -> {tmax, tmin, wetFreq, n}
 */
function dayOfYearNormals(archive) {
  const acc = new Map();
  const t = archive.time || [];
  for (let i = 0; i < t.length; i++) {
    const key = t[i].slice(5); // 'MM-DD'
    const tmax = archive.temperature_2m_max[i], tmin = archive.temperature_2m_min[i], p = archive.precipitation_sum[i];
    if (!isNum(tmax) && !isNum(tmin)) continue;
    if (!acc.has(key)) acc.set(key, { tmaxS: 0, tminS: 0, wet: 0, n: 0 });
    const a = acc.get(key);
    if (isNum(tmax)) a.tmaxS += tmax;
    if (isNum(tmin)) a.tminS += tmin;
    if (isNum(p) && p >= 1) a.wet++;
    a.n++;
  }
  const out = new Map();
  for (const [key, a] of acc) {
    if (!a.n) continue;
    out.set(key, { tmax: a.tmaxS / a.n, tmin: a.tminS / a.n, wetFreq: a.wet / a.n, n: a.n });
  }
  return out;
}

/**
 * Grille d'un mois calendaire (lundi -> dimanche).
 * ym: 'YYYY-MM' ; todayIso: 'YYYY-MM-DD' ;
 * pastByDate: Map iso -> {tmax, tmin, psum, code} (archive réelle) ;
 * fcByDate: Map iso -> {tmax, tmin, psum, code} (consensus prévision) ;
 * normals: Map 'MM-DD' -> {tmax, tmin, wetFreq}.
 * Retour: liste de semaines, chaque cellule {iso, day, inMonth, source, tmax, tmin, code, wetFreq}
 * source: 'past' | 'forecast' | 'normals' | 'none'
 */
function buildMonthGrid(ym, todayIso, pastByDate, fcByDate, normals) {
  const [y, m] = ym.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const startOffset = (first.getUTCDay() + 6) % 7; // lundi = 0
  const start = new Date(Date.UTC(y, m - 1, 1 - startOffset));
  const weeks = [];
  for (let w = 0; w < 6; w++) {
    const week = [];
    for (let d = 0; d < 7; d++) {
      const cur = new Date(start.getTime() + (w * 7 + d) * 86400000);
      const iso = cur.toISOString().slice(0, 10);
      const cell = {
        iso, day: cur.getUTCDate(), inMonth: cur.getUTCMonth() === m - 1,
        source: 'none', tmax: null, tmin: null, code: null, wetFreq: null,
      };
      // priorité : prévision consensus (aujourd'hui inclus) > archive > normales
      if (fcByDate.has(iso)) {
        Object.assign(cell, fcByDate.get(iso), { source: 'forecast' });
      } else if (iso <= todayIso && pastByDate.has(iso)) {
        Object.assign(cell, pastByDate.get(iso), { source: 'past' });
      } else if (iso > todayIso && normals && normals.has(iso.slice(5))) {
        const nrm = normals.get(iso.slice(5));
        Object.assign(cell, { tmax: nrm.tmax, tmin: nrm.tmin, wetFreq: nrm.wetFreq, source: 'normals' });
      }
      week.push(cell);
    }
    weeks.push(week);
    // stoppe si la semaine suivante est entièrement hors mois : si son lundi n'est
    // plus dans le mois, toute la semaine est hors mois
    const next = new Date(start.getTime() + (w + 1) * 7 * 86400000);
    if (next.getUTCMonth() !== m - 1) break;
  }
  return weeks;
}

/** Résumé d'un mois : compté sur les cellules réelles/prévues uniquement. */
function monthSummary(weeks) {
  let sunny = 0, rainy = 0, tmaxS = 0, tminS = 0, n = 0;
  for (const week of weeks) for (const c of week) {
    if (!c.inMonth || (c.source !== 'past' && c.source !== 'forecast')) continue;
    n++;
    if (isNum(c.tmax)) tmaxS += c.tmax;
    if (isNum(c.tmin)) tminS += c.tmin;
    if ((isNum(c.psum) && c.psum >= 1) || (isNum(c.code) && wmoInfo(c.code).sev >= 4)) rainy++; else sunny++;
  }
  if (!n) return null;
  return { sunny, rainy, avgHigh: tmaxS / n, avgLow: tminS / n, n };
}

const MONTHS_FR = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

/**
 * Stats de tendances sur l'archive quotidienne (~12 mois).
 * archive: {time, temperature_2m_max, temperature_2m_min, precipitation_sum, wind_speed_10m_max}
 */
function trendStats(archive) {
  const t = archive.time || [];
  if (!t.length) return null;
  const byMonth = new Map(); // 'YYYY-MM' -> acc
  const all = { tmax: [], tmin: [], precip: [], wind: [] };
  for (let i = 0; i < t.length; i++) {
    const ym = t[i].slice(0, 7);
    if (!byMonth.has(ym)) byMonth.set(ym, { tmaxS: 0, tmaxN: 0, tminS: 0, tminN: 0, p: 0, pN: 0, windS: 0, windN: 0 });
    const a = byMonth.get(ym);
    const tmax = archive.temperature_2m_max[i], tmin = archive.temperature_2m_min[i];
    const p = archive.precipitation_sum[i], w = archive.wind_speed_10m_max[i];
    if (isNum(tmax)) { a.tmaxS += tmax; a.tmaxN++; all.tmax.push(tmax); }
    if (isNum(tmin)) { a.tminS += tmin; a.tminN++; all.tmin.push(tmin); }
    if (isNum(p)) { a.p += p; a.pN++; all.precip.push(p); }
    if (isNum(w)) { a.windS += w; a.windN++; all.wind.push(w); }
  }
  let hottest = null, coldest = null, wettest = null, windiest = null;
  for (const [ym, a] of byMonth) {
    const meanMax = a.tmaxN ? a.tmaxS / a.tmaxN : null;
    const meanMin = a.tminN ? a.tminS / a.tminN : null;
    const meanWind = a.windN ? a.windS / a.windN : null;
    // pluie : en mm/jour pour ne pas pénaliser les mois partiels en début/fin d'archive
    const rainRate = a.pN >= 10 ? a.p / a.pN : null;
    if (meanMax !== null && (!hottest || meanMax > hottest.v)) hottest = { ym, v: meanMax };
    if (meanMin !== null && (!coldest || meanMin < coldest.v)) coldest = { ym, v: meanMin };
    if (rainRate !== null && (!wettest || rainRate > wettest.v)) wettest = { ym, v: rainRate };
    if (meanWind !== null && (!windiest || meanWind > windiest.v)) windiest = { ym, v: meanWind };
  }
  const monthName = e => e ? MONTHS_FR[Number(e.ym.slice(5, 7)) - 1] : '?';
  const stats = xs => xs.length ? {
    max: Math.max(...xs), min: Math.min(...xs), mean: xs.reduce((a, b) => a + b, 0) / xs.length,
  } : null;
  return {
    hottestMonth: monthName(hottest), coldestMonth: monthName(coldest),
    wettestMonth: monthName(wettest), windiestMonth: monthName(windiest),
    tmax: stats(all.tmax), tmin: stats(all.tmin), precip: stats(all.precip), wind: stats(all.wind),
  };
}

/**
 * Phrase du hero, générée depuis le consensus du jour.
 * input: {label (wmo), tmax, storm: {n, total, when}|null}
 */
function heroPhrase(input) {
  const bits = [];
  if (input.label && input.label !== '?') bits.push(input.label[0].toUpperCase() + input.label.slice(1) + '.');
  if (isNum(input.tmax)) bits.push(`Maximale d'environ ${Math.round(input.tmax)}° aujourd'hui.`);
  if (input.storm && input.storm.n > 0) bits.push(`Orage possible${input.storm.when ? ` ${input.storm.when}` : ''} (${input.storm.n}/${input.storm.total} modèles).`);
  return bits.join(' ');
}

/* Export pour les tests node (ignoré par le navigateur). */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    MODELS, MODEL_LABEL, W_SHORT, W_MID, isNum, weightsForDay, modelContext, weightedMean, minMax,
    quantile, ensembleStats, wetFraction, trendVerdict, wmoInfo, rainCategory,
    consensusPoint, aggregateSegment, reliability, extractHourly, extractDaily, extractEnsemble,
    moonPhase, computeSignals, eaqiInfo, uvInfo, POLLEN_TYPES, pollenInfo, visibilityInfo,
    pressureTrendInfo, windCardinal, beaufort, dayOfYearNormals, buildMonthGrid, monthSummary,
    MONTHS_FR, trendStats, heroPhrase,
  };
}
