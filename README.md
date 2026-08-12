# Météo fiable - consensus multi-modèles

Page web statique (un seul fichier, zéro dépendance, zéro clé API) qui confronte
plusieurs modèles météo au lieu de faire confiance à une seule app :

- **Prochaines 48 h** (heure par heure) : consensus pondéré de 4 modèles -
  AROME/Météo-France > ICON/DWD > ECMWF > GFS/NOAA - avec bande de désaccord.
- **La semaine** (J0-J6, par jour ou matin/après-midi/soir) : ECMWF en tête,
  badge d'accord entre modèles (accord / divergent / contradictoire),
  risque d'orage avec décompte des modèles qui le voient.
- **Tendance J+7 à J+14** : uniquement l'ensemble ECMWF 51 membres
  (médiane, bande 10-90 %, % de scénarios pluvieux) - parce qu'à cet horizon,
  aucun modèle déterministe ne bat la climatologie.

Données : [Open-Meteo](https://open-meteo.com) (prévisions multi-modèles,
ensemble, géocodage). La hiérarchie des sources vient d'une comparaison
documentée dans [METEO_SOURCES.md](METEO_SOURCES.md).

## Utilisation

- En ligne : ouvrir la page GitHub Pages du repo.
- En local : ouvrir `index.html` dans un navigateur (fonctionne en `file://`).

Recherche de lieu multilingue, lieux récents mémorisés, géolocalisation,
cache 30 min, thème sombre/clair automatique, mobile-first.

## Développement

- La logique de confrontation (consensus, badges, verdicts) est en fonctions
  pures dans le bloc `<script id="logic">` de `index.html`.
- Tests : `tests/run-tests.sh` (extrait le bloc logic et le lance sous Node -
  sous WSL, utilise `node.exe` de Windows).
- Spec : `docs/superpowers/specs/2026-08-12-meteo-page-design.md`.
