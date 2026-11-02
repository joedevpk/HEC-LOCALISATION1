import { describe, expect, it } from 'vitest';
import { probeLevels, summarizeProbe, type TileFetcher } from '../imagery-probe-run';
import type { GrayImage } from '../imagery-probe';

function rng(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
/** Texture à spectre « naturel » : 7 octaves de bruit (amplitude ×0,3 par octave) puis lissage 3×3 (calibrée, voir imagery-probe.ts). */
function nativeTile(px: number, seed: number): GrayImage {
  const r = rng(seed);
  const acc = new Float64Array(px * px);
  for (let k = 0; k < 7; k++) {
    const cell = 2 ** k;
    const m = Math.ceil(px / cell) + 2;
    const grid = Array.from({ length: m * m }, () => r() * 255);
    for (let y = 0; y < px; y++)
      for (let x = 0; x < px; x++) {
        const gx = x / cell, gy = y / cell, x0 = Math.floor(gx), y0 = Math.floor(gy), fx = gx - x0, fy = gy - y0;
        const g = (a: number, b: number) => grid[b * m + a];
        acc[y * px + x] += 0.3 ** k * (g(x0, y0) * (1 - fx) * (1 - fy) + g(x0 + 1, y0) * fx * (1 - fy) + g(x0, y0 + 1) * (1 - fx) * fy + g(x0 + 1, y0 + 1) * fx * fy);
      }
  }
  const d = new Float64Array(px * px);
  for (let y = 0; y < px; y++)
    for (let x = 0; x < px; x++) {
      let s = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < px && yy < px) { s += acc[yy * px + xx]; c++; }
      }
      d[y * px + x] = s / c;
    }
  return { width: px, height: px, data: d };
}
/** Tuile « agrandie » : texture d'une grille deux fois plus grossière, étirée en bilinéaire (aucun détail propre). */
function upscaledTile(px: number, seed: number): GrayImage {
  const half = nativeTile(px / 2, seed);
  const d = new Float64Array(px * px);
  for (let y = 0; y < px; y++)
    for (let x = 0; x < px; x++) {
      const sx = Math.min(half.width - 1.001, Math.max(0, (x + 0.5) / 2 - 0.5));
      const sy = Math.min(half.height - 1.001, Math.max(0, (y + 0.5) / 2 - 0.5));
      const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
      const g = (a: number, b: number) => half.data[b * half.width + a];
      d[y * px + x] = g(x0, y0) * (1 - fx) * (1 - fy) + g(x0 + 1, y0) * fx * (1 - fy) + g(x0, y0 + 1) * (1 - fx) * fy + g(x0 + 1, y0 + 1) * fx * fy;
    }
  return { width: px, height: px, data: d };
}
/** Fournisseur fictif : détail réel jusqu'au niveau `nativeMax`, simple agrandissement au-delà. */
const provider = (nativeMax: number, px: number): TileFetcher => async (z, x, y) => ({
  status: 200,
  tilePx: px,
  gray: z <= nativeMax ? nativeTile(px, z * 1000 + x * 7 + y) : upscaledTile(px, z * 1000 + x * 7 + y),
});
const KINSHASA = { lng: 15.3, lat: -4.38 };

describe('probeLevels / summarizeProbe', () => {
  it('retrouve le dernier niveau réel (18) d’un fournisseur dont l’imagerie s’arrête là, tuiles de 256 px', async () => {
    const levels = await probeLevels({ fetchTile: provider(18, 256), ...KINSHASA, zmin: 16, zmax: 20 });
    expect(levels.map((l) => l.verdict)).toEqual(['native', 'native', 'native', 'upscaled', 'upscaled']);
    expect(levels[3].ratioToPrevious!).toBeLessThan(0.2); // la rupture est nette à la première frontière agrandie
    const s = summarizeProbe(levels, KINSHASA.lat);
    expect(s.nativeZ).toBe(18);
    expect(s.tilePx).toBe(256);
    expect(s.nativeMetersPerPixel).toBeCloseTo(0.5954, 3); // 40 075 016,686 · cos(4,38°) / (256 · 2^18)
    expect(s.recommendedMapMaxZoom).toBe(17); // tuiles de 256 px : zoom de carte = niveau − 1
  });
  it('mêmes données en tuiles de 512 px : zoom de carte recommandé = niveau natif', async () => {
    const s = summarizeProbe(await probeLevels({ fetchTile: provider(18, 512), ...KINSHASA, zmin: 16, zmax: 20 }), KINSHASA.lat);
    expect(s.nativeZ).toBe(18);
    expect(s.recommendedMapMaxZoom).toBe(18);
  });
  it('compare deux fournisseurs : le plus fin est identifié', async () => {
    const a = summarizeProbe(await probeLevels({ fetchTile: provider(17, 256), ...KINSHASA, zmin: 15, zmax: 20 }), KINSHASA.lat);
    const b = summarizeProbe(await probeLevels({ fetchTile: provider(19, 256), ...KINSHASA, zmin: 15, zmax: 20 }), KINSHASA.lat);
    expect(b.nativeMetersPerPixel!).toBeLessThan(a.nativeMetersPerPixel!);
  });
  it('accès refusé / quota / hors-ligne / 404 : diagnostic explicite, jamais de faux niveau natif', async () => {
    const deny = (status: number): TileFetcher => async () => ({ status });
    const cases: Array<[number, RegExp]> = [[403, /refusé/], [401, /refusé/], [429, /Quota/], [0, /Aucune réponse/], [404, /introuvables/]];
    for (const [status, re] of cases) {
      const s = summarizeProbe(await probeLevels({ fetchTile: deny(status), ...KINSHASA, zmin: 17, zmax: 18 }), KINSHASA.lat);
      expect(s.nativeZ).toBeNull();
      expect(s.recommendedMapMaxZoom).toBeNull();
      expect(s.notes.join(' ')).toMatch(re);
    }
  });
  it('une erreur réseau sur une tuile n’abat pas la mesure (autres tuiles utilisées)', async () => {
    let n = 0;
    const flaky: TileFetcher = async (z, x, y) => {
      if (n++ % 3 === 0) throw new Error('reset');
      return provider(18, 256)(z, x, y);
    };
    const s = summarizeProbe(await probeLevels({ fetchTile: flaky, ...KINSHASA, zmin: 17, zmax: 19 }), KINSHASA.lat);
    expect(s.nativeZ).toBe(18);
  });
  it('ne demande jamais de tuile hors de la grille (rayon 1 près du bord)', async () => {
    const asked: Array<[number, number, number]> = [];
    await probeLevels({ fetchTile: async (z, x, y) => (asked.push([z, x, y]), { status: 404 }), lng: -179.99, lat: 0, zmin: 1, zmax: 2 });
    expect(asked.every(([z, x, y]) => x >= 0 && y >= 0 && x < 2 ** z && y < 2 ** z)).toBe(true);
  });
});
