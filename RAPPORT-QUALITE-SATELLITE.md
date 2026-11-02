# HEC Localisation — Audit et correction de la qualité satellite

## 1. Conclusion en trois lignes
- **Établi par mesure** : le flou vient d'un **agrandissement des pixels de l'imagerie** (pas de CSS, pas de bug d'affichage ponctuel). Le code autorisait de plus **un niveau d'agrandissement évitable** pour les sources en tuiles de 256 px (défaut corrigé), et un écran iPhone étale chaque pixel de tuile sur **3 pixels d'écran**.
- **Non mesurable depuis mon environnement** : la résolution réelle de l'imagerie fournie sur le campus. Aucun fournisseur (MapTiler, Esri, Mapbox) n'est joignable ici. **Je ne peux donc pas affirmer que la qualité est améliorée sur votre carte réelle.**
- **Ce qui la déterminera** : une commande de 2 minutes que vous lancez avec vos clés (`npm run probe:imagery`), validée ici de bout en bout sur des fournisseurs fictifs, qui donne la résolution native, le zoom net à configurer, et compare les fournisseurs.

## 2. Ce que j'ai observé (vos fichiers)
- Vidéo : l'image reste détaillée (toitures colorées) à zoom moyen, puis devient molle en zoomant davantage ; elle redevient nette en dézoomant. C'est la signature d'un agrandissement. (Mon essai de situer le seuil exact à partir de la vidéo est **inconcluant** : le contenu de l'image change et des tuiles de niveau inférieur sont affichées pendant le chargement sur LTE. Je n'en tire aucun chiffre.)
- Capture floue : motif périodique de ≈ 37 px (242× la médiane du spectre) absent de la capture nette, compatible avec des blocs JPEG de tuile agrandis ; il ne permet pas de dire si l'agrandissement est fait par la carte ou déjà dans l'image du fournisseur.
- Ordre de grandeur : au zoom de carte 19, **1 pixel d'écran couvre ≈ 0,15 m** au campus. Avec une imagerie native de 0,5 à 1 m/px, chaque pixel source est agrandi de 3 à 7 fois. Le code documente une imagerie MapTiler de 1 à 2 m/px (affirmation de l'équipe précédente, **non vérifiée par moi**) : si elle se confirme, le plafond actuel (zoom 19) est 2 à 3 niveaux trop haut, ce qui correspond à vos captures.

## 3. Causes, une par une
| Cause | Statut | Preuve |
|---|---|---|
| **Résolution de l'imagerie fournie** | probable, **non mesurée** | dépend du fournisseur effectif sur Render (non vérifiable ici) ; sonde fournie |
| **Plafond de zoom ignorant `tileSize`** | **défaut prouvé et corrigé** (effet réel seulement si la source est en tuiles de 256 px, ce que je n'ai pas pu vérifier) | MapLibre 4.7.1 réel : source maxzoom 17 en 256 px → pixels agrandis ×2 (netteté 0,50) dès le zoom de carte 17 ; en 512 px dès 18 |
| **Rendu mobile (écran ×3)** | **prouvé, non corrigé** (option évaluée, coûteuse) | même à la limite exacte, netteté 0,33 sur iPhone 13 émulé (tuile non haute densité) |
| Tuiles manquantes / quota / erreurs réseau | non observé | aucune erreur de tuile visible dans vos captures ; la sonde diagnostique 401/403/404/429/réseau. (La bannière « lieux publics (502) » vue sur vos captures concerne un autre service et n'affecte pas l'imagerie.) |

## 4. Corrections apportées
1. **`src/lib/map-resilience.ts`** — `effectiveMaxZoom` accepte maintenant `{ maxzoom, tileSize }` et exprime la limite en zoom de carte : `maxzoom − log2(512 / tileSize)` (nouvelle `tileZoomOffset`). Les anciens appels (nombre seul) se comportent comme avant.
2. **`src/components/CampusMap.tsx`** — transmet `maxzoom` **et** `tileSize` de chaque source raster.
3. **`src/lib/imagery-probe.ts`, `src/lib/imagery-probe-run.ts` (nouveau), `scripts/probe-imagery.ts`** — sonde réécrite : mesure sur les pixels (FFT, part d'énergie au-delà de la moitié de Nyquist), détection de **rupture** entre niveaux successifs (seuils : < 0,2 rupture, ≥ 0,28 continuité, plancher 0,003), résolution en m/px, zoom de carte net, comparaison multi-fournisseurs, diagnostic d'accès. Remplace l'ancienne heuristique « poids des fichiers » jamais calibrée. Clés lues dans l'environnement, jamais affichées ni écrites.
4. **Documentation** : `docs/TEST_SATELLITE.md`, `.env.example` (unité de `VITE_MAP_MAXZOOM_SATELLITE` = zoom de carte, variables de clés de la sonde).
5. **Dépendances de développement** : `jpeg-js`, `pngjs`, `@types/pngjs` (JavaScript pur, aucune dépendance existante modifiée).
Non modifié : coordonnées des lieux, fournisseur, MapLibre/MapTiler, base, itinéraires. Aucun CSS ni agrandissement artificiel. **Plafond par défaut (19) inchangé** : il ne peut être fixé honnêtement qu'avec la mesure de votre imagerie.

## 5. Fournisseur et résolution réellement disponibles
- Fournisseur configuré par défaut dans le code : MapTiler (style satellite). Ce qui tourne sur Render dépend de vos variables d'environnement (je n'y ai pas accès).
- **Résolution réelle sur le campus : inconnue, à mesurer** (voir §7). Aucun fournisseur alternatif n'est recommandé : je n'ai aucune comparaison réelle, et vous avez exigé qu'il n'y en ait pas sans elle.
- Repères pour interpréter la sonde (latitude du campus) : résolution native ≈ 1 m/px → zoom net ≈ 16 ; 0,5 → ≈ 17 ; 0,3 → ≈ 18 ; 0,15 → ≈ 19. La sonde calcule la valeur exacte (en tenant compte de la taille des tuiles).

## 6. Tests réalisés (résultats réels)
- **Sémantique du zoom MapLibre** (`zoomtest.py`, vrai MapLibre 4.7.1, tuiles synthétiques d'1 pixel) : tableau reproductible 256 px / 512 px (voir §3).
- **Application, avant/après** (`run_zoom_cap.py`, code d'origine vs corrigé, source synthétique 256 px maxzoom 17) : ordinateur 1× netteté **0,50 → 1,00** ; iPhone 13 (×3) **0,17 → 0,33**. Mesure répétée, identique.
- **Sonde de bout en bout** (vrai script, HTTP réel, JPEG, 4 fournisseurs fictifs de résolution connue) : retrouve exactement z18 / z19 / z18 (tuiles 512 px) et les zooms de carte 17 / 18 / 18 ; classement correct ; source refusée diagnostiquée (403) sans faux résultat.
- **Calibrage** : vraie capture satellite (détail 0,04–0,14 ; agrandi ×2 0,0007–0,003) et pyramide synthétique reproductible (`calibrage_pyramide.py`). FFT TypeScript comparée à NumPy : écart ≈ 10⁻¹⁵.
- **Tests unitaires** : 379/379 (30 ajoutés : tuiles 256 px, FFT, rupture de détail, résolution/zoom, orchestration, erreurs réseau/quota/accès). `tsc` OK, ESLint 0 erreur (5 avertissements préexistants), build OK.
- **Non-régression** : itinéraire en production 83/83, parcours interne 86/86.

## 7. Que faire maintenant (ordre conseillé)
1. **Mesurer** (2 minutes, sur votre machine, depuis la racine du projet) :
   `MAPTILER_KEY=... MAPBOX_TOKEN=... npm run probe:imagery -- --lng <LNG> --lat <LAT> --preset maptiler,esri,mapbox`
   (coordonnées du campus : celles des lieux dans Supabase ; Esri est un service public utilisé ici pour mesurer seulement — vérifiez ses conditions d'usage avant production ; mettez vos clés dans le terminal, jamais dans GitHub ni dans une variable `VITE_*`).
2. **Lire** : « Dernier niveau avec détail réel », la résolution en m/px et la comparaison. Ne changez de fournisseur que si l'écart est net **et** si la licence/le quota l'autorisent.
3. **Configurer** sur Render : `VITE_MAP_MAXZOOM_SATELLITE=<valeur affichée par la sonde>` puis relancer un déploiement (variable lue au build). Après déploiement, ouvrez le menu « Plus » : la ligne « Build » doit correspondre au commit déployé. Sur l'iPhone, rechargez deux fois (cache hors-ligne).
4. **Vérifier à l'œil** sur l'iPhone : on ne peut plus zoomer au-delà du net ; si la limite est trop basse pour vos besoins, voir ci-dessous.

## 8. Si le zoom net est trop bas pour une « vraie plateforme »
- **Aucune réparation logicielle ne crée du détail** (vous l'avez interdit à juste titre). Les vraies plateformes sont nettes parce que leur imagerie est plus fine.
- **Tuiles haute densité (mobile)** : demander un niveau de tuile de plus sur écrans ×2/×3 gagne en netteté réelle uniquement jusqu'au dernier niveau natif ; coût : ×4 tuiles par vue sur iPhone (quota MapTiler, 4G). Non implémenté ; à réévaluer avec les résultats de la sonde.
- **Imagerie propre du campus** (photos par drone orthorectifiées, quelques cm/px) : seule voie vers un détail « Google » sur 1 km². Le projet accepte un style personnalisé (`VITE_MAP_PROVIDER=custom`) ; une superposition limitée à l'emprise du campus serait un travail à part, **non réalisé ni testé ici**.
- En attendant, le mode **Plan** (vectoriel) reste net à tous les zooms.

## 9. Limites
- Imagerie réelle et fournisseur effectif **non mesurés** ; je n'ai pas pu confirmer le `tileSize` des tuiles MapTiler. Si elles sont en 512 px, le correctif du plafond ne change rien et seule la mesure de la sonde + la variable de zoom résoudront le problème.
- Tests de rendu sous Chromium (iPhone émulé), pas Safari iOS réel ; tuiles et sources fictives.
- Les seuils de la sonde sont une heuristique calibrée sur une capture réelle et des textures synthétiques ; une zone peu texturée peut donner « indéterminé » (la sonde le dit). Confirmez à l'œil.
- Aucune amélioration de netteté n'est affirmée pour votre imagerie réelle.
