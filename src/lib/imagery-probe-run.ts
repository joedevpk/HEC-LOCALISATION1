// Orchestration (sans réseau ni E/S) de la sonde d'imagerie : le récupérateur de tuiles est INJECTÉ,
// ce qui permet de tester toute la chaîne avec des tuiles synthétiques de résolution connue.
import {
  analyzeDetailLevels,
  highFrequencyShare,
  lngLatToTile,
  mapZoomForTileLevel,
  percentile,
  tileMetersPerPixel,
  type DetailVerdict,
  type GrayImage,
} from './imagery-probe';

export interface ProbeTile {
  status: number;
  /** Luminance décodée (absent si la tuile n'a pas été obtenue ou décodée). */
  gray?: GrayImage;
  /** Largeur réelle de la tuile en pixels (256, 512…), lue sur l'image décodée. */
  tilePx?: number;
}
export type TileFetcher = (z: number, x: number, y: number) => Promise<ProbeTile>;

export interface LevelReport {
  z: number;
  tilePx: number | null;
  metersPerPixel: number | null;
  /** Centile 75 de la part d'énergie haute fréquence sur les tuiles échantillonnées (robuste aux tuiles « plates »). */
  share: number | null;
  /** Rapport au niveau précédent (la rupture entre niveaux est le vrai signal, pas la valeur absolue). */
  ratioToPrevious: number | null;
  verdict: DetailVerdict;
  ok: number;
  failed: number;
  statuses: number[];
}

/** Mesure chaque niveau zmin..zmax sur un bloc de (2·radius+1)² tuiles centré sur le point. */
export async function probeLevels(opts: {
  fetchTile: TileFetcher;
  lng: number;
  lat: number;
  zmin: number;
  zmax: number;
  radius?: number;
}): Promise<LevelReport[]> {
  const radius = opts.radius ?? 1;
  const reports: LevelReport[] = [];
  for (let z = opts.zmin; z <= opts.zmax; z++) {
    const c = lngLatToTile(opts.lng, opts.lat, z);
    const jobs: Array<Promise<ProbeTile>> = [];
    const n = 2 ** z;
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const x = c.x + dx;
        const y = c.y + dy;
        if (x < 0 || y < 0 || x >= n || y >= n) continue;
        jobs.push(opts.fetchTile(z, x, y).catch((): ProbeTile => ({ status: 0 })));
      }
    }
    const tiles = await Promise.all(jobs);
    const shares: number[] = [];
    let tilePx: number | null = null;
    for (const t of tiles) {
      if (t.status !== 200 || !t.gray) continue;
      tilePx = t.tilePx ?? t.gray.width;
      try {
        shares.push(highFrequencyShare(t.gray));
      } catch {
        /* tuile trop petite : ignorée */
      }
    }
    const share = percentile(shares, 0.75);
    reports.push({
      z,
      tilePx,
      metersPerPixel: tilePx ? tileMetersPerPixel(z, tilePx, opts.lat) : null,
      share,
      ratioToPrevious: null,
      verdict: 'undetermined',
      ok: shares.length,
      failed: tiles.length - shares.length,
      statuses: [...new Set(tiles.map((t) => t.status))].sort((a, b) => a - b),
    });
  }
  const analysis = analyzeDetailLevels(reports.map((r) => ({ z: r.z, share: r.share })));
  for (const r of reports) {
    const a = analysis.levels.find((l) => l.z === r.z);
    if (a) {
      r.verdict = a.verdict;
      r.ratioToPrevious = a.ratioToPrevious;
    }
  }
  return reports;
}

export interface ProbeSummary {
  nativeZ: number | null;
  nativeMetersPerPixel: number | null;
  tilePx: number | null;
  /** Valeur à donner à VITE_MAP_MAXZOOM_SATELLITE : zoom de carte où 1 pixel de tuile = 1 pixel d'écran (arrondi vers le bas). */
  recommendedMapMaxZoom: number | null;
  /** Aucune rupture vue jusqu'au plus haut niveau sondé : la vraie limite est plus loin. */
  limitNotReached: boolean;
  notes: string[];
}

export function summarizeProbe(levels: LevelReport[], latDeg: number): ProbeSummary {
  const notes: string[] = [];
  const all = levels.flatMap((l) => l.statuses);
  if (levels.length > 0 && levels.every((l) => l.ok === 0)) {
    if (all.some((s) => s === 401 || s === 403)) notes.push('Accès refusé (HTTP 401/403) : clé absente, invalide ou restreinte à d’autres domaines.');
    if (all.some((s) => s === 429)) notes.push('Quota dépassé (HTTP 429) : limite du compte atteinte.');
    if (all.every((s) => s === 0)) notes.push('Aucune réponse du serveur (réseau, DNS ou pare-feu).');
    if (all.some((s) => s === 404)) notes.push('Tuiles introuvables (HTTP 404) : modèle d’URL ou niveaux de zoom hors couverture.');
  }
  const analysis = analyzeDetailLevels(levels.map((l) => ({ z: l.z, share: l.share })));
  const nativeZ = analysis.nativeZ;
  if (analysis.limitNotReached) notes.push('Aucune rupture de détail jusqu’au plus haut niveau sondé : augmentez --zmax pour trouver la limite réelle.');
  if (nativeZ === null && !notes.length) {
    notes.push(
      'Aucun niveau avec détail réel mesuré : zone peu texturée (eau, terrain nu), mauvaises coordonnées, ou résultats contradictoires — vérifier à la main.',
    );
  }
  const lvl = levels.find((l) => l.z === nativeZ);
  const tilePx = lvl?.tilePx ?? null;
  return {
    nativeZ,
    nativeMetersPerPixel: tilePx && nativeZ !== null ? tileMetersPerPixel(nativeZ, tilePx, latDeg) : null,
    tilePx,
    recommendedMapMaxZoom: tilePx && nativeZ !== null ? Math.floor(mapZoomForTileLevel(nativeZ, tilePx) + 1e-9) : null,
    limitNotReached: analysis.limitNotReached,
    notes,
  };
}
