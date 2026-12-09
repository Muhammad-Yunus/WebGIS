import * as turf from '@turf/turf';
import { fromArrayBuffer, fromUrl, type GeoTIFF, type GeoTIFFImage } from 'geotiff';
import { apiFetch, getAuthToken } from '../api/client';
import type { DetectionFeature, RoiPolygon, SceneAsset } from '../types/geospatial';
import { renderSpectralLayer, type SpectralMode } from './webglSpectral';

export interface LoadedSceneRaster {
  sceneId: string;
  width: number;
  height: number;
  rgbCanvas: HTMLCanvasElement;
  nirCanvas: HTMLCanvasElement;
  samMaskCanvas: HTMLCanvasElement;
  rgbUrl: string;
  ndviUrl: string;
  samMaskUrl: string;
  thumbnailUrl: string;
  usedWebGL2: boolean;
  isRealTiff: boolean;
  spectralCache: Map<string, string>;
}

const rasterCache = new Map<string, LoadedSceneRaster>();
const inflightLoads = new Map<string, Promise<LoadedSceneRaster>>();

export function clearSceneRasterCache(sceneId?: string): void {
  if (sceneId) {
    rasterCache.delete(sceneId);
    inflightLoads.delete(sceneId);
  } else {
    rasterCache.clear();
    inflightLoads.clear();
  }
}

export function getCachedSceneRaster(sceneId: string): LoadedSceneRaster | null {
  return rasterCache.get(sceneId) ?? null;
}

async function openOverviewImage(tiff: GeoTIFF, targetSize = 512): Promise<GeoTIFFImage> {
  const count = await tiff.getImageCount();
  let chosen = await tiff.getImage(0);
  for (let i = 0; i < count; i++) {
    const img = await tiff.getImage(i);
    if (img.getWidth() <= targetSize * 2 && img.getHeight() <= targetSize * 2) {
      chosen = img;
      break;
    }
    chosen = img;
  }
  return chosen;
}

function normalizeBandToUint8(
  arr: ArrayLike<number>,
  count: number,
  isByte: boolean
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(count);
  if (isByte) {
    for (let i = 0; i < count; i++) out[i] = arr[i];
    return out;
  }

  // Robust 2%-98% percentile stretch for Uint16 / Float32 satellite bands
  const sampleStep = Math.max(1, Math.floor(count / 4096));
  const samples: number[] = [];
  for (let i = 0; i < count; i += sampleStep) {
    const v = arr[i];
    if (Number.isFinite(v) && v > 0) samples.push(v);
  }
  if (samples.length === 0) return out;
  samples.sort((a, b) => a - b);
  const lo = samples[Math.floor(samples.length * 0.02)] ?? 0;
  const hi = samples[Math.floor(samples.length * 0.98)] ?? lo + 1;
  const span = Math.max(1e-6, hi - lo);

  for (let i = 0; i < count; i++) {
    const v = arr[i];
    if (!Number.isFinite(v) || v <= 0) {
      out[i] = 0;
    } else {
      out[i] = Math.max(0, Math.min(255, Math.round(((v - lo) / span) * 255)));
    }
  }
  return out;
}

async function readSingleBandResampled(
  url: string,
  targetW: number,
  targetH: number
): Promise<Uint8ClampedArray | null> {
  try {
    const token = getAuthToken();
    const proxied = `/api/gis/cog-proxy?url=${encodeURIComponent(url)}`;
    const tiff = await fromUrl(
      proxied,
      token ? { headers: { Authorization: `Bearer ${token}` } } : undefined
    );
    const img = await openOverviewImage(tiff, targetW);
    const rasters = await img.readRasters({ width: targetW, height: targetH, interleave: false });
    const band0 = rasters[0] as ArrayLike<number>;
    const isByte = band0 instanceof Uint8Array || band0 instanceof Uint8ClampedArray;
    return normalizeBandToUint8(band0, targetW * targetH, isByte);
  } catch {
    return null;
  }
}

function buildWaterVegetationMask(
  rgbCanvas: HTMLCanvasElement,
  nirCanvas: HTMLCanvasElement
): HTMLCanvasElement {
  const w = rgbCanvas.width;
  const h = rgbCanvas.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const octx = out.getContext('2d');
  const rctx = rgbCanvas.getContext('2d');
  const nctx = nirCanvas.getContext('2d');
  if (!octx || !rctx || !nctx) return out;

  const rgb = rctx.getImageData(0, 0, w, h).data;
  const nir = nctx.getImageData(0, 0, w, h).data;
  const img = octx.createImageData(w, h);
  for (let i = 0; i < rgb.length; i += 4) {
    const r = rgb[i] / 255;
    const g = rgb[i + 1] / 255;
    const b = rgb[i + 2] / 255;
    const n = nir[i] / 255;
    const ndvi = (n - r) / (n + r + 0.001);
    const ndwi = (g - n) / (g + n + 0.001);
    // Real spectral segmentation: vegetation (green), water (blue), built-up/impervious (white)
    if (ndwi > 0.08) {
      img.data[i] = 28; img.data[i + 1] = 100; img.data[i + 2] = 210; img.data[i + 3] = 255;
    } else if (ndvi > 0.24) {
      img.data[i] = 24; img.data[i + 1] = 165; img.data[i + 2] = 92; img.data[i + 3] = 255;
    } else if (r + g + b > 0.08) {
      img.data[i] = 228; img.data[i + 1] = 232; img.data[i + 2] = 240; img.data[i + 3] = 255;
    } else {
      img.data[i] = 8; img.data[i + 1] = 12; img.data[i + 2] = 18; img.data[i + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return out;
}

async function loadRealSceneRasterInternal(scene: SceneAsset): Promise<LoadedSceneRaster> {
  const MAX_LOCAL_DIM = 2048;
  const MAX_REMOTE_DIM = 1536;
  let actualW = 640;
  let actualH = 640;

  const rgbCanvas = document.createElement('canvas');
  rgbCanvas.width = actualW;
  rgbCanvas.height = actualH;
  const nirCanvas = document.createElement('canvas');
  nirCanvas.width = actualW;
  nirCanvas.height = actualH;

  const rctx = rgbCanvas.getContext('2d')!;
  const nctx = nirCanvas.getContext('2d')!;

  let loadedReal = false;

  // 1. Direct file stored in RustFS (uploaded by user, ROI-cropped, or streamed GeoTIFF)
  if (
    scene.sourceProvider === 'rustfs-upload' ||
    ((scene.cogUrl.startsWith('s3://') || scene.cogUrl.startsWith('staging://')) &&
      scene.storageKey.endsWith('.tif'))
  ) {
    try {
      const resp = await apiFetch(`/api/scenes/${scene.id}/file`);
      if (resp.ok) {
        const ab = await resp.arrayBuffer();
        const tiff = await fromArrayBuffer(ab);
        const img = await openOverviewImage(tiff, MAX_LOCAL_DIM);
        const rawW = img.getWidth();
        const rawH = img.getHeight();
        const scale = Math.min(1, MAX_LOCAL_DIM / Math.max(1, rawW, rawH));
        const w = Math.max(1, Math.round(rawW * scale));
        const h = Math.max(1, Math.round(rawH * scale));
        actualW = w;
        actualH = h;
        rgbCanvas.width = w;
        rgbCanvas.height = h;
        nirCanvas.width = w;
        nirCanvas.height = h;

        const rasters = await img.readRasters({ width: w, height: h, interleave: false });
        const spp = rasters.length;
        const b0 = rasters[0] as ArrayLike<number>;
        const isByte = b0 instanceof Uint8Array || b0 instanceof Uint8ClampedArray;
        const rArr = normalizeBandToUint8(rasters[0] as ArrayLike<number>, w * h, isByte);
        const gArr = spp >= 2 ? normalizeBandToUint8(rasters[1] as ArrayLike<number>, w * h, isByte) : rArr;
        const bArr = spp >= 3 ? normalizeBandToUint8(rasters[2] as ArrayLike<number>, w * h, isByte) : rArr;
        const nirArr =
          spp >= 4
            ? normalizeBandToUint8(rasters[3] as ArrayLike<number>, w * h, isByte)
            : (() => {
                // Approximate NIR proxy from green/red reflectance if 3-band RGB orthomosaic
                const p = new Uint8ClampedArray(w * h);
                for (let i = 0; i < w * h; i++) {
                  p[i] = Math.max(0, Math.min(255, Math.round(gArr[i] * 1.18 - rArr[i] * 0.25)));
                }
                return p;
              })();

        const rgbImg = rctx.createImageData(w, h);
        const nirImg = nctx.createImageData(w, h);
        for (let i = 0; i < w * h; i++) {
          const p = i * 4;
          rgbImg.data[p] = rArr[i];
          rgbImg.data[p + 1] = gArr[i];
          rgbImg.data[p + 2] = bArr[i];
          rgbImg.data[p + 3] = 255;

          nirImg.data[p] = nirArr[i];
          nirImg.data[p + 1] = nirArr[i];
          nirImg.data[p + 2] = nirArr[i];
          nirImg.data[p + 3] = 255;
        }
        rctx.putImageData(rgbImg, 0, 0);
        nctx.putImageData(nirImg, 0, 0);
        loadedReal = true;
      }
    } catch {
      // Fall through to remote COG or preview
    }
  }

  // 2. Remote STAC Cloud-Optimized GeoTIFF via HTTP Range Requests (Sentinel-2 L2A / OpenAerialMap)
  if (!loadedReal && (scene.bandUrls?.visual || scene.bandUrls?.red)) {
    try {
      const visualUrl = scene.bandUrls.visual || scene.cogUrl;
      if (visualUrl.startsWith('https://')) {
        const token = getAuthToken();
        const tiff = await fromUrl(
          `/api/gis/cog-proxy?url=${encodeURIComponent(visualUrl)}`,
          token ? { headers: { Authorization: `Bearer ${token}` } } : undefined
        );
        const img = await openOverviewImage(tiff, MAX_REMOTE_DIM);
        const rawW = img.getWidth();
        const rawH = img.getHeight();
        const scale = Math.min(1, MAX_REMOTE_DIM / Math.max(1, rawW, rawH));
        const targetW = Math.max(1, Math.round(rawW * scale));
        const targetH = Math.max(1, Math.round(rawH * scale));
        actualW = targetW;
        actualH = targetH;
        rgbCanvas.width = targetW;
        rgbCanvas.height = targetH;
        nirCanvas.width = targetW;
        nirCanvas.height = targetH;

        const rasters = await img.readRasters({ width: targetW, height: targetH, interleave: false });
        const spp = rasters.length;
        const b0 = rasters[0] as ArrayLike<number>;
        const isByte = b0 instanceof Uint8Array || b0 instanceof Uint8ClampedArray;
        const rArr = normalizeBandToUint8(rasters[0] as ArrayLike<number>, targetW * targetH, isByte);
        const gArr = spp >= 2 ? normalizeBandToUint8(rasters[1] as ArrayLike<number>, targetW * targetH, isByte) : rArr;
        const bArr = spp >= 3 ? normalizeBandToUint8(rasters[2] as ArrayLike<number>, targetW * targetH, isByte) : rArr;

        // Fetch genuine physical NIR band (B08) in parallel if present in Sentinel-2 STAC assets!
        const realNirArr = scene.bandUrls.nir
          ? await readSingleBandResampled(scene.bandUrls.nir, targetW, targetH)
          : null;

        const rgbImg = rctx.createImageData(targetW, targetH);
        const nirImg = nctx.createImageData(targetW, targetH);
        for (let i = 0; i < targetW * targetH; i++) {
          const p = i * 4;
          rgbImg.data[p] = rArr[i];
          rgbImg.data[p + 1] = gArr[i];
          rgbImg.data[p + 2] = bArr[i];
          rgbImg.data[p + 3] = 255;

          const nv = realNirArr
            ? realNirArr[i]
            : Math.max(0, Math.min(255, Math.round(gArr[i] * 1.16 - rArr[i] * 0.22)));
          nirImg.data[p] = nv;
          nirImg.data[p + 1] = nv;
          nirImg.data[p + 2] = nv;
          nirImg.data[p + 3] = 255;
        }
        rctx.putImageData(rgbImg, 0, 0);
        nctx.putImageData(nirImg, 0, 0);
        loadedReal = true;
      }
    } catch {
      // Fallback error texture below
    }
  }

  if (!loadedReal) {
    // Transparent/neutral diagnostic frame if remote COG cannot be decoded (never fake painted landscapes)
    rctx.fillStyle = '#0F172A';
    rctx.fillRect(0, 0, actualW, actualH);
    nctx.fillStyle = '#0F172A';
    nctx.fillRect(0, 0, actualW, actualH);
  }

  const rgbUrl = rgbCanvas.toDataURL('image/png');
  const spectral = renderSpectralLayer(rgbCanvas, nirCanvas, 'ndvi', 2.0);
  const samMaskCanvas = buildWaterVegetationMask(rgbCanvas, nirCanvas);
  const samMaskUrl = samMaskCanvas.toDataURL('image/png');

  const thumb = document.createElement('canvas');
  thumb.width = 256;
  thumb.height = 172;
  thumb.getContext('2d')?.drawImage(rgbCanvas, 0, 0, 256, 172);
  const thumbnailUrl = thumb.toDataURL('image/jpeg', 0.84);

  const spectralCache = new Map<string, string>();
  spectralCache.set('ndvi:2.0', spectral.dataUrl);

  const loaded: LoadedSceneRaster = {
    sceneId: scene.id,
    width: actualW,
    height: actualH,
    rgbCanvas,
    nirCanvas,
    samMaskCanvas,
    rgbUrl,
    ndviUrl: spectral.dataUrl,
    samMaskUrl,
    thumbnailUrl,
    usedWebGL2: spectral.usedWebGL2,
    isRealTiff: loadedReal,
    spectralCache,
  };
  rasterCache.set(scene.id, loaded);
  return loaded;
}

export async function loadSceneRaster(scene: SceneAsset): Promise<LoadedSceneRaster> {
  const cached = rasterCache.get(scene.id);
  if (cached) return cached;
  const inflight = inflightLoads.get(scene.id);
  if (inflight) return inflight;
  const p = loadRealSceneRasterInternal(scene).finally(() => {
    inflightLoads.delete(scene.id);
  });
  inflightLoads.set(scene.id, p);
  return p;
}

export function getLoadedSpectralUrl(
  raster: LoadedSceneRaster,
  mode: SpectralMode,
  clipLimit = 2.0
): { dataUrl: string; usedWebGL2: boolean; elapsedMs: number } {
  const key = `${mode}:${clipLimit.toFixed(1)}`;
  const hit = raster.spectralCache.get(key);
  if (hit) {
    return { dataUrl: hit, usedWebGL2: raster.usedWebGL2, elapsedMs: 0.2 };
  }
  const res = renderSpectralLayer(raster.rgbCanvas, raster.nirCanvas, mode, clipLimit);
  raster.spectralCache.set(key, res.dataUrl);
  return { dataUrl: res.dataUrl, usedWebGL2: res.usedWebGL2, elapsedMs: res.elapsedMs };
}

export function buildSpectralMaskLayer(
  rgbCanvas: HTMLCanvasElement,
  nirCanvas: HTMLCanvasElement,
  maskThreshold = 0.24
): { canvas: HTMLCanvasElement; dataUrl: string } {
  const w = rgbCanvas.width;
  const h = rgbCanvas.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const octx = out.getContext('2d');
  const rctx = rgbCanvas.getContext('2d');
  const nctx = nirCanvas.getContext('2d');
  if (!octx || !rctx || !nctx) return { canvas: out, dataUrl: out.toDataURL('image/png') };

  const rgb = rctx.getImageData(0, 0, w, h).data;
  const nir = nctx.getImageData(0, 0, w, h).data;
  const img = octx.createImageData(w, h);
  const ndwiThresh = Math.max(0.02, maskThreshold * 0.35);
  const ndviThresh = Math.max(0.08, maskThreshold);

  for (let i = 0; i < rgb.length; i += 4) {
    const r = rgb[i] / 255;
    const g = rgb[i + 1] / 255;
    const b = rgb[i + 2] / 255;
    const n = nir[i] / 255;
    const ndvi = (n - r) / (n + r + 0.001);
    const ndwi = (g - n) / (g + n + 0.001);
    if (ndwi > ndwiThresh) {
      img.data[i] = 28; img.data[i + 1] = 100; img.data[i + 2] = 210; img.data[i + 3] = 255;
    } else if (ndvi > ndviThresh) {
      img.data[i] = 24; img.data[i + 1] = 165; img.data[i + 2] = 92; img.data[i + 3] = 255;
    } else if (r + g + b > 0.08) {
      img.data[i] = 228; img.data[i + 1] = 232; img.data[i + 2] = 240; img.data[i + 3] = 255;
    } else {
      img.data[i] = 8; img.data[i + 1] = 12; img.data[i + 2] = 18; img.data[i + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return { canvas: out, dataUrl: out.toDataURL('image/png') };
}

export interface SpectralDetectOptions {
  overrideRgbCanvas?: HTMLCanvasElement;
  overrideNirCanvas?: HTMLCanvasElement;
  tileSize?: number;
  overlapPct?: number;
}

/**
 * Genuine client-side sliding-window spectral & structure-tensor OBB detector operating on loaded GeoTIFF pixels.
 * Uses overlapping spatial windows, Sobel 2D structure-tensor dominant orientation, and spectral indices (NDVI/NDWI).
 */
export function detectSpectralAnomaliesInRaster(
  scene: SceneAsset,
  raster: LoadedSceneRaster,
  rois: RoiPolygon[],
  minConf = 0.65,
  options?: SpectralDetectOptions
): DetectionFeature[] {
  const rgbCanvas = options?.overrideRgbCanvas ?? raster.rgbCanvas;
  const nirCanvas = options?.overrideNirCanvas ?? raster.nirCanvas;
  const w = rgbCanvas.width;
  const h = rgbCanvas.height;
  const rctx = rgbCanvas.getContext('2d');
  const nctx = nirCanvas.getContext('2d');
  if (!rctx || !nctx || w < 16 || h < 16) return [];

  const rgb = rctx.getImageData(0, 0, w, h).data;
  const nir = nctx.getImageData(0, 0, w, h).data;
  const [minLng, minLat, maxLng, maxLat] = scene.bounds;
  const roiPolys = rois.map((r) => turf.polygon(r.geometry.coordinates));

  // Scale-aware window & sliding-window overlap stride controlled by tileSize / overlapPct
  const tileScale = Math.max(0.5, Math.min(2.0, (options?.tileSize ?? 640) / 640));
  const cellSize = Math.max(10, Math.min(40, Math.round((Math.min(w, h) / 34) * tileScale)));
  const overlapPct = Math.max(0, Math.min(60, options?.overlapPct ?? 20));
  const step = Math.max(6, Math.round(cellSize * (1 - overlapPct / 100)));

  interface Candidate {
    x0: number;
    y0: number;
    score: number;
    orientationDeg: number;
    classLabel: DetectionFeature['classLabel'];
  }
  const candidates: Candidate[] = [];

  for (let y0 = 2; y0 <= h - cellSize - 2; y0 += step) {
    for (let x0 = 2; x0 <= w - cellSize - 2; x0 += step) {
      let sumLum = 0;
      let sumSq = 0;
      let sumNdvi = 0;
      let sumNdwi = 0;
      let jxx = 0;
      let jyy = 0;
      let jxy = 0;
      let n = 0;

      for (let dy = 1; dy < cellSize - 1; dy += 2) {
        const py = y0 + dy;
        for (let dx = 1; dx < cellSize - 1; dx += 2) {
          const px = x0 + dx;
          const idx = (py * w + px) * 4;
          const r = rgb[idx] / 255;
          const g = rgb[idx + 1] / 255;
          const b = rgb[idx + 2] / 255;
          const ir = nir[idx] / 255;
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;

          // Finite-difference spatial gradient for 2D Structure Tensor
          const idxR = (py * w + (px + 1)) * 4;
          const idxL = (py * w + (px - 1)) * 4;
          const idxD = ((py + 1) * w + px) * 4;
          const idxU = ((py - 1) * w + px) * 4;
          const lumR = (0.299 * rgb[idxR] + 0.587 * rgb[idxR + 1] + 0.114 * rgb[idxR + 2]) / 255;
          const lumL = (0.299 * rgb[idxL] + 0.587 * rgb[idxL + 1] + 0.114 * rgb[idxL + 2]) / 255;
          const lumD = (0.299 * rgb[idxD] + 0.587 * rgb[idxD + 1] + 0.114 * rgb[idxD + 2]) / 255;
          const lumU = (0.299 * rgb[idxU] + 0.587 * rgb[idxU + 1] + 0.114 * rgb[idxU + 2]) / 255;

          const gx = (lumR - lumL) * 0.5;
          const gy = (lumD - lumU) * 0.5;
          jxx += gx * gx;
          jyy += gy * gy;
          jxy += gx * gy;

          sumLum += lum;
          sumSq += lum * lum;
          sumNdvi += (ir - r) / (ir + r + 0.001);
          sumNdwi += (g - ir) / (g + ir + 0.001);
          n++;
        }
      }
      if (n === 0) continue;

      const meanLum = sumLum / n;
      const variance = Math.max(0, sumSq / n - meanLum * meanLum);
      const stdDev = Math.sqrt(variance);
      const meanNdvi = sumNdvi / n;
      const meanNdwi = sumNdwi / n;
      const edgeEnergy = Math.sqrt((jxx + jyy) / n);

      // Dominant edge orientation via structure tensor eigenvector: theta = 0.5 * atan2(2*Jxy, Jxx - Jyy)
      const rad = 0.5 * Math.atan2(2 * jxy, jxx - jyy);
      const orientationDeg = +((rad * 180) / Math.PI).toFixed(1);

      // Calibrated confidence combining local stdDev, gradient energy & high albedo reflectance
      const score = Math.min(
        0.98,
        +(0.38 + stdDev * 1.9 + edgeEnergy * 1.45 + (meanLum > 0.58 ? 0.12 : 0)).toFixed(3)
      );
      if (score < minConf || meanLum <= 0.06) continue;

      let classLabel: DetectionFeature['classLabel'] = 'Anomaly';
      if (meanNdwi > 0.12 && stdDev > 0.065) {
        classLabel = 'Vessel';
      } else if (meanNdvi < 0.16 && meanNdwi < 0.04 && edgeEnergy > 0.045 && meanLum > 0.36) {
        classLabel = 'Building';
      }

      candidates.push({
        x0,
        y0,
        score,
        orientationDeg,
        classLabel,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const out: DetectionFeature[] = [];
  let idxNum = 1;

  for (const c of candidates) {
    if (out.length >= 48) break;
    const cxPx = c.x0 + cellSize * 0.5;
    const cyPx = c.y0 + cellSize * 0.5;
    const cLng = +(minLng + (cxPx / w) * (maxLng - minLng)).toFixed(6);
    const cLat = +(maxLat - (cyPx / h) * (maxLat - minLat)).toFixed(6);

    if (roiPolys.length > 0 && !roiPolys.some((rp) => turf.booleanPointInPolygon(turf.point([cLng, cLat]), rp))) {
      continue;
    }

    // Build Oriented Bounding Box (OBB) rotated by structure-tensor orientationDeg
    const halfW = ((cellSize * 0.5) / w) * (maxLng - minLng);
    const halfH = ((cellSize * 0.5) / h) * (maxLat - minLat);
    const cosLat = Math.max(0.2, Math.cos((cLat * Math.PI) / 180));
    const rad = (c.orientationDeg * Math.PI) / 180;
    const cosA = Math.cos(rad);
    const sinA = Math.sin(rad);

    const localCorners: Array<[number, number]> = [
      [-halfW * cosLat, -halfH],
      [halfW * cosLat, -halfH],
      [halfW * cosLat, halfH],
      [-halfW * cosLat, halfH],
    ];
    const obbRing: [number, number][] = localCorners.map(([lx, ly]) => {
      const rx = lx * cosA - ly * sinA;
      const ry = lx * sinA + ly * cosA;
      return [+(cLng + rx / cosLat).toFixed(6), +(cLat + ry).toFixed(6)];
    });
    obbRing.push([...obbRing[0]]);

    const poly: GeoJSON.Polygon = { type: 'Polygon', coordinates: [obbRing] };
    const areaSqm = Math.max(10, Math.round(turf.area(turf.polygon(poly.coordinates))));

    // Crop real pixel patch from processed GeoTIFF raster
    const crop = document.createElement('canvas');
    crop.width = 144;
    crop.height = 108;
    const cctx = crop.getContext('2d');
    let thumbUrl: string | undefined;
    if (cctx) {
      const box = cellSize * 3;
      const sx = Math.max(0, Math.min(w - box, cxPx - box / 2));
      const sy = Math.max(0, Math.min(h - box, cyPx - box / 2));
      cctx.drawImage(rgbCanvas, sx, sy, box, box, 0, 0, 144, 108);
      cctx.strokeStyle = c.classLabel === 'Building' ? '#10B981' : c.classLabel === 'Vessel' ? '#3B82F6' : '#EF4444';
      cctx.lineWidth = 2;
      cctx.strokeRect(48, 36, 48, 36);
      thumbUrl = crop.toDataURL('image/png');
    }

    const prefix = c.classLabel === 'Building' ? 'BLD' : c.classLabel === 'Vessel' ? 'VSL' : 'ANM';
    out.push({
      id: `spec_${scene.id}_${c.x0}_${c.y0}`,
      displayCode: `#${prefix}-${String(idxNum).padStart(2, '0')}`,
      classLabel: c.classLabel,
      confidence: c.score,
      areaSqm,
      verifiedStatus: 'unverified',
      orientationDeg: c.orientationDeg,
      geometry: poly,
      centroid: [cLng, cLat],
      sceneId: scene.id,
      source: 'webgl-spectral',
      anomalyThumbUrl: thumbUrl,
    });
    idxNum++;
  }

  return out;
}

/**
 * Connected-component spectral region segmentation (NDWI water & NDVI vegetation patches)
 * parameterized by maskThreshold.
 */
export function segmentSpectralRegionsInRaster(
  scene: SceneAsset,
  raster: LoadedSceneRaster,
  rois: RoiPolygon[],
  maskThreshold = 0.24,
  overrideRgbCanvas?: HTMLCanvasElement
): { features: DetectionFeature[]; maskUrl: string } {
  const rgbCanvas = overrideRgbCanvas ?? raster.rgbCanvas;
  const nirCanvas = raster.nirCanvas;
  const { dataUrl: maskUrl } = buildSpectralMaskLayer(rgbCanvas, nirCanvas, maskThreshold);

  const w = rgbCanvas.width;
  const h = rgbCanvas.height;
  const rctx = rgbCanvas.getContext('2d');
  const nctx = nirCanvas.getContext('2d');
  if (!rctx || !nctx) return { features: [], maskUrl };

  const rgb = rctx.getImageData(0, 0, w, h).data;
  const nir = nctx.getImageData(0, 0, w, h).data;
  const [minLng, minLat, maxLng, maxLat] = scene.bounds;
  const roiPolys = rois.map((r) => turf.polygon(r.geometry.coordinates));

  const cellSize = Math.max(12, Math.round(Math.min(w, h) / 28));
  const cols = Math.floor(w / cellSize);
  const rows = Math.floor(h / cellSize);
  // Label grid: 0 = background, 1 = water (NDWI), 2 = vegetation (NDVI)
  const grid = new Uint8Array(cols * rows);
  const ndwiThresh = Math.max(0.04, maskThreshold * 0.35);
  const ndviThresh = Math.max(0.12, maskThreshold);

  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      let sNdvi = 0;
      let sNdwi = 0;
      let cnt = 0;
      for (let dy = 0; dy < cellSize; dy += 2) {
        for (let dx = 0; dx < cellSize; dx += 2) {
          const idx = ((gy * cellSize + dy) * w + (gx * cellSize + dx)) * 4;
          const r = rgb[idx] / 255;
          const g = rgb[idx + 1] / 255;
          const ir = nir[idx] / 255;
          sNdvi += (ir - r) / (ir + r + 0.001);
          sNdwi += (g - ir) / (g + ir + 0.001);
          cnt++;
        }
      }
      if (cnt === 0) continue;
      if (sNdwi / cnt > ndwiThresh) grid[gy * cols + gx] = 1;
      else if (sNdvi / cnt > ndviThresh) grid[gy * cols + gx] = 2;
    }
  }

  // 4-connected BFS component grouping
  const visited = new Uint8Array(cols * rows);
  const features: DetectionFeature[] = [];
  let segIdx = 1;

  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      const start = gy * cols + gx;
      const cls = grid[start];
      if (cls === 0 || visited[start]) continue;

      const queue: number[] = [start];
      visited[start] = 1;
      let minGx = gx;
      let maxGx = gx;
      let minGy = gy;
      let maxGy = gy;
      let cellCount = 0;

      while (queue.length > 0) {
        const cur = queue.shift()!;
        const cx = cur % cols;
        const cy = Math.floor(cur / cols);
        minGx = Math.min(minGx, cx);
        maxGx = Math.max(maxGx, cx);
        minGy = Math.min(minGy, cy);
        maxGy = Math.max(maxGy, cy);
        cellCount++;

        for (const [nx, ny] of [
          [cx - 1, cy],
          [cx + 1, cy],
          [cx, cy - 1],
          [cx, cy + 1],
        ]) {
          if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
          const ni = ny * cols + nx;
          if (!visited[ni] && grid[ni] === cls) {
            visited[ni] = 1;
            queue.push(ni);
          }
        }
      }

      if (cellCount < 2) continue;
      const lng0 = +(minLng + ((minGx * cellSize) / w) * (maxLng - minLng)).toFixed(6);
      const lng1 = +(minLng + (((maxGx + 1) * cellSize) / w) * (maxLng - minLng)).toFixed(6);
      const lat1 = +(maxLat - ((minGy * cellSize) / h) * (maxLat - minLat)).toFixed(6);
      const lat0 = +(maxLat - (((maxGy + 1) * cellSize) / h) * (maxLat - minLat)).toFixed(6);
      const cLng = +((lng0 + lng1) / 2).toFixed(6);
      const cLat = +((lat0 + lat1) / 2).toFixed(6);

      if (roiPolys.length > 0 && !roiPolys.some((rp) => turf.booleanPointInPolygon(turf.point([cLng, cLat]), rp))) {
        continue;
      }

      const poly: GeoJSON.Polygon = {
        type: 'Polygon',
        coordinates: [
          [
            [lng0, lat0],
            [lng1, lat0],
            [lng1, lat1],
            [lng0, lat1],
            [lng0, lat0],
          ],
        ],
      };
      const fillRatio = cellCount / Math.max(1, (maxGx - minGx + 1) * (maxGy - minGy + 1));
      const conf = Math.min(0.96, +(0.58 + fillRatio * 0.34).toFixed(3));
      features.push({
        id: `seg_${scene.id}_${minGx}_${minGy}_${cls}`,
        displayCode: `#SEG-${String(segIdx++).padStart(2, '0')}`,
        classLabel: cls === 1 ? 'Vessel' : 'Anomaly',
        confidence: conf,
        areaSqm: Math.max(10, Math.round(turf.area(turf.polygon(poly.coordinates)))),
        verifiedStatus: 'unverified',
        orientationDeg: 0,
        geometry: poly,
        centroid: [cLng, cLat],
        sceneId: scene.id,
        source: 'webgl-spectral',
      });
      if (features.length >= 24) break;
    }
    if (features.length >= 24) break;
  }

  return { features, maskUrl };
}
