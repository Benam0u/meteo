# Spec v2 - Refonte UI style « MSN Météo » (validée par Benoît le 2026-08-12)

Référence visuelle : 4 captures MSN Météo (Bordeaux) fournies par Benoît.
Objectif : reprendre ce langage visuel (fond navy, cartes riches, jauges colorées,
calendrier, historique) SANS abandonner l'identité de la page : confrontation
multi-modèles, badges d'accord, honnêteté au-delà de J+6.

## Décisions validées (AskUserQuestion)

1. **Carte** : iframe embed Windy.com (radar), centrée sur le lieu. Zéro clé, composant externe assumé.
2. **J+7 à J+14 dans la barre de jours** : PAS d'icônes déterministes - médiane ensemble + % scénarios pluvieux, style intégré mais honnête.
3. **Alertes** : bandeaux « signaux calculés » depuis le consensus (canicule, orage, vent, pluie forte, UV), étiquetés comme calculés - jamais « vigilance officielle ».

## Nouvelles sources (vérifiées 2026-08-12)

- Forecast API : current/hourly étendus (relative_humidity_2m, dew_point_2m, pressure_msl,
  visibility, uv_index, wind_direction_10m, wind_gusts_10m, cloud_cover) + daily uv_index_max.
- **Air Quality API** (air-quality-api.open-meteo.com) : european_aqi + polluants + 6 pollens
  (aulne, bouleau, graminées, armoise, olivier, ambroisie) - couverture Europe.
- **Archive API** (archive-api.open-meteo.com) : ERA5 jusqu'à AUJOURD'HUI (0 jour de retard vérifié) ;
  12 mois d'historique en 1 appel ; normales = moyenne des 10 années précédentes par jour de l'année.
- Windy embed : https://embed.windy.com/embed2.html?lat=..&lon=..&overlay=radar...

## Architecture v2

Multi-fichiers (fini le single-file, le repo est déjà le vecteur de déploiement) :
- `index.html` : shell + sections.
- `style.css` : thème navy sombre PAR DÉFAUT + thème clair auto (prefers-color-scheme).
- `logic.js` : logique pure (v1 + v2), export node pour les tests -> les tests le chargent directement.
- `app.js` : fetch + rendu.
Fonctionne toujours en file:// et sur GitHub Pages (chemins relatifs).

## Palette (validée au validateur dataviz)

- Navy (défaut) : page #141931, surface #1e2547, surface-2 #283056, ink #f2f4fb,
  ink-2 #b8c0dc, muted #8892b8 ; temp #cc7418, pluie #3a83d6 (ALL CHECKS PASS sur #1e2547).
- Clair : palette v1 déjà validée (temp #eb6834, pluie #2a78d6 sur #fcfcfb).
- Échelles sémantiques standardisées (exception rainbow documentée dataviz) : UV (vert→violet)
  et EAQI (cyan→pourpre), toujours avec libellé texte.

## Sections (ordre de la page)

1. **Header** : recherche (inchangée) + bandeaux « signaux calculés ».
2. **Hero météo actuelle** : gros emoji + T° géante + libellé + ressenti + phrase générée
   (Tmax du jour, risque d'orage éventuel avec décompte de modèles) + rangée de métriques
   (IQA, vent, humidité, visibilité, pression, point de rosée).
3. **Barre de jours J0→J+14** : J0-J6 = emoji + Tmax/Tmin consensus + pastille badge accord ;
   J7-14 = médiane + % scénarios pluvieux, style « ens. » assombri. Clic = scroll vers la section détail.
4. **Vue d'ensemble 48 h** : pills de variable (Température / Précipitations / Vent / Humidité /
   Pression / UV / Nuages), rangée d'icônes+T° toutes les 2 h, aire en dégradé, bande de désaccord
   (température), repères lever/coucher du soleil, strip proba pluie, marqueur maintenant.
   Tableau accessible conservé.
5. **Grille de 12 tuiles conditions** : Température (sparkline 24 h + texte), Ressentie,
   Couverture nuageuse, Précipitations 24 h, Vent (boussole + rafales), Humidité (barres + rosée),
   UV (jauge arc + heure du max), IQA (jauge arc + polluant dominant), Pollen (jauge + allergène
   dominant), Visibilité, Pression (sparkline + tendance 3 h), Lune (phase calculée + prochaine
   pleine/nouvelle). Textes descriptifs générés depuis les données.
6. **La semaine** (restylée, fonctionnel inchangé) : cartes J0-J6, badges accord/divergent/
   contradictoire, éventail pluie si désaccord, tiers de journée, détail par modèle.
7. **Tendance J+7 à J+14** (restylée) : plume ensemble + % scénarios + verdicts.
8. **Carte radar** : iframe Windy, bouton pour l'activer (lazy - pas de chargement au premier paint).
9. **Calendrier mensuel** : navigation par mois ; passé = archive ERA5 (réel), 16 prochains jours =
   consensus prévision, au-delà = normales 10 ans assombries et étiquetées « norm. » ;
   aujourd'hui surligné ; résumé du mois (jours ensoleillés/pluie, moyennes).
10. **Tendances 12 mois** : pills Température / Précipitations / Vent ; historique ERA5 +
    16 jours de prévision en pointillés ; tableaux « mois le plus chaud/froid/humide/venteux »
    et « résumé quotidien max/moyenne/min ».
11. **Méthode** (mise à jour signaux calculés + normales) + footer sources.

## Signaux calculés (seuils)

canicule Tmax cons. >= 36 ; forte chaleur >= 33 ; orage : >= 1 modèle code 95+ sous 48 h
(avec décompte n/m et plage horaire) ; vent : rafales cons. >= 60 km/h ; pluie forte :
cumul 24 h cons. >= 20 mm ; UV très élevé : uv_index_max >= 8. Bandeau : max 2, les plus
sévères, libellé « signal calculé depuis les modèles - pas une vigilance officielle ».

## Caches localStorage (clé versionnée v2)

- fc/cur/ens/aq : TTL 30 min (comme v1).
- archive 12 mois : TTL 24 h. Normales 10 ans : TTL 7 jours. Par lieu arrondi 3 décimales.

## Qualité

- logic.js testé sous node.exe (suite v1 conservée + lune/signaux/labels/calendrier/stats).
- Captures Edge headless (800 px) par étape ; review multi-agents avant déploiement.
- Les règles dataviz v1 restent : un seul axe par plot, tooltips qui ne gatent pas,
  légendes, textes en tokens, hit targets, thème double.
