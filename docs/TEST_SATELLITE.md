# Mesurer la netteté réelle de l'imagerie satellite sur le campus

Objectif : trouver le zoom au-delà duquel l'image n'apporte plus de détail (simple agrandissement de
pixels) pour le fournisseur configuré (`VITE_MAP_PROVIDER=maptiler`), puis le fixer sans modifier le code.
Ce test n'a **pas** pu être réalisé par l'équipe de développement (pas d'accès réseau aux fournisseurs).

## Méthode rapide et objective : `npm run probe:imagery` (2 minutes)
La sonde télécharge les tuiles autour du campus pour chaque niveau de zoom, mesure sur les **pixels** si le niveau
contient du détail propre ou n'est que l'agrandissement du précédent, et affiche la valeur à copier.
Elle remplace l'ancienne comparaison du poids des fichiers (jamais calibrée).

    # coordonnées du campus (Supabase ou relevé terrain) ; clés dans l'environnement du terminal
    MAPTILER_KEY=... MAPBOX_TOKEN=... npm run probe:imagery -- --lng <LNG> --lat <LAT> --preset maptiler,esri,mapbox

Lecture : colonne **verdict** (« détail réel » / « AGRANDI »), colonne **rapport** (chute du détail par rapport au niveau
précédent : 0,3–0,9 = continue ; < 0,2 = rupture), puis « Dernier niveau avec détail réel » (résolution en m/px) et la ligne
`VITE_MAP_MAXZOOM_SATELLITE=…` à définir sur Render (puis relancer un déploiement : variable lue au build).
- La comparaison finale classe les fournisseurs du plus fin au moins fin. Ne changez de fournisseur que si l'écart est net
  (≈ 2× ou plus) **et** si sa licence/son quota autorisent l'usage (Esri : service public utilisé ici pour mesurer seulement).
- Si la sonde dit « limite non atteinte », augmentez `--zmax`. Si elle dit « zone peu texturée », mauvaises coordonnées ou
  tuiles plates : vérifiez à la main avec le protocole ci-dessous.
- Elle est calibrée sur une capture satellite réelle et une pyramide synthétique (voir `src/lib/imagery-probe.ts`) : c'est
  une heuristique, la confirmation visuelle sur le campus reste la référence.
- La netteté « parfaite » (1 pixel de tuile = 1 pixel d'écran) n'existe sur un écran Retina (×2 ou ×3) que si les tuiles sont haute
  densité ; avec des tuiles classiques, chaque pixel de tuile s'étale sur 2 à 3 pixels d'écran, même au zoom recommandé.

## Protocole manuel (confirmation visuelle)
1. Ouvrez le site, passez en **Satellite**, centrez sur le campus.
2. Ouvrez les outils de développement → onglet **Réseau**, filtrez sur « Img » ou sur le nom du fournisseur.
3. Zoomez pas à pas (un niveau à la fois). À chaque niveau, notez : le niveau de zoom (`/z/x/y` dans l'URL des
   tuiles), le code HTTP (200 / 404 / 204), et si l'image gagne réellement en détail (toits, véhicules, arbres
   isolés distincts) ou devient seulement plus grosse et floue.
4. Le **dernier niveau où l'image gagne en détail** est le zoom utile `Z`.
5. Faites la même chose en **Hybride**, et sur mobile (écran haute densité : l'image paraît plus molle à
   niveau égal).
6. Fixez `VITE_MAP_MAXZOOM_SATELLITE=Z` sur Render, puis **relancez un déploiement** (variable lue au build).

## Si Z est trop bas pour l'usage (ex. < 18)
Le fournisseur n'a pas d'imagerie assez fine sur Kinshasa. Options à comparer (vérifier licence, quotas,
conditions d'usage et clé API avant tout) : Esri World Imagery, Mapbox Satellite, autre fournisseur
commercial ; ou une imagerie propre au campus (survol par drone) servie comme source personnalisée.
Aucune de ces solutions n'a été testée ici.

## Clé API
La clé de carte est visible dans le navigateur : restreignez-la à vos domaines (HTTP referrers) dans le
tableau de bord du fournisseur. Une clé qui a été partagée dans une conversation ou un document doit être
considérée comme exposée : régénérez-la et mettez à jour la variable Render.
