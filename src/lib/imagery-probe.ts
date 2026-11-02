// Outils PURS (sans réseau) du script `npm run probe:imagery`.
// Objectif : distinguer le zoom AUTORISÉ par le code du niveau de détail RÉELLEMENT fourni par
// l'imagerie. Un fournisseur peut servir des tuiles au zoom 20 qui ne sont que le zoom 17
// agrandi : elles existent (HTTP 200) mais ne contiennent pas plus de détail.

/** Indices de tuile XYZ (« slippy map ») d'un point. */
export function lngLatToTile(lng: number, lat: number, z: number): { x: number; y: number } {
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || lat < -85.0511 || lat > 85.0511 || lng < -180 || lng > 180) {
    throw new RangeError('Coordonnées hors de la projection Web Mercator.');
  }
  const n = 2 ** z;
  const x = Math.floor(((lng + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return { x: Math.min(n - 1, Math.max(0, x)), y: Math.min(n - 1, Math.max(0, y)) };
}

/** Les 4 tuiles enfants (zoom z+1) d'une tuile (z, x, y). */
export function childTiles(z: number, x: number, y: number): Array<{ z: number; x: number; y: number }> {
  return [0, 1].flatMap((dy) => [0, 1].map((dx) => ({ z: z + 1, x: 2 * x + dx, y: 2 * y + dy })));
}

export type DetailVerdict = 'native' | 'upscaled' | 'undetermined';

/**
 * HEURISTIQUE (non calibrée sur des tuiles réelles) fondée sur le poids des fichiers JPEG :
 * si le zoom z+1 apporte de l'information nouvelle, la somme des 4 tuiles enfants pèse environ
 * 4× la tuile parente ; si elles ne sont que l'agrandissement du parent, elles sont lissées
 * donc nettement plus légères. Le verdict ne remplace JAMAIS un contrôle visuel sur le campus.
 */
export function assessDetailGain(parentBytes: number, childBytes: number[]): { ratio: number; verdict: DetailVerdict } {
  if (!(parentBytes > 0) || childBytes.length !== 4 || childBytes.some((b) => !(b > 0))) {
    throw new RangeError('Tailles de tuiles invalides (4 enfants et un parent non vides requis).');
  }
  const ratio = childBytes.reduce((a, b) => a + b, 0) / parentBytes;
  if (ratio >= 3.2) return { ratio, verdict: 'native' };
  if (ratio <= 2.4) return { ratio, verdict: 'upscaled' };
  return { ratio, verdict: 'undetermined' };
}

/* ============================================================================
 * MESURE SUR LES PIXELS (remplace l'heuristique « poids des fichiers » ci-dessus pour le verdict)
 *
 * Principe : la tuile du niveau L échantillonne le sol deux fois plus finement que celle du niveau L-1.
 * Toute l'énergie de la tuile L située AU-DELÀ de la moitié de sa fréquence de Nyquist (0,25 cycle/pixel)
 * est donc de l'information que le niveau L-1 ne pouvait pas contenir. Si le niveau L n'est qu'un
 * agrandissement de L-1 (lissage bilinéaire/bicubique/lanczos, côté fournisseur ou côté carte), cette
 * bande est quasi vide ; si l'imagerie est réelle à ce niveau, elle ne l'est pas.
 *
 * Calibrage : (a) vraie imagerie satellite (capture iPhone) : image détaillée 0,04–0,14, la même agrandie ×2
 * (3 noyaux, avec/sans JPEG q70–q100) 0,0007–0,003 ; (b) pyramide synthétique à spectre naturel (JPEG q85) :
 * 0,77 / 0,72 / 0,50 / 0,17 pour les niveaux réels puis 0,021 / 0,0011 / 0,0004 pour les niveaux agrandis.
 * La valeur ABSOLUE dépend du contenu (une texture très détaillée agrandie reste à 0,01–0,02) : le critère
 * est donc la RUPTURE entre niveaux successifs (rapport 0,05–0,12 à la première frontière agrandie, contre
 * 0,3–0,9 entre niveaux réels). C'est une heuristique : le verdict affiche toujours la valeur brute et ne
 * remplace pas un contrôle visuel sur le campus.
 * ========================================================================= */

export interface GrayImage {
  width: number;
  height: number;
  data: ArrayLike<number>;
}

/** Luminance (Rec. 601) d'une image RGBA ou RGB (`channels` = 4 ou 3). */
export function grayFromRgb(pixels: ArrayLike<number>, width: number, height: number, channels: 3 | 4 = 4): GrayImage {
  if (pixels.length < width * height * channels) throw new RangeError('Buffer de pixels trop court.');
  const out = new Float64Array(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += channels) {
    out[i] = 0.299 * pixels[p] + 0.587 * pixels[p + 1] + 0.114 * pixels[p + 2];
  }
  return { width, height, data: out };
}

/** FFT radix-2 en place (n puissance de 2). */
function fft1d(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

/**
 * Part (0–1) de l'énergie spectrale située au-delà de `cutoff` cycles/pixel (0,25 = moitié de Nyquist).
 * Fenêtre de Hann, composante continue exclue ; sur le plus grand carré central de côté puissance de 2
 * (≤ 512). Image uniforme (aucune énergie) : retourne 0.
 */
export function highFrequencyShare(img: GrayImage, cutoff = 0.25): number {
  const side = Math.min(512, 2 ** Math.floor(Math.log2(Math.min(img.width, img.height))));
  if (side < 32) throw new RangeError('Image trop petite (32 px minimum).');
  const x0 = Math.floor((img.width - side) / 2);
  const y0 = Math.floor((img.height - side) / 2);
  const re = new Float64Array(side * side);
  const im = new Float64Array(side * side);
  let mean = 0;
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) mean += img.data[(y0 + y) * img.width + x0 + x];
  mean /= side * side;
  const hann = (i: number) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (side - 1));
  for (let y = 0; y < side; y++) {
    const wy = hann(y);
    for (let x = 0; x < side; x++) re[y * side + x] = (img.data[(y0 + y) * img.width + x0 + x] - mean) * wy * hann(x);
  }
  const rowRe = new Float64Array(side);
  const rowIm = new Float64Array(side);
  for (let y = 0; y < side; y++) {
    rowRe.set(re.subarray(y * side, (y + 1) * side));
    rowIm.fill(0);
    fft1d(rowRe, rowIm);
    re.set(rowRe, y * side);
    im.set(rowIm, y * side);
  }
  const colRe = new Float64Array(side);
  const colIm = new Float64Array(side);
  for (let x = 0; x < side; x++) {
    for (let y = 0; y < side; y++) {
      colRe[y] = re[y * side + x];
      colIm[y] = im[y * side + x];
    }
    fft1d(colRe, colIm);
    for (let y = 0; y < side; y++) {
      re[y * side + x] = colRe[y];
      im[y * side + x] = colIm[y];
    }
  }
  let total = 0;
  let high = 0;
  for (let ky = 0; ky < side; ky++) {
    const fy = (ky < side / 2 ? ky : ky - side) / side;
    for (let kx = 0; kx < side; kx++) {
      if (kx === 0 && ky === 0) continue;
      const fx = (kx < side / 2 ? kx : kx - side) / side;
      const e = re[ky * side + kx] ** 2 + im[ky * side + kx] ** 2;
      total += e;
      if (Math.hypot(fx, fy) > cutoff) high += e;
    }
  }
  return total > 0 ? high / total : 0;
}

/** Centile (0–1) par interpolation ; robuste aux tuiles « plates » (eau, terrain nu) d'un échantillon. */
export function percentile(values: number[], p: number): number | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const idx = Math.min(1, Math.max(0, p)) * (v.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return v[lo] + (v[hi] - v[lo]) * (idx - lo);
}

export interface LevelShare {
  z: number;
  /** Part d'énergie haute fréquence du niveau (centile des tuiles échantillonnées), ou null si indisponible. */
  share: number | null;
}

/** Rupture : un niveau dont le détail vaut moins de 20 % de celui du niveau précédent n'apporte rien de propre. */
export const DETAIL_CLIFF_RATIO = 0.2;
/** Continuité : au moins 28 % du niveau précédent = le détail se poursuit (entre les deux : indéterminé). */
export const DETAIL_CONTINUE_RATIO = 0.28;
/** Plancher absolu : en dessous, le niveau est lisse quelle que soit la référence (calibrage : agrandi ≤ 0,003). */
export const DETAIL_FLAT_SHARE = 0.003;

export interface LevelAnalysis extends LevelShare {
  /** Rapport au niveau mesuré précédent (null pour le premier niveau ou si non mesuré). */
  ratioToPrevious: number | null;
  verdict: DetailVerdict;
}

export interface DetailAnalysis {
  levels: LevelAnalysis[];
  /** Dernier niveau XYZ avec détail réel : celui qui précède la première rupture ; null si indéterminable. */
  nativeZ: number | null;
  /** Vrai si aucune rupture n'a été vue : la limite réelle est au-delà du plus haut niveau sondé (augmenter zmax). */
  limitNotReached: boolean;
}

/**
 * Analyse des niveaux sondés (ordre quelconque). Le premier niveau mesuré est supposé réel (les niveaux
 * grossiers le sont toujours) sauf s'il est lisse. Dès la première rupture, tous les niveaux plus fins sont
 * « agrandis » (déduit) : un niveau plus fin ne peut pas contenir plus de détail réel qu'un niveau plus grossier.
 */
export function analyzeDetailLevels(input: LevelShare[]): DetailAnalysis {
  const sorted = [...input].sort((a, b) => a.z - b.z);
  const out: LevelAnalysis[] = [];
  let prev: number | null = null;
  let cliff = false;
  let nativeZ: number | null = null;
  for (const l of sorted) {
    const s = l.share;
    if (s === null || !Number.isFinite(s)) {
      out.push({ ...l, ratioToPrevious: null, verdict: cliff ? 'upscaled' : 'undetermined' });
      continue;
    }
    const ratio = prev !== null && prev > 0 ? s / prev : null;
    let verdict: DetailVerdict;
    if (cliff) verdict = 'upscaled';
    else if (s < DETAIL_FLAT_SHARE) verdict = prev === null ? 'undetermined' : 'upscaled';
    else if (ratio === null) verdict = 'native';
    else if (ratio < DETAIL_CLIFF_RATIO) verdict = 'upscaled';
    else if (ratio >= DETAIL_CONTINUE_RATIO) verdict = 'native';
    else verdict = 'undetermined';
    if (verdict === 'upscaled' && !cliff) cliff = true;
    else if (verdict === 'native' && !cliff) nativeZ = l.z;
    out.push({ ...l, ratioToPrevious: ratio, verdict });
    prev = s;
  }
  return { levels: out, nativeZ, limitNotReached: !cliff && nativeZ !== null };
}

/** Mètres au sol par pixel d'une tuile de `tilePx` pixels au niveau XYZ `z` à la latitude `latDeg`. */
export function tileMetersPerPixel(z: number, tilePx: number, latDeg: number): number {
  if (!(tilePx > 0) || !Number.isFinite(z) || Math.abs(latDeg) > 85) throw new RangeError('Paramètres de tuile invalides.');
  return (40_075_016.686 * Math.cos((latDeg * Math.PI) / 180)) / (tilePx * 2 ** z);
}

/**
 * Zoom de CARTE MapLibre (tuiles de 512 px) auquel un pixel de tuile du niveau XYZ `z` occupe un pixel d'écran :
 * z - log2(512 / tilePx). C'est la valeur à donner à VITE_MAP_MAXZOOM_SATELLITE pour ne jamais agrandir les pixels
 * (arrondie vers le bas par l'appelant).
 */
export function mapZoomForTileLevel(z: number, tilePx: number): number {
  if (!(tilePx > 0)) throw new RangeError('Taille de tuile invalide.');
  return z - Math.log2(512 / tilePx);
}
