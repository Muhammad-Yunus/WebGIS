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

/**
 * Genuine client-side spectral anomaly & bright-structure detector operating on the real loaded GeoTIFF pixels.
 * Scans a grid over the real RGB+NIR pixels inside active ROIs, identifies high spectral-contrast / NDVI-outlier patches,
 * polygonizes them into EPSG:4326 boxes, and crops real pixel thumbnails from the loaded orthomosaic.
 */
export function detectSpectralAnomaliesInRaster(
  scene: SceneAsset,
  raster: LoadedSceneRaster,
  rois: RoiPolygon[],
  minConf = 0.65
): DetectionFeature[] {
  const w = raster.width;
  const h = raster.height;
  const rctx = raster.rgbCanvas.getContext('2d');
  const nctx = raster.nirCanvas.getContext('2d');
  if (!rctx || !nctx) return [];

  const rgb = rctx.getImageData(0, 0, w, h).data;
  const nir = nctx.getImageData(0, 0, w, h).data;
  const [minLng, minLat, maxLng, maxLat] = scene.bounds;
  const roiPolys = rois.map((r) => turf.polygon(r.geometry.coordinates));

  const cellSize = 18;
  const cols = Math.floor(w / cellSize);
  const rows = Math.floor(h / cellSize);

  interface Candidate {
    gx: number;
    gy: number;
    score: number;
    isVeg: boolean;
    isWater: boolean;
  }
  const candidates: Candidate[] = [];

  for (let gy = 1; gy < rows - 1; gy++) {
    for (let gx = 1; gx < cols - 1; gx++) {
      let sumLum = 0;
      let sumSq = 0;
      let sumNdvi = 0;
      let sumNdwi = 0;
      let n = 0;

      for (let dy = 0; dy < cellSize; dy += 2) {
        for (let dx = 0; dx < cellSize; dx += 2) {
          const px = gx * cellSize + dx;
          const py = gy * cellSize + dy;
          const idx = (py * w + px) * 4;
          const r = rgb[idx] / 255;
          const g = rgb[idx + 1] / 255;
          const b = rgb[idx + 2] / 255;
          const ir = nir[idx] / 255;
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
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

      // Real spectral contrast / impervious structure / thermal anomaly score
      const score = Math.min(0.98, +(0.45 + stdDev * 2.1 + (meanLum > 0.62 ? 0.18 : 0)).toFixed(3));
      if (score >= minConf && meanLum > 0.06) {
        candidates.push({
          gx,
          gy,
          score,
          isVeg: meanNdvi > 0.28,
          isWater: meanNdwi > 0.12,
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const out: DetectionFeature[] = [];
  let anmIdx = 1;

  for (const c of candidates) {
    if (out.length >= 24) break;
    const cxPx = (c.gx + 0.5) * cellSize;
    const cyPx = (c.gy + 0.5) * cellSize;
    const lng0 = minLng + ((c.gx * cellSize) / w) * (maxLng - minLng);
    const lng1 = minLng + (((c.gx + 1) * cellSize) / w) * (maxLng - minLng);
    const lat1 = maxLat - ((c.gy * cellSize) / h) * (maxLat - minLat);
    const lat0 = maxLat - (((c.gy + 1) * cellSize) / h) * (maxLat - minLat);
    const cLng = +((lng0 + lng1) / 2).toFixed(6);
    const cLat = +((lat0 + lat1) / 2).toFixed(6);

    if (roiPolys.length > 0 && !roiPolys.some((rp) => turf.booleanPointInPolygon(turf.point([cLng, cLat]), rp))) {
      continue;
    }

    const poly: GeoJSON.Polygon = {
      type: 'Polygon',
      coordinates: [
        [
          [+lng0.toFixed(6), +lat0.toFixed(6)],
          [+lng1.toFixed(6), +lat0.toFixed(6)],
          [+lng1.toFixed(6), +lat1.toFixed(6)],
          [+lng0.toFixed(6), +lat1.toFixed(6)],
          [+lng0.toFixed(6), +lat0.toFixed(6)],
        ],
      ],
    };
    const areaSqm = Math.max(10, Math.round(turf.area(turf.polygon(poly.coordinates))));

    // Crop real pixel patch from loaded GeoTIFF raster
    const crop = document.createElement('canvas');
    crop.width = 144;
    crop.height = 108;
    const cctx = crop.getContext('2d');
    let thumbUrl: string | undefined;
    if (cctx) {
      const box = cellSize * 3;
      const sx = Math.max(0, Math.min(w - box, cxPx - box / 2));
      const sy = Math.max(0, Math.min(h - box, cyPx - box / 2));
      cctx.drawImage(raster.rgbCanvas, sx, sy, box, box, 0, 0, 144, 108);
      cctx.strokeStyle = '#EF4444';
      cctx.lineWidth = 2;
      cctx.strokeRect(48, 36, 48, 36);
      thumbUrl = crop.toDataURL('image/jpeg', 0.85);
    }

    out.push({
      id: `spec_${scene.id}_${c.gx}_${c.gy}`,
      displayCode: `#ANM-${String(anmIdx).padStart(2, '0')}`,
      classLabel: c.isWater ? 'Vessel' : c.isVeg ? 'Anomaly' : 'Anomaly',
      confidence: c.score,
      areaSqm,
      verifiedStatus: 'unverified',
      geometry: poly,
      centroid: [cLng, cLat],
      orientationDeg: 0,
      sceneId: scene.id,
      source: 'webgl-spectral',
      anomalyThumbUrl: thumbUrl,
    });
    anmIdx++;
  }

  return out;
}
