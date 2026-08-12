# Météo fiable - consensus multi-modèles

Page web statique (zéro framework, zéro clé API) qui confronte plusieurs modèles
météo au lieu de faire confiance à une seule app - avec une UI type dashboard :

- **Signaux calculés** (canicule, orage, vent, pluie, UV) depuis le consensus -
  clairement étiquetés « pas une vigilance officielle ».
- **Météo actuelle** : hero + 12 tuiles (jauges UV/EAQI/pollen, boussole vent,
  sparklines, phase de lune, visibilité, pression...).
- **Prochaines 48 h** : 8 variables au choix, consensus pondéré de 4 modèles -
  AROME/Météo-France > ICON/DWD > ECMWF > GFS/NOAA - avec bande de désaccord,
  lever/coucher du soleil, nuits ombrées.
- **Barre de 15 jours** : J0-J6 en consensus + pastille d'accord ; J+7-14
  en mode ensemble (médiane + % de scénarios) - jamais de fausse icône précise.
- **La semaine** (J0-J6, par jour ou matin/après-midi/soir) : badge d'accord
  entre modèles (accord / divergent / contradictoire), éventail de pluie en cas
  de désaccord, risque d'orage avec décompte des modèles.
- **Tendance J+7 à J+14** : uniquement l'ensemble ECMWF 51 membres
  (médiane, bande 10-90 %, % de scénarios pluvieux).
- **Carte radar** Windy.com à la demande.
- **Calendrier mensuel** : passé = relevés ERA5 réels, 16 jours = prévision
  consensus, au-delà = normales des 10 dernières années (assombries).
- **Tendances 12 mois** : historique ERA5 + prévision en pointillés + stats.

Données : [Open-Meteo](https://open-meteo.com) (forecast multi-modèles, ensemble,
air quality/pollens CAMS, archive ERA5, géocodage). La hiérarchie des sources
vient d'une comparaison documentée dans [METEO_SOURCES.md](METEO_SOURCES.md).

## Utilisation

- En ligne : ouvrir la page GitHub Pages du repo.
- En local : ouvrir `index.html` dans un navigateur (fonctionne en `file://`).

Recherche de lieu multilingue, lieux récents mémorisés, géolocalisation,
cache 30 min, thème sombre/clair automatique, mobile-first.

## Développement

- `logic.js` : logique pure (consensus, badges, verdicts, lune, signaux,
  calendrier, stats) - testée sous Node. `app.js` : fetch + rendu.
  `style.css` : thème navy par défaut + clair auto.
- Tests : `tests/run-tests.sh` (sous WSL, utilise `node.exe` de Windows).
- Specs : `docs/superpowers/specs/` (v1 + v2).
