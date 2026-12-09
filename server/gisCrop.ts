import { fromUrl, writeArrayBuffer, type GeoTIFFImage } from 'geotiff';

export type BBox4 = [number, number, number, number]; // [minLng, minLat, maxLng, maxLat]

export interface CropProgressEvent {
  stage: string;
  pct: number;
  message: string;
}

export interface CroppedGeoTiffResult {
  buffer: Buffer;
  width: number;
  height: number;
  samplesPerPixel: number;
  epsgCode: string;
  gsdCm: number;
  bounds: BBox4;
  pixelWindow: [number, number, number, number];
}

function wgs84ToUtm(lonDeg: number, latDeg: number, zone: number, south: boolean): [number, number] {
  const a = 6378137.0;
  const f = 1 / 298.257223563;
  const e2 = 2 * f - f * f;
  const ep2 = e2 / (1 - e2);
  const k0 = 0.9996;
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const lon0 = (((zone - 1) * 6 - 180 + 3) * Math.PI) / 180;

  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const tanLat = Math.tan(lat);
  const N = a / Math.sqrt(1 - e2 * sinLat * sinLat);
  const T = tanLat * tanLat;
  const C = ep2 * cosLat * cosLat;
  const A = cosLat * (lon - lon0);

  const M =
    a *
    ((1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 * e2 * e2) / 256) * lat -
      ((3 * e2) / 8 + (3 * e2 * e2) / 32 + (45 * e2 * e2 * e2) / 1024) * Math.sin(2 * lat) +
      ((15 * e2 * e2) / 256 + (45 * e2 * e2 * e2) / 1024) * Math.sin(4 * lat) -
      ((35 * e2 * e2 * e2) / 3072) * Math.sin(6 * lat));

  const easting =
    500000 +
    k0 *
      N *
      (A +
        ((1 - T + C) * A ** 3) / 6 +
        ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5) / 120);

  let northing =
    k0 *
    (M +
      N *
        tanLat *
        ((A * A) / 2 +
          ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24 +
          ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6) / 720));

  if (south) northing += 10000000;
  return [easting, northing];
}

function utmToWgs84(easting: number, northing: number, zone: number, south: boolean): [number, number] {
  const a = 6378137.0;
  const f = 1 / 298.257223563;
  const e2 = 2 * f - f * f;
  const ep2 = e2 / (1 - e2);
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const k0 = 0.9996;

  const x = easting - 500000;
  const y = south ? northing - 10000000 : northing;
  const M = y / k0;
  const mu = M / (a * (1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 * e2 * e2) / 256));

  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 * e1) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);

  const sinP = Math.sin(phi1);
  const cosP = Math.cos(phi1);
  const tanP = Math.tan(phi1);
  const N1 = a / Math.sqrt(1 - e2 * sinP * sinP);
  const R1 = (a * (1 - e2)) / Math.pow(1 - e2 * sinP * sinP, 1.5);
  const T1 = tanP * tanP;
  const C1 = ep2 * cosP * cosP;
  const D = x / (N1 * k0);

  const lat =
    phi1 -
    ((N1 * tanP) / R1) *
      ((D * D) / 2 -
        ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * D ** 4) / 24 +
        ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * D ** 6) / 720);

  const lon0 = (((zone - 1) * 6 - 180 + 3) * Math.PI) / 180;
  const lon =
    lon0 +
    (D -
      ((1 + 2 * T1 + C1) * D ** 3) / 6 +
      ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * D ** 5) / 120) /
      cosP;

  return [(lon * 180) / Math.PI, (lat * 180) / Math.PI];
}

function wgs84ToMercator(lonDeg: number, latDeg: number): [number, number] {
  const R = 6378137.0;
  const clampedLat = Math.max(-85.051129, Math.min(85.051129, latDeg));
  const x = ((lonDeg * Math.PI) / 180) * R;
  const y = Math.log(Math.tan(Math.PI / 4 + ((clampedLat * Math.PI) / 180) / 2)) * R;
  return [x, y];
}

function mercatorToWgs84(x: number, y: number): [number, number] {
  const R = 6378137.0;
  const lon = ((x / R) * 180) / Math.PI;
  const lat = ((2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180) / Math.PI;
  return [lon, lat];
}

function parseEpsgNum(geoKeys: Record<string, unknown>, fallbackEpsg?: string): number | null {
  const raw = geoKeys.ProjectedCSTypeGeoKey || geoKeys.GeographicTypeGeoKey;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (fallbackEpsg) {
    const m = fallbackEpsg.match(/(\d+)/);
    if (m) return Number(m[1]);
  }
  return null;
}

function wgs84ToImageCrs(lon: number, lat: number, epsg: number | null): [number, number] | null {
  if (epsg === 4326) return [lon, lat];
  if (epsg === 3857 || epsg === 900913) return wgs84ToMercator(lon, lat);
  if (epsg && epsg >= 32601 && epsg <= 32660) {
    return wgs84ToUtm(lon, lat, epsg - 32600, false);
  }
  if (epsg && epsg >= 32701 && epsg <= 32760) {
    return wgs84ToUtm(lon, lat, epsg - 32700, true);
  }
  return null;
}

function imageCrsToWgs84(x: number, y: number, epsg: number | null): [number, number] | null {
  if (epsg === 4326) return [x, y];
  if (epsg === 3857 || epsg === 900913) return mercatorToWgs84(x, y);
  if (epsg && epsg >= 32601 && epsg <= 32660) {
    return utmToWgs84(x, y, epsg - 32600, false);
  }
  if (epsg && epsg >= 32701 && epsg <= 32760) {
    return utmToWgs84(x, y, epsg - 32700, true);
  }
  return null;
}

function normalizeInterleavedToUint8(
  raw: ArrayLike<number>,
  width: number,
  height: number,
  spp: number
): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof Uint8ClampedArray) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);

  const total = width * height * spp;
  const out = new Uint8Array(total);
  for (let band = 0; band < spp; band++) {
    const samples: number[] = [];
    const step = Math.max(1, Math.floor((width * height) / 4096));
    for (let px = 0; px < width * height; px += step) {
      const v = raw[px * spp + band];
      if (Number.isFinite(v) && v > 0) samples.push(v);
    }
    samples.sort((a, b) => a - b);
    const lo = samples[Math.floor(samples.length * 0.02)] ?? 0;
    const hi = samples[Math.floor(samples.length * 0.98)] ?? lo + 1;
    const span = Math.max(1e-6, hi - lo);
    for (let px = 0; px < width * height; px++) {
      const v = raw[px * spp + band];
      out[px * spp + band] = !Number.isFinite(v) || v <= 0 ? 0 : Math.max(0, Math.min(255, Math.round(((v - lo) / span) * 255)));
    }
  }
  return out;
}

/**
 * Reads ONLY the Cloud-Optimized GeoTIFF tiles overlapping the WGS84 cropBbox via HTTP Range Requests
 * and encodes a valid georeferenced GeoTIFF buffer.
 */
export async function cropCogToGeoTiff(params: {
  url: string;
  cropBbox: BBox4;
  itemBounds?: BBox4;
  fallbackEpsg?: string;
  maxOutputDim?: number;
  signal?: AbortSignal;
  onProgress?: (ev: CropProgressEvent) => void;
}): Promise<CroppedGeoTiffResult> {
  const {
    url,
    cropBbox,
    itemBounds,
    fallbackEpsg,
    maxOutputDim = 2048,
    signal,
    onProgress,
  } = params;

  onProgress?.({ stage: 'cog-header', pct: 10, message: 'Reading remote COG IFD & projection metadata...' });

  const tiff = await fromUrl(url);
  if (signal?.aborted) throw new Error('Operation aborted');

  const baseImg = await tiff.getImage(0);
  const fullW = baseImg.getWidth();
  const fullH = baseImg.getHeight();
  const geoKeys = (baseImg.getGeoKeys?.() ?? {}) as Record<string, unknown>;

  let origin: number[];
  let res: number[];
  let epsgNum = parseEpsgNum(geoKeys, fallbackEpsg);
  let hasAffine = true;
  try {
    origin = baseImg.getOrigin(); // [originX, originY, 0]
    res = baseImg.getResolution(); // [resX, resY, 0] (resY usually negative)
  } catch (affineErr) {
    if (!itemBounds) {
      throw affineErr;
    }
    hasAffine = false;
    epsgNum = 4326;
    const [bMinLng, bMinLat, bMaxLng, bMaxLat] = itemBounds;
    origin = [bMinLng, bMaxLat, 0];
    res = [(bMaxLng - bMinLng) / Math.max(1, fullW), -(bMaxLat - bMinLat) / Math.max(1, fullH), 0];
  }

  const epsgCode = epsgNum ? `EPSG:${epsgNum}` : fallbackEpsg || 'EPSG:4326';

  const [minLng, minLat, maxLng, maxLat] = cropBbox;
  const cornersWgs84: Array<[number, number]> = [
    [minLng, minLat],
    [maxLng, minLat],
    [maxLng, maxLat],
    [minLng, maxLat],
  ];

  let pxMin = Infinity;
  let pyMin = Infinity;
  let pxMax = -Infinity;
  let pyMax = -Infinity;

  const convertedCorners = hasAffine
    ? cornersWgs84.map(([lng, lat]) => wgs84ToImageCrs(lng, lat, epsgNum))
    : [null];
  if (hasAffine && convertedCorners.every((pt) => pt !== null)) {
    for (const pt of convertedCorners as Array<[number, number]>) {
      const px = (pt[0] - origin[0]) / res[0];
      const py = (pt[1] - origin[1]) / res[1];
      pxMin = Math.min(pxMin, px);
      pxMax = Math.max(pxMax, px);
      pyMin = Math.min(pyMin, py);
      pyMax = Math.max(pyMax, py);
    }
  } else if (itemBounds) {
    // Fallback linear mapping against STAC item WGS84 bounds
    const [bMinLng, bMinLat, bMaxLng, bMaxLat] = itemBounds;
    pxMin = ((minLng - bMinLng) / Math.max(1e-9, bMaxLng - bMinLng)) * fullW;
    pxMax = ((maxLng - bMinLng) / Math.max(1e-9, bMaxLng - bMinLng)) * fullW;
    pyMin = ((bMaxLat - maxLat) / Math.max(1e-9, bMaxLat - bMinLat)) * fullH;
    pyMax = ((bMaxLat - minLat) / Math.max(1e-9, bMaxLat - bMinLat)) * fullH;
  } else {
    throw new Error(`Unsupported CRS (${epsgCode}) for direct ROI crop.`);
  }

  const x0 = Math.max(0, Math.floor(pxMin));
  const y0 = Math.max(0, Math.floor(pyMin));
  const x1 = Math.min(fullW, Math.ceil(pxMax));
  const y1 = Math.min(fullH, Math.ceil(pyMax));

  if (x1 - x0 < 8 || y1 - y0 < 8) {
    throw new Error(
      'Selected ROI / BBox does not overlap enough of this scene footprint. Adjust BBox or select a different scene.'
    );
  }

  const winW = x1 - x0;
  const winH = y1 - y0;

  // Select best COG overview if full-res crop exceeds maxOutputDim so Range transfers stay fast (< 15 MB)
  let targetImg: GeoTIFFImage = baseImg;
  const imgCount = await tiff.getImageCount();
  const desiredScale = Math.max(1, winW / maxOutputDim, winH / maxOutputDim);

  if (desiredScale > 1.25 && imgCount > 1) {
    for (let i = 1; i < imgCount; i++) {
      const ov = await tiff.getImage(i);
      const ovScale = fullW / ov.getWidth();
      if (ovScale <= desiredScale * 1.15) {
        targetImg = ov;
      } else {
        break;
      }
    }
  }

  const scaleX = targetImg.getWidth() / fullW;
  const scaleY = targetImg.getHeight() / fullH;
  const ovX0 = Math.max(0, Math.floor(x0 * scaleX));
  const ovY0 = Math.max(0, Math.floor(y0 * scaleY));
  const ovX1 = Math.min(targetImg.getWidth(), Math.max(ovX0 + 8, Math.ceil(x1 * scaleX)));
  const ovY1 = Math.min(targetImg.getHeight(), Math.max(ovY0 + 8, Math.ceil(y1 * scaleY)));

  const ovWinW = ovX1 - ovX0;
  const ovWinH = ovY1 - ovY0;

  const outScale = Math.min(1, maxOutputDim / Math.max(ovWinW, ovWinH));
  const outW = Math.max(8, Math.round(ovWinW * outScale));
  const outH = Math.max(8, Math.round(ovWinH * outScale));

  onProgress?.({
    stage: 'cog-range-read',
    pct: 38,
    message: `Downloading ROI COG tiles (${outW}×${outH} px via Range Requests)...`,
  });

  const raster = await targetImg.readRasters({
    window: [ovX0, ovY0, ovX1, ovY1],
    width: outW,
    height: outH,
    interleave: true,
    signal,
  });

  if (signal?.aborted) throw new Error('Operation aborted');

  const spp = targetImg.getSamplesPerPixel() || 3;
  const uint8Pixels = normalizeInterleavedToUint8(raster as ArrayLike<number>, outW, outH, spp);

  onProgress?.({
    stage: 'geotiff-encode',
    pct: 78,
    message: `Encoding georeferenced ${outW}×${outH} GeoTIFF (${epsgCode})...`,
  });

  // Compute exact CRS origin & pixel scale of cropped output image using baseImg affine transform
  // (COG overview IFDs typically omit ModelTiepoint/ModelPixelScale tags)
  const ovResX = res[0] / scaleX;
  const ovResY = res[1] / scaleY;
  const tieX = origin[0] + ovX0 * ovResX;
  const tieY = origin[1] + ovY0 * ovResY;
  const outResX = (ovResX * ovWinW) / outW;
  const outResY = (ovResY * ovWinH) / outH;

  const tiffMetadata: Record<string, unknown> = {
    width: outW,
    height: outH,
    ModelPixelScale: [Math.abs(outResX), Math.abs(outResY), 0],
    ModelTiepoint: [0, 0, 0, tieX, tieY, 0],
    GTModelTypeGeoKey: geoKeys.GTModelTypeGeoKey ?? (epsgNum === 4326 ? 2 : 1),
    GTRasterTypeGeoKey: geoKeys.GTRasterTypeGeoKey ?? 1,
    GeogAngularUnitsGeoKey: geoKeys.GeogAngularUnitsGeoKey ?? 9102,
  };
  if (epsgNum === 4326) {
    tiffMetadata.GeographicTypeGeoKey = 4326;
  } else if (epsgNum) {
    tiffMetadata.ProjectedCSTypeGeoKey = epsgNum;
    tiffMetadata.ProjLinearUnitsGeoKey = geoKeys.ProjLinearUnitsGeoKey ?? 9001;
  }

  const ab = await writeArrayBuffer(uint8Pixels, tiffMetadata);
  const buffer = Buffer.from(ab);

  // Derive accurate WGS84 bounding box of the cropped GeoTIFF
  const crsRight = tieX + outW * outResX;
  const crsBottom = tieY + outH * outResY;
  const tlWgs = imageCrsToWgs84(tieX, tieY, epsgNum);
  const brWgs = imageCrsToWgs84(crsRight, crsBottom, epsgNum);
  const trWgs = imageCrsToWgs84(crsRight, tieY, epsgNum);
  const blWgs = imageCrsToWgs84(tieX, crsBottom, epsgNum);

  let outBounds: BBox4 = cropBbox;
  if (tlWgs && brWgs && trWgs && blWgs) {
    outBounds = [
      +Math.min(tlWgs[0], brWgs[0], trWgs[0], blWgs[0]).toFixed(6),
      +Math.min(tlWgs[1], brWgs[1], trWgs[1], blWgs[1]).toFixed(6),
      +Math.max(tlWgs[0], brWgs[0], trWgs[0], blWgs[0]).toFixed(6),
      +Math.max(tlWgs[1], brWgs[1], trWgs[1], blWgs[1]).toFixed(6),
    ];
  }

  const gsdCm =
    epsgNum === 4326
      ? +(Math.abs(outResX) * 111320 * 100).toFixed(1)
      : +(Math.abs(outResX) * 100).toFixed(1);

  return {
    buffer,
    width: outW,
    height: outH,
    samplesPerPixel: spp,
    epsgCode,
    gsdCm: gsdCm > 0 ? gsdCm : 1000,
    bounds: outBounds,
    pixelWindow: [ovX0, ovY0, ovX1, ovY1],
  };
}
