# Bancs de test — qualité de l'imagerie satellite

Tout est mesuré dans un vrai navigateur (Chromium, vrai MapLibre 4.7.1) ou avec les vrais scripts du projet.
Aucun fournisseur réel n'est contacté : les sources sont des **imageries fictives de résolution connue** servies localement.

    pip install playwright pillow numpy opencv-python-headless && playwright install chromium
    cd e2e-imagerie
    python3 zoomtest.py             # sémantique du zoom MapLibre : à quel zoom de carte les pixels de tuile sont agrandis (256 px vs 512 px)
    HEC_OLD_PROJECT=/chemin/projet_avant python3 run_zoom_cap.py   # AVANT/APRÈS dans l'application (sans HEC_OLD_PROJECT : seulement le code actuel)
    python3 imagery_server.py 5320 &  # puis, depuis la racine du projet :
    npx vite-node scripts/probe-imagery.ts --lng 15.3 --lat -4.38 --zmin 15 --zmax 21 \
        --source A=http://127.0.0.1:5320/a/{z}/{x}/{y}.jpg --source B=http://127.0.0.1:5320/b/{z}/{x}/{y}.jpg \
        --source C=http://127.0.0.1:5320/c/{z}/{x}/{y}.jpg --source D=http://127.0.0.1:5320/d/{z}/{x}/{y}.jpg
      # attendu : A → z18 (zoom de carte 17), B → z19 (18), C (tuiles 512 px) → z18 (18), D (403) → diagnostic d'accès
    python3 calibrage_pyramide.py   # reproduit les seuils de la sonde

Limites : imageries fictives (textures à spectre naturel) ; les seuils sont une heuristique à confirmer à l'œil sur le campus.
Pour mesurer les VRAIS fournisseurs : `npm run probe:imagery` à la racine, avec vos clés dans l'environnement (voir docs/TEST_SATELLITE.md).
