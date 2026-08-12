# Sources météo fiables par horizon (recherche 2026-08-11)

Contexte : voyage Gérone (Espagne) 18-30 août, golf + plage, risque orage = bloquant.

## Le principe de base

Aucune app n'a "sa" météo : toutes affichent la sortie d'un ou plusieurs **modèles numériques**, traduite en icônes. Les divergences viennent (1) du modèle choisi, (2) de la façon dont l'app transforme une probabilité en icône (beaucoup affichent l'icône orage dès ~30% de probabilité = pessimisme systématique).

## Hiérarchie par horizon

### 0-4 jours : services officiels locaux
- **Meteocat** (Servei Meteorològic de Catalunya, meteo.cat + app METEOCAT) : Gérone est chez eux, modèles haute résolution, radar + impacts de foudre en temps réel, alertes. LA référence pour les orages convectifs catalans.
- **AEMET** (aemet.es, app "El Tiempo de AEMET") : national espagnol, prévisions par municipalité, avis officiels.

### 5-7 jours : ECMWF (modèle européen)
Référence mondiale, systématiquement meilleur que le GFS américain sur l'Europe. Accessible gratuitement via :
- **yr.no** (service météo norvégien, basé ECMWF) - le plus simple
- **Windy.com** en sélectionnant le modèle "ECMWF"
- **Meteoblue** (vue "multimodel" pour voir l'accord/désaccord entre modèles)

Fiabilité ~80% sur les températures à 7 jours, mais le JOUR exact d'un orage d'été reste incertain à cet horizon.

### 8-15 jours : PERSONNE n'est fiable
Au-delà de ~8 jours la précision tombe vers 50% (pile ou face), et au-delà de 10 jours un modèle fait en moyenne MOINS bien que la climatologie. Les "prévisions 15 jours" (AccuWeather etc.) sont du marketing. Seul usage légitime : tendances d'ensemble (ECMWF ensembles, anomalies hebdomadaires), jamais un jour précis.

## Preuve par l'exemple (Gérone, relevé du 11 août)

Comparaison ECMWF / GFS / ICON via Open-Meteo : accord correct jusqu'à J+4,
divergence totale ensuite (18/08 : ECMWF 6.6mm vs GFS et ICON 0mm ;
21/08 : ECMWF 3mm vs GFS 28mm). C'est exactement pourquoi les apps se contredisent.

API de comparaison :
`https://api.open-meteo.com/v1/forecast?latitude=41.98&longitude=2.82&daily=weather_code,precipitation_sum,precipitation_probability_max,temperature_2m_max&forecast_days=16&models=ecmwf_ifs025,gfs_seamless,icon_seamless&timezone=Europe%2FMadrid`

## Climatologie Gérone fin août (vérifié sur AEMET, normales 1981-2010, station Girona Aeropuerto)

- Août : **4,9 jours d'orage** en moyenne (juillet 3,0, septembre 3,8), 5,1 jours de pluie >= 1mm, Tmax moyenne 29,8°C.
- Soit ~1 jour sur 6 -> sur un séjour de 13 jours, espérance ~2 jours touchés, distribution irrégulière.
- Convection estivale diurne : initiations surtout **15h-19h heure locale** (études radar Pyrénées orientales).
  -> Départs golf le MATIN = risque orage très réduit.

## Nuance importante (croisement GPT, confirmé)

AEMET et Meteocat ne sont pas des modèles concurrents d'ECMWF : ce sont des services
qui POST-TRAITENT ECMWF + modèles régionaux haute résolution + expertise humaine.
Vérifié sur meteo.cat : WRF 3 km (72h) + domaine imbriqué 1,5 km (48h), initialisés
par l'IFS d'ECMWF, + un WRF recalculé toutes les 3h assimilant radar/satellite/stations.
Les pages municipales meteo.cat affichent aussi un produit 15 jours basé sur
l'ensemble ECMWF 51 membres (dispersion visible = incertitude honnête).

## Méthode pratique pour le golf

1. À J-3/J-2 : Meteocat + AEMET pour décider du programme du jour.
2. Le matin même : radar + carte de foudre de l'app METEOCAT.
3. Les orages catalans d'août = convectifs, l'après-midi, localisés, quelques heures.
   Un séjour "tout orage" affiché à J+10 n'a aucune valeur prédictive.
