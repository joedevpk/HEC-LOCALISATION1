import { describe, expect, it } from 'vitest';
import {
  analyzeDetailLevels,
  grayFromRgb,
  highFrequencyShare,
  mapZoomForTileLevel,
  percentile,
  tileMetersPerPixel,
  type GrayImage,
} from '../imagery-probe';
import { metersPerCssPixel } from '../imagery-resolution';

// PRNG déterministe (mulberry32) : tests reproductibles.
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const make = (w: number, h: number, f: (x: number, y: number) => number): GrayImage => {
  const d = new Float64Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[y * w + x] = f(x, y);
  return { width: w, height: h, data: d };
};
/** Texture « photographique » : bruit blanc adouci (boîte 3×3) = détail jusqu'à Nyquist, avec une pente spectrale. */
function texture(n: number, seed: number): GrayImage {
  const r = rng(seed);
  const noise = make(n + 2, n + 2, () => r() * 255);
  return make(n, n, (x, y) => {
    let s = 0;
    for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) s += noise.data[(y + dy) * (n + 2) + x + dx];
    return s / 9;
  });
}
/** Agrandissement ×2 bilinéaire : n'ajoute AUCUNE information (modèle d'une tuile « zoom suivant » sans vrai détail). */
function upscale2(src: GrayImage): GrayImage {
  const W = src.width * 2;
  const H = src.height * 2;
  return make(W, H, (x, y) => {
    const sx = Math.min(src.width - 1.001, Math.max(0, (x + 0.5) / 2 - 0.5));
    const sy = Math.min(src.height - 1.001, Math.max(0, (y + 0.5) / 2 - 0.5));
    const x0 = Math.floor(sx);
    const y0 = Math.floor(sy);
    const fx = sx - x0;
    const fy = sy - y0;
    const g = (xx: number, yy: number) => src.data[yy * src.width + xx];
    return g(x0, y0) * (1 - fx) * (1 - fy) + g(x0 + 1, y0) * fx * (1 - fy) + g(x0, y0 + 1) * (1 - fx) * fy + g(x0 + 1, y0 + 1) * fx * fy;
  });
}

describe('highFrequencyShare', () => {
  it('bruit blanc : ≈ surface du carré hors du disque de rayon 0,25 (≈ 0,80)', () => {
    const r = rng(1);
    const v = highFrequencyShare(make(256, 256, () => r() * 255));
    expect(v).toBeGreaterThan(0.72);
    expect(v).toBeLessThan(0.86);
  });
  it('sinusoïde basse fréquence (0,05 cycle/px) : quasi aucune énergie haute fréquence', () => {
    expect(highFrequencyShare(make(256, 256, (x) => 128 + 100 * Math.sin(2 * Math.PI * 0.05 * x)))).toBeLessThan(0.002);
  });
  it('sinusoïde haute fréquence (0,4 cycle/px) : presque toute l’énergie est au-delà du seuil', () => {
    expect(highFrequencyShare(make(256, 256, (x) => 128 + 100 * Math.sin(2 * Math.PI * 0.4 * x)))).toBeGreaterThan(0.95);
  });
  it('image uniforme : 0 (pas de division par zéro)', () => {
    expect(highFrequencyShare(make(64, 64, () => 100))).toBe(0);
  });
  it('un agrandissement ×2 contient bien moins de haute fréquence que la texture d’origine (≥ 10×)', () => {
    const native = texture(256, 7);
    const up = upscale2(texture(128, 7)); // 256 px, mais issu d'une grille deux fois plus grossière
    expect(highFrequencyShare(native)).toBeGreaterThan(10 * highFrequencyShare(up));
  });
  it('taille non puissance de 2 : utilise le plus grand carré central ; trop petit : erreur claire', () => {
    expect(highFrequencyShare(texture(200, 3))).toBeGreaterThan(0);
    expect(() => highFrequencyShare(make(16, 16, () => 1))).toThrow(RangeError);
  });
});

describe('grayFromRgb', () => {
  it('luminance Rec. 601 pour RGBA et RGB', () => {
    expect(grayFromRgb([255, 0, 0, 255], 1, 1, 4).data[0]).toBeCloseTo(76.245, 2);
    expect(grayFromRgb([0, 255, 0], 1, 1, 3).data[0]).toBeCloseTo(149.685, 2);
    expect(() => grayFromRgb([1, 2], 1, 1, 3)).toThrow(RangeError);
  });
});

describe('analyzeDetailLevels (rupture entre niveaux successifs)', () => {
  // Valeurs mesurées sur la pyramide de calibrage (JPEG q85) : niveaux réels puis agrandis.
  const CALIBRATION = [0.7742, 0.7161, 0.4958, 0.1709, 0.0209, 0.0011, 0.0004];
  const lv = (shares: Array<number | null>, z0 = 15) => shares.map((share, i) => ({ z: z0 + i, share }));

  it('pyramide de calibrage : dernier niveau réel = celui qui précède la rupture ; les suivants sont « agrandis »', () => {
    const a = analyzeDetailLevels(lv(CALIBRATION));
    expect(a.nativeZ).toBe(18);
    expect(a.levels.map((l) => l.verdict)).toEqual(['native', 'native', 'native', 'native', 'upscaled', 'upscaled', 'upscaled']);
    expect(a.limitNotReached).toBe(false);
  });
  it('après la rupture, un niveau « agrandi » ne redevient jamais réel (même si le rapport remonte à 0,38)', () => {
    expect(analyzeDetailLevels(lv([0.77, 0.5, 0.17, 0.0209, 0.0011, 0.0004])).levels[5].verdict).toBe('upscaled');
  });
  it('tous les niveaux sondés restent détaillés : limite non atteinte (augmenter zmax), niveau natif = le plus haut sondé', () => {
    const a = analyzeDetailLevels(lv([0.7, 0.6, 0.5]));
    expect(a.nativeZ).toBe(17);
    expect(a.limitNotReached).toBe(true);
  });
  it('zone plate dès le premier niveau (eau, terrain nu) : indéterminé, jamais un faux niveau natif', () => {
    const a = analyzeDetailLevels(lv([0.001, 0.0008, 0.0005]));
    expect(a.nativeZ).toBeNull();
    expect(a.levels[0].verdict).toBe('undetermined');
  });
  it('plancher absolu : un niveau lisse après un niveau détaillé est une rupture même si le rapport est ambigu', () => {
    expect(analyzeDetailLevels(lv([0.004, 0.0028])).levels[1].verdict).toBe('upscaled');
  });
  it('bande indéterminée (rapport 0,2–0,28) : ni rupture ni natif ; l’ordre d’entrée n’importe pas', () => {
    const a = analyzeDetailLevels([{ z: 17, share: 0.12 }, { z: 15, share: 0.5 }, { z: 16, share: 0.5 }]);
    expect(a.levels.map((l) => [l.z, l.verdict])).toEqual([[15, 'native'], [16, 'native'], [17, 'native']].map(([z]) => [z, z === 17 ? 'undetermined' : 'native']));
    expect(a.nativeZ).toBe(16);
  });
  it('niveau non mesuré (null) : indéterminé, sans casser l’analyse des autres', () => {
    const a = analyzeDetailLevels([{ z: 17, share: 0.5 }, { z: 18, share: null }, { z: 19, share: 0.02 }]);
    expect(a.nativeZ).toBe(17);
    expect(a.levels[1].verdict).toBe('undetermined');
  });
  it('percentile : médiane, centile 75, valeurs non finies ignorées, vide → null', () => {
    expect(percentile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(percentile([0, 0, 0.04, 0.05], 0.75)).toBeCloseTo(0.0425, 4);
    expect(percentile([Number.NaN, 2], 0.5)).toBe(2);
    expect(percentile([], 0.5)).toBeNull();
  });
});

describe('résolution au sol et zoom de carte', () => {
  it('tileMetersPerPixel : niveau 19, tuile de 256 px, équateur ≈ 0,2986 m/px ; 512 px = moitié', () => {
    expect(tileMetersPerPixel(19, 256, 0)).toBeCloseTo(0.2986, 3);
    expect(tileMetersPerPixel(19, 512, 0)).toBeCloseTo(0.1493, 3);
  });
  it('mapZoomForTileLevel : 256 px → niveau − 1 ; 512 px → niveau ; 128 px → niveau − 2', () => {
    expect(mapZoomForTileLevel(19, 256)).toBe(18);
    expect(mapZoomForTileLevel(19, 512)).toBe(19);
    expect(mapZoomForTileLevel(19, 128)).toBe(17);
  });
  it('cohérent avec imagery-resolution : au zoom de carte retourné, 1 px CSS = 1 px de tuile', () => {
    for (const [z, px] of [[18, 256], [19, 512], [17, 256]] as const) {
      expect(metersPerCssPixel(mapZoomForTileLevel(z, px), -4.38)).toBeCloseTo(tileMetersPerPixel(z, px, -4.38), 6);
    }
  });
  it('paramètres invalides : erreur claire', () => {
    expect(() => tileMetersPerPixel(19, 0, 0)).toThrow(RangeError);
    expect(() => mapZoomForTileLevel(19, 0)).toThrow(RangeError);
  });
});
