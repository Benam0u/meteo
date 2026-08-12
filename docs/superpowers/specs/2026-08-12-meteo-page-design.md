# Spec - Page météo multi-sources (validée par Benoît le 2026-08-12)

## But

Une page web où Benoît tape un lieu et obtient la météo la plus fiable possible,
en confrontant plusieurs modèles au lieu de faire confiance à une seule app.
Trois horizons, trois traitements différents (issus de la recherche documentée
dans `METEO_SOURCES.md`) :

1. **Aujourd'hui (48 h, heure par heure)** - consensus multi-modèles haute résolution.
2. **La semaine (J0-J6)** - par jour + découpage matin/après-midi/soir, badge de fiabilité.
3. **Tendance 8-15 jours** - UNIQUEMENT l'ensemble ECMWF 51 membres, verdicts honnêtes.

Cas d'usage moteur : golf à Gérone, l'orage est bloquant -> le risque orage est
mis en avant partout.

## Contraintes validées

- **Un seul fichier `index.html`** (HTML + CSS + JS vanilla inline, zéro dépendance,
  zéro clé API). Marche en local (`file://`) ET sur GitHub Pages.
- **Hébergement** : repo public `Benam0u/meteo`, GitHub Pages sur main,
  + copie locale utilisable dans `~/claude/Weather/`.
- Français, mobile-first (usage téléphone en voyage), thème sombre/clair auto.

## Sources de données (vérifiées le 2026-08-12, CORS ouvert, gratuit sans clé)

| API | URL | Usage |
|---|---|---|
| Géocodage | `geocoding-api.open-meteo.com/v1/search?name=X&count=6&language=fr` | recherche de lieu multilingue |
| Prévision multi-modèles | `api.open-meteo.com/v1/forecast` avec `models=meteofrance_seamless,icon_seamless,ecmwf_ifs025,gfs_seamless` | sections 1 et 2 |
| Ensemble | `ensemble-api.open-meteo.com/v1/ensemble` avec `models=ecmwf_ifs025`, daily tmax/tmin/precip, 16 jours | section 3 (51 membres vérifiés) |

Variables horaires : temperature_2m, apparent_temperature, precipitation,
precipitation_probability, weather_code, wind_speed_10m, wind_gusts_10m, cloud_cover.
Variables journalières : weather_code, temperature_2m_max/min, precipitation_sum,
precipitation_probability_max, wind_speed_10m_max.

Notes vérifiées : `meteofrance_seamless` (AROME) ne renvoie PAS precipitation_probability
(null) et s'arrête vers J+4 ; ICON s'arrête vers J+7 ; les horizons plus longs
n'ont qu'ECMWF (J+15) et GFS (J+16). La logique tolère les null/absents.

## Logique de confrontation (cœur du produit)

Fonctions PURES (testables) dans un bloc `<script id="logic">` extractible :

- **Poids par horizon** :
  - 0-48 h : meteofrance (AROME) 1.6 > icon 1.3 > ecmwf 1.2 > gfs 0.9
  - J2-J6 : ecmwf 1.6 > icon 1.0 = meteofrance 1.0 > gfs 0.9
  - J7+ : aucun déterministe, ensemble seul.
- **Consensus température/vent** = moyenne pondérée des modèles disponibles ;
  bande d'incertitude = min..max inter-modèles.
- **Pluie** : quantité = moyenne pondérée ; probabilité = moyenne des
  precipitation_probability disponibles (déjà ensemblistes côté Open-Meteo).
- **Orage** : si weather_code >= 95 chez >= 1 modèle -> flag "risque orage"
  avec le décompte de modèles qui le voient (ex. « 2/4 modèles »).
- **Badge de fiabilité par jour (semaine)** : score composite depuis
  (a) l'accord sur la catégorie sec/pluie/orage (fraction majoritaire),
  (b) la dispersion des cumuls de pluie, (c) l'écart de Tmax inter-modèles.
  vert = accord fort, orange = divergence, rouge = contradiction franche.
- **Verdicts 8-15 j** (par jour, depuis les 51 membres) :
  pWet = fraction des membres avec precip_sum >= 1 mm.
  pWet >= 0.6 -> « instable probable » ; pWet <= 0.25 -> « plutôt sec » ;
  sinon -> « incertain ». Température = médiane + bande q10-q90.
  Aucun pictogramme météo déterministe dans cette section.

## Interface

- Barre de recherche (géocodage, suggestions), lieux récents en localStorage,
  Gérone par défaut au premier lancement.
- Section 1 : graphique 48 h (courbe T° consensus + bande min-max, barres de pluie,
  icônes WMO en emoji, vent), défilable/responsive.
- Section 2 : cartes par jour J0-J6, toggle « par jour / matin-aprem-soir »
  (tiers = 6-12 h / 12-18 h / 18-24 h agrégés depuis l'horaire), badge fiabilité,
  ligne orage visible quand risque.
- Section 3 : plume de température (médiane + bande q10-q90), barres de
  % scénarios pluvieux, verdict texte par jour, opacité décroissante avec l'horizon.
- Section dépliable « Comment c'est calculé » : résumé de la hiérarchie des
  sources et un lien mental vers METEO_SOURCES.md (contenu inline, pas de lien fichier).
- Bandeau d'état : « actualisé à HH:MM », erreurs réseau claires par API,
  modèle manquant signalé sans bloquer le reste.
- Cache localStorage par lieu (TTL 30 min) pour recharger vite et ménager l'API.

## Gestion d'erreurs

- Chaque appel API en try/catch indépendant : le géocodage qui échoue affiche
  un message dans la barre ; la prévision qui échoue affiche une carte d'erreur
  dans SA section ; l'ensemble qui échoue n'empêche pas les sections 1-2.
- Lieu hors couverture AROME/ICON : la page continue avec les modèles restants
  et le signale discrètement.

## Tests

- Les fonctions du bloc `<script id="logic">` sont extraites par
  `tests/run-tests.sh` (sed entre marqueurs) et exécutées avec des assertions
  via `node.exe` (Node Windows, accessible depuis WSL, script passé par stdin).
- Cas couverts : consensus pondéré (avec modèles manquants/null), catégorisation
  WMO, badge fiabilité (accord/divergence/contradiction), agrégation en tiers de
  journée, verdicts d'ensemble (sec/instable/incertain), décompte orage.
- Test visuel final par Benoît (PC + téléphone).

## Étapes d'implémentation

1. Lire le skill `dataviz` avant tout code de graphique.
2. Écrire `index.html` (logique pure d'abord, puis fetch/orchestration, puis rendu).
3. Écrire et passer les tests node.
4. Review multi-agents (bugs JS, usage API, UX mobile, honnêteté statistique) + fixes.
5. Repo `Benam0u/meteo` public, push, activer Pages, livrer URL + chemin local.
