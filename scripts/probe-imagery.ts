/* Sonde de l'imagerie satellite réellement servie autour d'un point (LECTURE SEULE).
 *
 *   npm run probe:imagery -- --lng <longitude> --lat <latitude> [--preset maptiler,esri,mapbox]
 *                            [--source NOM=URL_AVEC_{z}_{x}_{y}[_{key}]] [--zmin 14] [--zmax 21] [--json sortie.json]
 *
 * Clés (variables d'environnement, jamais dans le dépôt ni dans une URL affichée) :
 *   MapTiler : MAPTILER_KEY (ou VITE_MAP_API_KEY)     Mapbox : MAPBOX_TOKEN     Esri (service public de test) : aucune
 *   --source accepte {key} : donnez alors la clé via SOURCE_KEY_<NOM en majuscules>  (ex. SOURCE_KEY_DRONE)
 *
 * Aucune coordonnée par défaut : donnez celles du campus (Supabase / relevé terrain).
 * Principe (voir src/lib/imagery-probe.ts) : on mesure, sur les PIXELS, si chaque niveau de zoom contient du
 * détail propre ou n'est que l'agrandissement du niveau précédent. Heuristique calibrée : à confirmer à l'œil.
 * Esri : le service de tuiles public sert ici à MESURER ; vérifiez ses conditions d'usage avant tout emploi en production.
 */
import { writeFileSync } from 'node:fs';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { grayFromRgb } from '../src/lib/imagery-probe';
import { probeLevels, summarizeProbe, type LevelReport, type ProbeSummary, type TileFetcher } from '../src/lib/imagery-probe-run';

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const flagAll = (name: string): string[] => argv.flatMap((a, i) => (a === `--${name}` && argv[i + 1] ? [argv[i + 1]] : []));

const lng = Number(flag('lng'));
const lat = Number(flag('lat'));
const zmin = Number(flag('zmin') ?? 14);
const zmax = Number(flag('zmax') ?? 21);
if (flag('lng') === undefined || flag('lat') === undefined || !Number.isFinite(lng) || !Number.isFinite(lat)) {
  console.error('--lng et --lat sont requis (aucune position par défaut : ne jamais inventer le campus).');
  process.exit(2);
}
if (!(zmin >= 0 && zmax >= zmin && zmax <= 23)) {
  console.error('--zmin / --zmax invalides (0 ≤ zmin ≤ zmax ≤ 23).');
  process.exit(2);
}

interface Source {
  name: string;
  template: string;
  key?: string;
  note?: string;
}
const PRESETS: Record<string, () => Source> = {
  maptiler: () => ({
    name: 'MapTiler satellite-v2',
    template: 'https://api.maptiler.com/tiles/satellite-v2/{z}/{x}/{y}.jpg?key={key}',
    key: process.env.MAPTILER_KEY ?? process.env.VITE_MAP_API_KEY,
  }),
  mapbox: () => ({
    name: 'Mapbox Satellite',
    template: 'https://api.mapbox.com/v4/mapbox.satellite/{z}/{x}/{y}.jpg90?access_token={key}',
    key: process.env.MAPBOX_TOKEN,
  }),
  esri: () => ({
    name: 'Esri World Imagery (service public, mesure seulement)',
    template: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    note: 'Conditions d’usage Esri à vérifier avant production.',
  }),
};

const sources: Source[] = [];
for (const name of (flag('preset') ?? '').split(',').filter(Boolean)) {
  if (!PRESETS[name]) {
    console.error(`Préréglage inconnu : ${name} (maptiler, mapbox, esri).`);
    process.exit(2);
  }
  sources.push(PRESETS[name]());
}
for (const spec of flagAll('source')) {
  const eq = spec.indexOf('=');
  if (eq <= 0) {
    console.error('--source attend NOM=URL.');
    process.exit(2);
  }
  const name = spec.slice(0, eq);
  sources.push({ name, template: spec.slice(eq + 1), key: process.env[`SOURCE_KEY_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`] });
}
if (process.env.IMAGERY_TILE_URL) {
  sources.push({ name: 'IMAGERY_TILE_URL', template: process.env.IMAGERY_TILE_URL, key: process.env.VITE_MAP_API_KEY });
}
if (sources.length === 0) sources.push(PRESETS.maptiler());

function decode(buf: Buffer): { gray: ReturnType<typeof grayFromRgb>; tilePx: number } | null {
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    const img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true });
    return { gray: grayFromRgb(img.data, img.width, img.height, 4), tilePx: img.width };
  }
  if (buf[0] === 0x89 && buf[1] === 0x50) {
    const img = PNG.sync.read(buf);
    return { gray: grayFromRgb(img.data, img.width, img.height, 4), tilePx: img.width };
  }
  return null; // WebP, etc. : non pris en charge
}

function fetcherFor(src: Source): TileFetcher {
  return async (z, x, y) => {
    const url = src.template
      .replace('{z}', String(z))
      .replace('{x}', String(x))
      .replace('{y}', String(y))
      .replace('{key}', encodeURIComponent(src.key ?? ''));
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) return { status: res.status };
      const decoded = decode(Buffer.from(await res.arrayBuffer()));
      return decoded ? { status: 200, ...decoded } : { status: 415 };
    } catch {
      return { status: 0 };
    }
  };
}

const fmt = (n: number | null, d: number) => (n === null ? '—' : n.toFixed(d));
const VERDICT: Record<string, string> = { native: 'détail réel', upscaled: 'AGRANDI', undetermined: 'indéterminé' };

function printTable(levels: LevelReport[]) {
  console.log('  niveau  tuile   m/px     détail HF   rapport   verdict        HTTP');
  for (const l of levels) {
    console.log(
      `  z${String(l.z).padEnd(5)} ${String(l.tilePx ?? '—').padEnd(6)} ${fmt(l.metersPerPixel, 2).padEnd(8)} ${fmt(l.share, 4).padEnd(11)} ${fmt(l.ratioToPrevious, 2).padEnd(9)} ${VERDICT[l.verdict].padEnd(14)} ${l.statuses.join('/') || '—'}`,
    );
  }
}

console.log(`Sonde d’imagerie autour de ${lat}, ${lng} (niveaux ${zmin}→${zmax}). Clés non affichées.\n`);
const results: Array<{ source: string; summary: ProbeSummary; levels: LevelReport[] }> = [];
for (const src of sources) {
  console.log(`== ${src.name} ==`);
  if (src.template.includes('{key}') && !src.key) {
    console.log('  Clé absente : source ignorée (voir l’en-tête du script pour la variable à définir).\n');
    continue;
  }
  if (src.note) console.log(`  (${src.note})`);
  const levels = await probeLevels({ fetchTile: fetcherFor(src), lng, lat, zmin, zmax });
  const summary = summarizeProbe(levels, lat);
  printTable(levels);
  if (summary.nativeZ !== null) {
    console.log(
      `\n  Dernier niveau avec détail réel : z${summary.nativeZ} (tuiles de ${summary.tilePx} px, ≈ ${fmt(summary.nativeMetersPerPixel, 2)} m/px).`,
    );
    console.log(`  → VITE_MAP_MAXZOOM_SATELLITE=${summary.recommendedMapMaxZoom}   (zoom de carte net : 1 pixel de tuile = 1 pixel d’écran)`);
    console.log(`    ${(summary.recommendedMapMaxZoom ?? 0) + 1} = un niveau de plus : pixels agrandis ×2 (image plus molle, mais exploitable).`);
  }
  for (const n of summary.notes) console.log(`  ! ${n}`);
  console.log('');
  results.push({ source: src.name, summary, levels });
}

const ranked = results.filter((r) => r.summary.nativeMetersPerPixel !== null).sort((a, b) => a.summary.nativeMetersPerPixel! - b.summary.nativeMetersPerPixel!);
if (ranked.length >= 2) {
  console.log('== Comparaison (du plus fin au moins fin) ==');
  for (const r of ranked) console.log(`  ${r.source.padEnd(52)} ≈ ${fmt(r.summary.nativeMetersPerPixel, 2)} m/px (z${r.summary.nativeZ}, tuiles ${r.summary.tilePx} px)`);
  console.log('  Un fournisseur n’est « meilleur » que s’il est nettement plus fin ET autorise cet usage (licence, quota).\n');
}
console.log('Heuristique sur les pixels : confirmez toujours en regardant la carte sur le campus.');
const out = flag('json');
if (out) writeFileSync(out, JSON.stringify({ lat, lng, zmin, zmax, results }, null, 1));
process.exit(results.length === 0 || results.every((r) => r.summary.nativeZ === null) ? 1 : 0);
