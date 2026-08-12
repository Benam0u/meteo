/* Tests des fonctions pures de index.html (concaténé après le bloc logic par run-tests.sh). */
'use strict';

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; }
  else { failed++; console.error(`FAIL  ${name}`); }
}
function close(a, b, eps = 1e-9) { return typeof a === 'number' && Math.abs(a - b) < eps; }

/* ---- weightedMean ---- */
check('weightedMean basique', close(weightedMean([{ v: 10, w: 1 }, { v: 20, w: 3 }]), 17.5));
check('weightedMean ignore null', close(weightedMean([{ v: 10, w: 1 }, { v: null, w: 3 }]), 10));
check('weightedMean tout null -> null', weightedMean([{ v: null, w: 1 }]) === null);
check('weightedMean vide -> null', weightedMean([]) === null);

/* ---- minMax ---- */
check('minMax', JSON.stringify(minMax([3, null, 1, 7])) === JSON.stringify({ min: 1, max: 7 }));
check('minMax vide -> null', minMax([null, undefined]) === null);

/* ---- quantile / ensembleStats ---- */
check('quantile médiane impaire', close(quantile([1, 2, 3, 4, 5], .5), 3));
check('quantile médiane paire', close(quantile([1, 2, 3, 4], .5), 2.5));
const es = ensembleStats([5, 1, 3, null, 2, 4]);
check('ensembleStats médiane', close(es.median, 3));
check('ensembleStats n', es.n === 5);
check('ensembleStats q10<=q90', es.q10 <= es.median && es.median <= es.q90);
check('ensembleStats vide -> null', ensembleStats([null]) === null);

/* ---- wetFraction ---- */
check('wetFraction 2/4', close(wetFraction([0, 0.5, 2, 5]), 0.5));
check('wetFraction seuil', close(wetFraction([0.5, 2], 2), 0.5));
check('wetFraction null exclus', close(wetFraction([null, 3]), 1));
check('wetFraction vide -> null', wetFraction([null]) === null);

/* ---- trendVerdict ---- */
check('verdict wet a 0.6', trendVerdict(0.6).key === 'wet');
check('verdict dry a 0.25', trendVerdict(0.25).key === 'dry');
check('verdict unsure a 0.4', trendVerdict(0.4).key === 'unsure');
check('verdict na', trendVerdict(null).key === 'na');

/* ---- wmoInfo / rainCategory ---- */
check('wmo 95 orage', wmoInfo(95).emoji === '⛈️' && wmoInfo(95).sev === 9);
check('wmo 0 clair', wmoInfo(0).sev === 0);
check('wmo null inconnu', wmoInfo(null).sev === -1);
check('rainCategory orage sans pluie', rainCategory(96, 0) === 'wet');
check('rainCategory pluie 1.2mm', rainCategory(3, 1.2) === 'wet');
check('rainCategory 0.3mm -> dry', rainCategory(61, 0.3) === 'dry');

/* ---- weightsForDay ---- */
check('poids J0/J1 = court terme', weightsForDay(0) === W_SHORT && weightsForDay(1) === W_SHORT);
check('poids J2+ = ECMWF prioritaire', weightsForDay(2) === W_MID && W_MID.ecmwf_ifs025 > W_MID.icon_seamless);

/* ---- modelContext ---- */
{
  const girona = modelContext(41.98, 2.82);
  check('contexte Gérone = zone AROME', girona.inAROME === true && girona.note === null);
  check('contexte Gérone : poids AROME intact', girona.wShort.meteofrance_seamless === 1.6);
  check('contexte Gérone : label AROME', girona.labels.meteofrance_seamless.includes('AROME'));
  const tokyo = modelContext(35.68, 139.69);
  check('contexte Tokyo : relabel ARPEGE', tokyo.labels.meteofrance_seamless.includes('ARPEGE'));
  check('contexte Tokyo : MF déclassé, ECMWF en tête', tokyo.wShort.meteofrance_seamless === 0.9 && tokyo.wShort.ecmwf_ifs025 > tokyo.wShort.icon_seamless);
  check('contexte Tokyo : note affichée', typeof tokyo.note === 'string' && tokyo.note.length > 0);
  check('contexte Tokyo : ICON global déclassé', tokyo.wShort.icon_seamless === 1.0);
  check('weightsForDay respecte le contexte', weightsForDay(0, tokyo) === tokyo.wShort && weightsForDay(3, tokyo) === tokyo.wMid);
}

/* ---- consensusPoint ---- */
const pm = {
  meteofrance_seamless: { t: 20, precip: 0, prob: null, code: 1, wind: 10 },
  icon_seamless: { t: 22, precip: 0, prob: 10, code: 2, wind: 12 },
  ecmwf_ifs025: { t: 24, precip: 0.2, prob: 20, code: 3, wind: 14 },
  gfs_seamless: { t: 30, precip: 8, prob: 80, code: 95, wind: 30 },
};
const cp = consensusPoint(pm, W_SHORT);
{
  const expT = (20 * 1.6 + 22 * 1.3 + 24 * 1.2 + 30 * 0.9) / (1.6 + 1.3 + 1.2 + 0.9);
  check('consensus t pondéré', close(cp.t, expT));
  check('consensus bande', cp.tBand.min === 20 && cp.tBand.max === 30);
  check('consensus prob ignore MF null', close(cp.prob, (10 * 1.3 + 20 * 1.2 + 80 * 0.9) / (1.3 + 1.2 + 0.9)));
  check('consensus orage listé', cp.stormModels.length === 1 && cp.stormModels[0] === 'gfs_seamless');
  check('consensus pBand = éventail pluie', cp.pBand.min === 0 && cp.pBand.max === 8);
  check('consensus icône = majorité sèche', cp.code === 3); // pire code de la catégorie majoritaire (sec)
  check('consensus nModels', cp.nModels === 4);
}
{
  const pm2 = { ecmwf_ifs025: { t: 18, precip: 5, prob: 70, code: 63, wind: 20 } };
  const cp2 = consensusPoint(pm2, W_MID);
  check('consensus 1 modèle', close(cp2.t, 18) && cp2.code === 63 && cp2.nModels === 1);
}
{ // jour sec : la bruine résiduelle d'un modèle ne doit pas fixer l'icône
  const pm3 = {
    icon_seamless: { t: 28, precip: 0.4, prob: 15, code: 61, wind: 10 },  // dry (0.4 mm) mais code averses
    ecmwf_ifs025: { t: 29, precip: 0, prob: 5, code: 1, wind: 10 },
    gfs_seamless: { t: 28, precip: 0, prob: 10, code: 2, wind: 10 },
  };
  const cp3 = consensusPoint(pm3, W_MID);
  check('consensus icône sèche ignore bruine résiduelle', cp3.code === 2);
}
{ // tous les modèles secs n'ont que des codes pluvieux -> fallback honnête sur le moins sévère
  const pm4 = {
    ecmwf_ifs025: { t: 29, precip: 0.5, prob: 30, code: 61, wind: 10 },
    gfs_seamless: { t: 28, precip: 0.3, prob: 25, code: 80, wind: 10 },
  };
  const cp4 = consensusPoint(pm4, W_MID);
  check('consensus fallback bruine générale', cp4.code === 61 || cp4.code === 80);
}

/* ---- aggregateSegment ---- */
const series = {
  t: [10, 12, 18, 16, null, 14],
  precip: [0, 0.5, 2, 0, 0, null],
  prob: [5, 30, 60, 10, null, null],
  code: [1, 61, 95, 3, null, null],
  wind: [5, 10, 25, 8, null, null],
};
const seg = aggregateSegment(series, 0, 4);
check('segment tmax/tmin', seg.tmax === 18 && seg.tmin === 10);
check('segment psum', close(seg.psum, 2.5));
check('segment probMax', seg.probMax === 60);
check('segment orage', seg.storm === true);
check('segment codeWorst = 95', seg.codeWorst === 95);
check('segment vide -> null', aggregateSegment({ t: [null], precip: [null], prob: [null], code: [null], wind: [null] }, 0, 1) === null);

/* ---- reliability ---- */
function day(tmax, psum, code) { return { tmax, tmin: tmax - 10, psum, probMax: null, code, storm: isNum(code) && code >= 95 }; }
{ // 4 modèles secs, temps serrées -> accord
  const r = reliability({
    meteofrance_seamless: day(28, 0, 1), icon_seamless: day(28.5, 0, 2),
    ecmwf_ifs025: day(29, 0.1, 1), gfs_seamless: day(28, 0, 0),
  }, W_SHORT);
  check('fiabilité accord', r.level === 'good');
}
{ // 2 pluie vs 2 sec -> contradictoire
  const r = reliability({
    meteofrance_seamless: day(28, 12, 63), icon_seamless: day(27, 8, 61),
    ecmwf_ifs025: day(29, 0, 1), gfs_seamless: day(30, 0, 0),
  }, W_SHORT);
  check('fiabilité contradictoire', r.level === 'bad');
}
{ // 3 secs + 1 orage minoritaire -> pénalité stormSplit => pas "accord"
  const r = reliability({
    meteofrance_seamless: day(28, 0, 1), icon_seamless: day(28, 0, 1),
    ecmwf_ifs025: day(28.5, 0.2, 2), gfs_seamless: day(29, 6, 95),
  }, W_MID);
  check('fiabilité orage minoritaire != accord', r.level !== 'good');
}
{ // 2 modèles seulement, d'accord -> plafonné à divergent
  const r = reliability({
    ecmwf_ifs025: day(25, 0, 1), gfs_seamless: day(25.5, 0, 1),
  }, W_MID);
  check('fiabilité 2 modèles plafonnée', r.level === 'warn');
  check('fiabilité détail mentionne 2 modèles', r.detail.includes('2 modèle'));
}
{ // aucune donnée
  const r = reliability({}, W_MID);
  check('fiabilité sans données', r.level === 'bad');
}
{ // 3 modèles unanimes et serrés -> accord possible (mais exigeant)
  const r = reliability({
    icon_seamless: day(28, 0, 1), ecmwf_ifs025: day(28.5, 0, 1), gfs_seamless: day(29, 0, 0),
  }, W_MID);
  check('fiabilité 3 modèles unanimes = accord', r.level === 'good');
  check('fiabilité 3 modèles : compte affiché', r.detail.includes('3 modèles'));
}
{ // 3 modèles dont 1 en désaccord -> jamais « accord »
  const r = reliability({
    icon_seamless: day(28, 0, 1), ecmwf_ifs025: day(28.5, 0, 1), gfs_seamless: day(29, 3, 61),
  }, W_MID);
  check('fiabilité 3 modèles non unanimes = divergent', r.level === 'warn');
}

/* ---- extractHourly / extractDaily ---- */
const hourlyJson = {
  time: ['2026-08-18T00:00', '2026-08-18T01:00'],
  temperature_2m_ecmwf_ifs025: [20, 21],
  precipitation_ecmwf_ifs025: [0, 0.3],
  weather_code_ecmwf_ifs025: [1, 61],
  wind_speed_10m_ecmwf_ifs025: [5, 6],
  temperature_2m_gfs_seamless: [22, 23],
  precipitation_gfs_seamless: [0, 0],
  precipitation_probability_gfs_seamless: [10, 20],
  weather_code_gfs_seamless: [0, 0],
  wind_speed_10m_gfs_seamless: [7, 8],
};
const eh = extractHourly(hourlyJson);
check('extractHourly modèles présents', !!eh.perModel.ecmwf_ifs025 && !!eh.perModel.gfs_seamless);
check('extractHourly modèle absent exclu', !eh.perModel.meteofrance_seamless && !eh.perModel.icon_seamless);
check('extractHourly valeurs', eh.perModel.ecmwf_ifs025.t[1] === 21);
check('extractHourly var manquante -> nulls', eh.perModel.ecmwf_ifs025.prob.length === 2 && eh.perModel.ecmwf_ifs025.prob[0] === null);

const dailyJson = {
  time: ['2026-08-18'],
  temperature_2m_max_ecmwf_ifs025: [29], temperature_2m_min_ecmwf_ifs025: [18],
  precipitation_sum_ecmwf_ifs025: [6.6], precipitation_probability_max_ecmwf_ifs025: [41],
  weather_code_ecmwf_ifs025: [80], wind_speed_10m_max_ecmwf_ifs025: [20],
};
const ed = extractDaily(dailyJson);
check('extractDaily', ed.perModel.ecmwf_ifs025.psum[0] === 6.6 && ed.perModel.ecmwf_ifs025.code[0] === 80);

/* ---- extractEnsemble ---- */
const ensJson = {
  time: ['2026-08-19', '2026-08-20'],
  precipitation_sum: [0, 2],
  precipitation_sum_member01: [1, 3],
  precipitation_sum_member02: [0, 0],
};
const ee = extractEnsemble(ensJson, 'precipitation_sum');
check('extractEnsemble nMembers', ee.nMembers === 3);
check('extractEnsemble byDay', JSON.stringify(ee.byDay[1]) === JSON.stringify([2, 3, 0]));

/* ---- bilan ---- */
console.log(`\n${passed} tests OK, ${failed} échec(s)`);
if (failed > 0) process.exit(1);
