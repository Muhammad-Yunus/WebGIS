import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { Router, type Request, type Response } from 'express';
import { fromArrayBuffer } from 'geotiff';
import {
  createDownloadTicket,
  requireAuth,
  verifyDownloadTicket,
  type AuthenticatedRequest,
} from '../auth.ts';
import type { StoredDetectionRow, StoredRoiRow, StoredSceneRow, StoredUploadSessionRow } from '../db.ts';
import {
  appendWorkerLog,
  getSceneById,
  insertScene,
  replaceSceneDetections,
  saveUploadSession,
  upsertJob,
  upsertRoi,
} from '../repo.ts';
import {
  abortMultipartStorageUpload,
  completeMultipartStorageUpload,
  createMultipartStorageUpload,
  putStorageBuffer,
  uploadStoragePart,
} from '../rustfs.ts';
import { cropCogToGeoTiff, type BBox4 } from '../gisCrop.ts';

export const gisPublicRouter = Router();
export const gisRouter = Router();
gisRouter.use(requireAuth);

const MAX_FULL_STREAM_BYTES = 512 * 1024 * 1024; // 512 MB cap for remote-to-RustFS full TIFF import

const ALLOWED_GIS_HOSTS = [
  'earth-search.aws.element84.com',
  'sentinel-cogs.s3.us-west-2.amazonaws.com',
  'sentinel-cogs.s3.amazonaws.com',
  'api.openaerialmap.org',
  'oin-hotosm-temp.s3.amazonaws.com',
  'oin-hotosm.s3.amazonaws.com',
  'tiles.openaerialmap.org',
  'planetarycomputer.microsoft.com',
  'overpass-api.de',
  'overpass.kumi.systems',
];

function isPrivateOrLocalIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 127) return true; // 127.0.0.0/8 loopback
    if (parts[0] === 10) return true; // 10.0.0.0/8 private
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true; // 172.16.0.0/12
    if (parts[0] === 192 && parts[1] === 168) return true; // 192.168.0.0/16
    if (parts[0] === 169 && parts[1] === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (parts[0] === 0) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // unique local
    if (lower.startsWith('fe80:')) return true; // link-local
    if (lower.startsWith('::ffff:')) {
      return isPrivateOrLocalIp(lower.slice(7));
    }
    return false;
  }
  return true;
}

function isHostAllowlisted(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (ALLOWED_GIS_HOSTS.includes(host)) return true;
  // Allow official OpenAerialMap / AWS Sentinel COG S3 buckets
  if (host.endsWith('.s3.amazonaws.com') && (host.startsWith('oin-hotosm') || host.startsWith('sentinel-cogs'))) {
    return true;
  }
  if (host.endsWith('.s3.us-west-2.amazonaws.com') && host.startsWith('sentinel-cogs')) {
    return true;
  }
  return false;
}

export async function validateSafeGisUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Malformed URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS URLs are permitted for external GIS sources.');
  }
  if (!isHostAllowlisted(parsed.hostname)) {
    throw new Error(`Host "${parsed.hostname}" is not in the verified GIS source allowlist.`);
  }
  if (net.isIP(parsed.hostname)) {
    if (isPrivateOrLocalIp(parsed.hostname)) {
      throw new Error('Private or loopback IP addresses are blocked.');
    }
  } else {
    const addrs = await dns.lookup(parsed.hostname, { all: true });
    if (addrs.length === 0 || addrs.some((a) => isPrivateOrLocalIp(a.address))) {
      throw new Error('Resolved address points to a blocked private/internal range.');
    }
  }
  return parsed;
}

async function fetchGisWithConnectTimeout(
  rawUrl: string,
  opts: { method?: 'GET' | 'HEAD'; headers?: Record<string, string>; connectTimeoutMs?: number; externalSignal?: AbortSignal } = {}
): Promise<globalThis.Response> {
  const { method = 'GET', headers = {}, connectTimeoutMs = 20000, externalSignal } = opts;
  let currentUrl = rawUrl;

  for (let hop = 0; hop < 4; hop++) {
    const safeUrl = await validateSafeGisUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error('Upstream GIS server connection timed out.'));
    }, connectTimeoutMs);

    const onExternalAbort = () => controller.abort(externalSignal?.reason);
    if (externalSignal) {
      if (externalSignal.aborted) {
        clearTimeout(timer);
        throw new Error('Request aborted');
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    let resp: globalThis.Response;
    try {
      resp = await fetch(safeUrl.toString(), {
        method,
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }

    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      if (!loc) return resp;
      await resp.body?.cancel().catch(() => undefined);
      currentUrl = new URL(loc, safeUrl).toString();
      continue;
    }

    return resp;
  }

  throw new Error('Too many redirects from upstream GIS server.');
}

async function streamSafeGisDownload(
  rawUrl: string,
  filename: string,
  req: Request,
  res: Response
): Promise<void> {
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_') || 'geospatial_dataset.tif';
  const abortCtrl = new AbortController();
  req.on('close', () => {
    if (!res.writableEnded) {
      abortCtrl.abort();
    }
  });

  const upstream = await fetchGisWithConnectTimeout(rawUrl, {
    method: 'GET',
    connectTimeoutMs: 25000,
    externalSignal: abortCtrl.signal,
  });

  if (!upstream.ok || !upstream.body) {
    res.status(502).json({ error: `Upstream GIS server returned HTTP ${upstream.status}` });
    return;
  }

  const cl = upstream.headers.get('content-length');
  const ct = upstream.headers.get('content-type') || 'image/tiff';
  res.setHeader('Content-Type', ct);
  if (cl) res.setHeader('Content-Length', cl);
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  res.setHeader('Cache-Control', 'no-store');

  const nodeStream = Readable.fromWeb(upstream.body as unknown as WebReadableStream);
  await pipeline(nodeStream, res);
}

gisPublicRouter.get('/download-stream', async (req, res) => {
  try {
    const ticket = String(req.query.ticket || '');
    const payload = verifyDownloadTicket(ticket);
    if (!payload || payload.kind !== 'gis' || !payload.url) {
      res.status(401).json({ error: 'Invalid or expired download ticket.' });
      return;
    }
    await appendWorkerLog(
      payload.userId,
      'GIS-Hub',
      'info',
      `Streaming native download: ${payload.filename}`
    );
    await streamSafeGisDownload(payload.url, payload.filename, req, res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Download stream failed' });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

export interface GisSearchResult {
  id: string;
  provider: 'sentinel-2-l2a' | 'openaerialmap';
  title: string;
  sensorType: 'Satellite Imagery' | 'UAV Orthomosaic';
  acquisitionDate: string;
  gsdCm: number;
  epsgCode: string;
  cloudCoverPct: number | null;
  bounds: [number, number, number, number];
  sizeBytes: number | null;
  downloadUrl: string;
  thumbnailUrl: string | null;
  bandUrls: Record<string, string>;
  bands: string[];
  platform: string;
}

// Search live real GIS STAC / Catalog APIs (Sentinel-2 L2A & OpenAerialMap)
gisRouter.post('/search', async (req: AuthenticatedRequest, res) => {
  try {
    const {
      source = 'sentinel-2-l2a',
      bbox = [-122.52, 37.70, -122.35, 37.83],
      maxCloud = 30,
      limit = 8,
    } = req.body ?? {};

    if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      res.status(400).json({ error: 'bbox must be [minLng, minLat, maxLng, maxLat].' });
      return;
    }

    const safeLimit = Math.max(1, Math.min(20, Number(limit) || 8));

    if (source === 'openaerialmap') {
      const oamUrl = new URL('https://api.openaerialmap.org/meta');
      oamUrl.searchParams.set('bbox', bbox.join(','));
      oamUrl.searchParams.set('limit', String(safeLimit));
      oamUrl.searchParams.set('has_tiled', 'true');

      const resp = await fetch(oamUrl.toString(), { signal: AbortSignal.timeout(9000) });
      if (!resp.ok) {
        res.status(502).json({ error: `OpenAerialMap API returned HTTP ${resp.status}` });
        return;
      }
      const data = (await resp.json()) as {
        results?: Array<{
          _id: string;
          title?: string;
          uuid: string;
          bbox?: [number, number, number, number];
          gsd?: number;
          acquisition_end?: string;
          acquisition_start?: string;
          file_size?: number;
          projection?: string;
          platform?: string;
          provider?: string;
          properties?: { thumbnail?: string };
        }>;
      };

      const items: GisSearchResult[] = (data.results ?? [])
        .filter((r) => typeof r.uuid === 'string' && r.uuid.startsWith('https://') && Array.isArray(r.bbox))
        .map((r) => ({
          id: r._id,
          provider: 'openaerialmap',
          title: r.title || `OAM Orthomosaic ${r._id.slice(-6)}`,
          sensorType: 'UAV Orthomosaic',
          acquisitionDate: (r.acquisition_end || r.acquisition_start || new Date().toISOString()).slice(0, 10),
          gsdCm: typeof r.gsd === 'number' && r.gsd > 0 ? +(r.gsd * 100).toFixed(1) : 5.0,
          epsgCode: r.projection?.match(/EPSG:\d+/)?.[0] ?? 'EPSG:4326',
          cloudCoverPct: null,
          bounds: r.bbox!,
          sizeBytes: typeof r.file_size === 'number' ? r.file_size : null,
          downloadUrl: r.uuid,
          thumbnailUrl:
            r.properties?.thumbnail && r.properties.thumbnail.startsWith('https://')
              ? r.properties.thumbnail
              : null,
          bandUrls: { visual: r.uuid },
          bands: ['B1 (Red)', 'B2 (Green)', 'B3 (Blue)'],
          platform: r.platform || r.provider || 'UAV / Aerial',
        }));

      await appendWorkerLog(
        req.user!.id,
        'GIS-Hub',
        'info',
        `OpenAerialMap search [${bbox.map((v) => v.toFixed(2)).join(', ')}] returned ${items.length} orthomosaics.`
      );
      res.json({ results: items });
      return;
    }

    // Default: Element84 Earth Search Sentinel-2 L2A STAC v1
    const stacBody = {
      collections: ['sentinel-2-l2a'],
      bbox,
      limit: safeLimit,
      query: {
        'eo:cloud_cover': { lte: Math.max(1, Math.min(100, Number(maxCloud) || 30)) },
      },
      sortby: [{ field: 'properties.datetime', direction: 'desc' }],
    };

    const resp = await fetch('https://earth-search.aws.element84.com/v1/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(stacBody),
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) {
      res.status(502).json({ error: `Earth Search STAC returned HTTP ${resp.status}` });
      return;
    }

    const stac = (await resp.json()) as {
      features?: Array<{
        id: string;
        bbox?: [number, number, number, number];
        properties?: {
          datetime?: string;
          'eo:cloud_cover'?: number;
          'proj:epsg'?: number;
          platform?: string;
        };
        assets?: Record<
          string,
          { href?: string; 'file:size'?: number; title?: string }
        >;
      }>;
    };

    const items: GisSearchResult[] = (stac.features ?? [])
      .filter((f) => f.bbox && f.assets?.visual?.href)
      .map((f) => {
        const assets = f.assets!;
        const bandUrls: Record<string, string> = {};
        if (assets.visual?.href) bandUrls.visual = assets.visual.href;
        if (assets.red?.href) bandUrls.red = assets.red.href;
        if (assets.green?.href) bandUrls.green = assets.green.href;
        if (assets.blue?.href) bandUrls.blue = assets.blue.href;
        if (assets.nir?.href) bandUrls.nir = assets.nir.href;

        return {
          id: f.id,
          provider: 'sentinel-2-l2a',
          title: f.id,
          sensorType: 'Satellite Imagery',
          acquisitionDate: (f.properties?.datetime || new Date().toISOString()).slice(0, 10),
          gsdCm: 1000, // 10 m/px Sentinel-2 RGB/NIR
          epsgCode: f.properties?.['proj:epsg'] ? `EPSG:${f.properties['proj:epsg']}` : 'EPSG:32610',
          cloudCoverPct:
            typeof f.properties?.['eo:cloud_cover'] === 'number'
              ? +f.properties['eo:cloud_cover'].toFixed(1)
              : null,
          bounds: f.bbox!,
          sizeBytes: typeof assets.visual?.['file:size'] === 'number' ? assets.visual['file:size'] : null,
          downloadUrl: assets.visual!.href!,
          thumbnailUrl: assets.thumbnail?.href ?? null,
          bandUrls,
          bands: ['B2 (Blue)', 'B3 (Green)', 'B4 (Red)', 'B8 (NIR)'],
          platform: f.properties?.platform || 'Sentinel-2',
        };
      });

    await appendWorkerLog(
      req.user!.id,
      'GIS-Hub',
      'info',
      `Earth Search Sentinel-2 L2A query returned ${items.length} real COG scenes.`
    );
    res.json({ results: items });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to search GIS data catalogs.',
    });
  }
});

// Safe SSRF-validated thumbnail proxy
gisRouter.get('/thumbnail', async (req, res) => {
  try {
    const raw = String(req.query.url || '');
    const safeUrl = await validateSafeGisUrl(raw);
    const resp = await fetch(safeUrl.toString(), { signal: AbortSignal.timeout(7000) });
    if (!resp.ok) {
      res.status(resp.status).end();
      return;
    }
    const ct = resp.headers.get('content-type') || 'image/jpeg';
    if (!ct.startsWith('image/')) {
      res.status(415).end();
      return;
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    res.setHeader('Content-Type', ct);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(buf);
  } catch {
    res.status(400).end();
  }
});

// Issue short-lived signed download ticket so browser downloads large GeoTIFFs natively without Blob RAM buffering
gisRouter.post('/download-ticket', async (req: AuthenticatedRequest, res) => {
  try {
    const raw = String(req.body?.url || '');
    const filename = String(req.body?.filename || 'geospatial_dataset.tif').replace(/[^a-zA-Z0-9._-]/g, '_');
    const safeUrl = await validateSafeGisUrl(raw);
    const ticket = createDownloadTicket({
      userId: req.user!.id,
      kind: 'gis',
      url: safeUrl.toString(),
      filename,
    });
    res.json({
      ticket,
      downloadPath: `/api/gis/download-stream?ticket=${encodeURIComponent(ticket)}`,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid GIS download URL' });
  }
});

// Direct Bearer-authenticated download fallback (also supports huge GeoTIFF streaming without fixed stream timeout)
gisRouter.get('/download', async (req: AuthenticatedRequest, res) => {
  try {
    const raw = String(req.query.url || '');
    const filename = String(req.query.filename || 'geospatial_dataset.tif').replace(/[^a-zA-Z0-9._-]/g, '_');
    await appendWorkerLog(req.user!.id, 'GIS-Hub', 'info', `Direct download started: ${filename}`);
    await streamSafeGisDownload(raw, filename, req, res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Download failed' });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

export interface GisImportProgressPayload {
  stage: string;
  pct: number;
  loadedBytes?: number;
  totalBytes?: number;
  speedMbps?: number;
  message: string;
}

function isValidBbox4(v: unknown): v is BBox4 {
  return (
    Array.isArray(v) &&
    v.length === 4 &&
    v.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
    v[2] > v[0] &&
    v[3] > v[1]
  );
}

// Download ONLY the ROI/BBox slice of a remote COG as a real georeferenced GeoTIFF (HTTP Range Requests)
gisRouter.post('/download-crop', async (req: AuthenticatedRequest, res) => {
  const abortCtrl = new AbortController();
  req.on('close', () => {
    if (!res.writableEnded) abortCtrl.abort();
  });

  try {
    const raw = String(req.body?.url || '');
    const filename = String(req.body?.filename || 'roi_crop.tif').replace(/[^a-zA-Z0-9._-]/g, '_');
    const cropBbox = req.body?.cropBbox;
    const itemBounds = isValidBbox4(req.body?.itemBounds) ? req.body.itemBounds : undefined;
    const fallbackEpsg = typeof req.body?.epsgCode === 'string' ? req.body.epsgCode : undefined;

    if (!isValidBbox4(cropBbox)) {
      res.status(400).json({ error: 'Valid cropBbox [minLng, minLat, maxLng, maxLat] is required.' });
      return;
    }

    const safeUrl = await validateSafeGisUrl(raw);
    const cropped = await cropCogToGeoTiff({
      url: safeUrl.toString(),
      cropBbox,
      itemBounds,
      fallbackEpsg,
      maxOutputDim: 2048,
      signal: abortCtrl.signal,
    });

    await appendWorkerLog(
      req.user!.id,
      'GIS-Hub',
      'success',
      `Downloaded ROI GeoTIFF crop ${filename} (${cropped.width}×${cropped.height}, ${(cropped.buffer.length / (1024 * 1024)).toFixed(2)} MB).`
    );

    res.setHeader('Content-Type', 'image/tiff');
    res.setHeader('Content-Length', String(cropped.buffer.length));
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Crop-Dimensions', `${cropped.width}x${cropped.height}`);
    res.setHeader('X-Crop-Epsg', cropped.epsgCode);
    res.setHeader('X-Crop-Bounds', JSON.stringify(cropped.bounds));
    res.setHeader('Cache-Control', 'no-store');
    res.send(cropped.buffer);
  } catch (err) {
    if (!res.headersSent) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'ROI crop download failed.' });
    }
  }
});

async function executeGisImport(params: {
  userId: string;
  item: Record<string, unknown>;
  mode: 'roi-crop' | 'cog-overview' | 'full-stream';
  cropBbox?: BBox4;
  signal?: AbortSignal;
  onProgress?: (p: GisImportProgressPayload) => void;
}): Promise<{ scene: StoredSceneRow; roi: StoredRoiRow }> {
  const { userId, item, mode, cropBbox, signal, onProgress } = params;

  const safeUrl = await validateSafeGisUrl(String(item.downloadUrl));
  const title = String(item.title || item.id || 'GIS_Scene');
  const suffix = mode === 'roi-crop' ? '_roi.tif' : '.tif';
  const safeFilename = `${title.replace(/[^a-zA-Z0-9._-]/g, '_')}${suffix}`;

  onProgress?.({
    stage: 'init',
    pct: 3,
    message: mode === 'full-stream' ? 'Checking remote GeoTIFF size...' : 'Initializing GIS import...',
  });

  // Head request to inspect actual remote file size when streaming full file
  let contentLength = Number(item.sizeBytes || 0);
  if (mode === 'full-stream') {
    try {
      const headResp = await fetchGisWithConnectTimeout(safeUrl.toString(), {
        method: 'HEAD',
        connectTimeoutMs: 10000,
        externalSignal: signal,
      });
      const cl = Number(headResp.headers.get('content-length') || 0);
      if (cl > 0) contentLength = cl;
    } catch {
      // Proceed using STAC metadata or unknown length
    }

    if (contentLength > MAX_FULL_STREAM_BYTES) {
      const sizeMb = Math.round(contentLength / (1024 * 1024));
      throw Object.assign(
        new Error(
          `GeoTIFF is ${sizeMb} MB (exceeds 512 MB full-stream RustFS import limit). Use "ROI Crop" or "COG Range Stream" instead.`
        ),
        { statusCode: 413 }
      );
    }
  }

  const now = new Date().toISOString();
  const sceneId = `scn_${crypto.randomUUID()}`;
  const storageKey = `scenes/${userId}/${sceneId}_${safeFilename}`;

  let finalCogUrl = safeUrl.toString();
  let finalStorageKey = `scenes/${userId}/${sceneId}_manifest.json`;
  let finalSizeBytes = contentLength;
  let finalSha256: string | null = null;
  let epsgCode = String(item.epsgCode || 'EPSG:4326');
  let gsdCm = Number(item.gsdCm || 1000);
  let bounds: BBox4 = item.bounds as BBox4;
  let workerLabel = 'COG STAC Sync';
  let jobDetailPrefix = 'COG Stream + Manifest in RustFS';

  if (mode === 'roi-crop') {
    const targetBbox: BBox4 = cropBbox && isValidBbox4(cropBbox) ? cropBbox : (item.bounds as BBox4);
    const cropped = await cropCogToGeoTiff({
      url: safeUrl.toString(),
      cropBbox: targetBbox,
      itemBounds: isValidBbox4(item.bounds) ? item.bounds : undefined,
      fallbackEpsg: epsgCode,
      maxOutputDim: 2048,
      signal,
      onProgress: (ev) =>
        onProgress?.({
          stage: ev.stage,
          pct: ev.pct,
          message: ev.message,
        }),
    });

    onProgress?.({
      stage: 'rustfs-upload',
      pct: 86,
      loadedBytes: cropped.buffer.length,
      totalBytes: cropped.buffer.length,
      message: `Uploading cropped GeoTIFF (${(cropped.buffer.length / (1024 * 1024)).toFixed(2)} MB) to RustFS...`,
    });

    const stored = await putStorageBuffer(storageKey, cropped.buffer, 'image/tiff');
    finalCogUrl = stored.storageUrl;
    finalStorageKey = storageKey;
    finalSizeBytes = cropped.buffer.length;
    finalSha256 = stored.sha256;
    epsgCode = cropped.epsgCode;
    gsdCm = cropped.gsdCm;
    bounds = cropped.bounds;
    workerLabel = 'COG ROI Crop -> RustFS';
    jobDetailPrefix = `ROI Crop (${cropped.width}×${cropped.height}) in RustFS`;
  } else if (mode === 'full-stream') {
    const upstream = await fetchGisWithConnectTimeout(safeUrl.toString(), {
      method: 'GET',
      connectTimeoutMs: 25000,
      externalSignal: signal,
    });
    if (!upstream.ok || !upstream.body) {
      throw Object.assign(new Error(`Remote GIS source returned HTTP ${upstream.status}`), { statusCode: 502 });
    }

    const clHeader = Number(upstream.headers.get('content-length') || 0);
    if (clHeader > MAX_FULL_STREAM_BYTES) {
      await upstream.body.cancel().catch(() => undefined);
      throw Object.assign(new Error('Remote GeoTIFF exceeded 512 MB full-stream limit.'), { statusCode: 413 });
    }
    if (clHeader > 0) contentLength = clHeader;

    const chunkSize = 8 * 1024 * 1024; // 8 MB S3 parts -> fewer network round-trips
    const totalChunks = contentLength > 0 ? Math.max(1, Math.ceil(contentLength / chunkSize)) : 1;
    const uploadId = `upl_${crypto.randomUUID()}`;
    const { s3UploadId } = await createMultipartStorageUpload(storageKey, 'image/tiff');

    const session: StoredUploadSessionRow = {
      id: uploadId,
      owner_id: userId,
      filename: safeFilename,
      content_type: 'image/tiff',
      total_bytes: contentLength,
      chunk_size: chunkSize,
      total_chunks: totalChunks,
      uploaded_bytes: 0,
      storage_key: storageKey,
      s3_upload_id: s3UploadId,
      target_type: 'scene',
      status: 'uploading',
      chunks_json: {},
      metadata_json: { source: item.provider, remoteUrl: safeUrl.toString() },
      created_at: now,
      updated_at: now,
    };
    await saveUploadSession(session);

    const reader = upstream.body.getReader();
    let pending = Buffer.alloc(0);
    let partNumber = 1;
    let streamedBytes = 0;
    let lastDbPersistAt = Date.now();
    let lastProgressAt = 0;
    const streamStartedAt = performance.now();
    const parts: Array<{ partNumber: number; etag: string }> = [];

    const emitStreamProgress = (force = false, note?: string) => {
      const nowMs = Date.now();
      if (!force && nowMs - lastProgressAt < 350) return;
      lastProgressAt = nowMs;
      const elapsedSec = Math.max(0.1, (performance.now() - streamStartedAt) / 1000);
      const speedMbps = +((streamedBytes / (1024 * 1024)) / elapsedSec).toFixed(2);
      const total = contentLength > 0 ? contentLength : streamedBytes;
      const pct = contentLength > 0 ? Math.min(92, Math.max(5, Math.round((streamedBytes / contentLength) * 90))) : 50;
      onProgress?.({
        stage: 'streaming-rustfs',
        pct,
        loadedBytes: streamedBytes,
        totalBytes: total,
        speedMbps,
        message:
          note ||
          `Streaming to RustFS: ${(streamedBytes / (1024 * 1024)).toFixed(1)}${contentLength > 0 ? ` / ${(contentLength / (1024 * 1024)).toFixed(1)}` : ''} MB`,
      });
    };

    const flushPart = async (partBuf: Buffer) => {
      const t0 = performance.now();
      const { etag, sha256 } = await uploadStoragePart(storageKey, s3UploadId || '', partNumber, partBuf);
      const dur = Math.max(1, Math.round(performance.now() - t0));
      const tput = +((partBuf.length / (1024 * 1024)) / (dur / 1000)).toFixed(2);
      parts.push({ partNumber, etag });
      session.chunks_json[String(partNumber)] = {
        partNumber,
        sizeBytes: partBuf.length,
        sha256,
        etag,
        status: 'uploaded',
        durationMs: dur,
        throughputMbps: tput,
        uploadedAt: new Date().toISOString(),
      };
      session.uploaded_bytes += partBuf.length;
      session.total_bytes = Math.max(session.total_bytes, session.uploaded_bytes);
      session.updated_at = new Date().toISOString();
      if (partNumber % 4 === 0 || Date.now() - lastDbPersistAt > 8000) {
        lastDbPersistAt = Date.now();
        await saveUploadSession(session).catch(() => undefined);
      }
      partNumber++;
      emitStreamProgress(true);
    };

    try {
      emitStreamProgress(true, 'Connected to upstream GIS S3, starting stream...');
      while (true) {
        if (signal?.aborted) {
          await reader.cancel().catch(() => undefined);
          throw new Error('Import cancelled by client.');
        }
        const { done, value } = await reader.read();
        if (done) break;
        streamedBytes += value.byteLength;
        if (streamedBytes > MAX_FULL_STREAM_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw Object.assign(new Error('Remote GeoTIFF exceeded 512 MB full-stream limit.'), { statusCode: 413 });
        }
        pending = Buffer.concat([pending, Buffer.from(value)]);
        emitStreamProgress(false);
        while (pending.length >= chunkSize) {
          const slice = pending.subarray(0, chunkSize);
          pending = pending.subarray(chunkSize);
          await flushPart(slice);
        }
      }
      if (pending.length > 0) {
        await flushPart(pending);
      }

      onProgress?.({
        stage: 'completing',
        pct: 94,
        loadedBytes: streamedBytes,
        totalBytes: contentLength || streamedBytes,
        message: 'Finalizing RustFS multipart upload...',
      });

      const completed = await completeMultipartStorageUpload(storageKey, s3UploadId || '', parts);
      session.status = 'completed';
      session.total_chunks = parts.length;
      session.uploaded_bytes = completed.sizeBytes;
      session.updated_at = new Date().toISOString();
      await saveUploadSession(session);

      finalCogUrl = completed.storageUrl;
      finalStorageKey = storageKey;
      finalSizeBytes = completed.sizeBytes;
      finalSha256 = completed.sha256;
      workerLabel = 'RustFS Multipart';
      jobDetailPrefix = 'Full GeoTIFF in RustFS';
    } catch (streamErr) {
      session.status = signal?.aborted ? 'aborted' : 'error';
      session.updated_at = new Date().toISOString();
      await saveUploadSession(session).catch(() => undefined);
      await abortMultipartStorageUpload(storageKey, s3UploadId).catch(() => undefined);
      throw streamErr;
    }
  } else {
    onProgress?.({
      stage: 'cog-manifest',
      pct: 35,
      message: 'Reading remote COG header & storing manifest in RustFS...',
    });

    const manifestBuf = Buffer.from(
      JSON.stringify(
        {
          schema: 'webgis.stac.cog.v1',
          itemId: item.id,
          provider: item.provider,
          bounds,
          epsgCode,
          gsdCm,
          bandUrls: item.bandUrls ?? { visual: safeUrl.toString() },
          importedAt: now,
        },
        null,
        2
      )
    );
    const stored = await putStorageBuffer(finalStorageKey, manifestBuf, 'application/json');
    finalSha256 = stored.sha256;

    try {
      const rangeResp = await fetch(safeUrl.toString(), {
        headers: { Range: 'bytes=0-65535' },
        signal: AbortSignal.timeout(6000),
      });
      if (rangeResp.ok) {
        const ab = await rangeResp.arrayBuffer();
        const tiff = await fromArrayBuffer(ab);
        const img = await tiff.getImage();
        const geoKeys = img.getGeoKeys?.() ?? {};
        const code = geoKeys.ProjectedCSTypeGeoKey || geoKeys.GeographicTypeGeoKey;
        if (code) epsgCode = `EPSG:${code}`;
      }
    } catch {
      // Use STAC metadata
    }

    if (item.thumbnailUrl && typeof item.thumbnailUrl === 'string') {
      try {
        const thumbSafe = await validateSafeGisUrl(item.thumbnailUrl);
        const thumbResp = await fetch(thumbSafe.toString(), { signal: AbortSignal.timeout(7000) });
        if (thumbResp.ok) {
          const thumbBuf = Buffer.from(await thumbResp.arrayBuffer());
          await putStorageBuffer(`scenes/${userId}/${sceneId}_preview.jpg`, thumbBuf, 'image/jpeg');
        }
      } catch {
        // Optional preview cache
      }
    }
    onProgress?.({ stage: 'cog-manifest', pct: 85, message: 'Saving COG scene metadata...' });
  }

  onProgress?.({
    stage: 'db-save',
    pct: 96,
    message: 'Persisting scene & ROI in PostgreSQL...',
  });

  const scene: StoredSceneRow = {
    id: sceneId,
    owner_id: userId,
    project_id: null,
    name: safeFilename,
    title,
    location_label: `Lat ${((bounds[1] + bounds[3]) / 2).toFixed(4)}° · Lon ${((bounds[0] + bounds[2]) / 2).toFixed(4)}°`,
    sensor_type: String(item.sensorType || 'Satellite Imagery'),
    epsg_code: epsgCode,
    gsd_cm: gsdCm,
    size_bytes: finalSizeBytes || 0,
    acquisition_date: String(item.acquisitionDate || now.slice(0, 10)),
    status: 'ready',
    progress: 100,
    storage_key: finalStorageKey,
    cog_url: finalCogUrl,
    source_provider: String(item.provider || 'stac-cog'),
    source_item_id: String(item.id || ''),
    bounds_json: bounds,
    bands_json: Array.isArray(item.bands) ? (item.bands as string[]) : ['B2 (Blue)', 'B3 (Green)', 'B4 (Red)', 'B8 (NIR)'],
    band_urls_json: (item.bandUrls as Record<string, string>) ?? { visual: safeUrl.toString() },
    sha256: finalSha256,
    created_at: now,
  };
  await insertScene(scene);

  const [minLng, minLat, maxLng, maxLat] = bounds;
  const padLng = mode === 'roi-crop' ? (maxLng - minLng) * 0.05 : (maxLng - minLng) * 0.2;
  const padLat = mode === 'roi-crop' ? (maxLat - minLat) * 0.05 : (maxLat - minLat) * 0.2;
  const roiGeom: GeoJSON.Polygon = {
    type: 'Polygon',
    coordinates: [
      [
        [minLng + padLng, minLat + padLat],
        [maxLng - padLng, minLat + padLat],
        [maxLng - padLng, maxLat - padLat],
        [minLng + padLng, maxLat - padLat],
        [minLng + padLng, minLat + padLat],
      ],
    ],
  };
  const defaultRoi: StoredRoiRow = {
    id: `roi_${crypto.randomUUID()}`,
    owner_id: userId,
    scene_id: scene.id,
    name: mode === 'roi-crop' ? 'ROI #1 (Cropped Import)' : 'ROI #1 (Primary Scene Core)',
    visible: true,
    geometry_json: roiGeom,
    area_sqm: Math.round(
      Math.abs((maxLng - minLng - 2 * padLng) * 111320 * Math.cos(((minLat + maxLat) / 2) * (Math.PI / 180))) *
        Math.abs((maxLat - minLat - 2 * padLat) * 111320)
    ),
    created_at: now,
  };
  await upsertRoi(defaultRoi);

  await upsertJob({
    id: `job_${sceneId}`,
    owner_id: userId,
    code: `GIS-${sceneId.slice(-4).toUpperCase()}`,
    name: `Import · ${safeFilename}`,
    worker: workerLabel,
    model_or_tool: String(item.provider),
    status: 'completed',
    progress: 100,
    detail: `${epsgCode} · ${jobDetailPrefix}`,
    started_at: now,
  });
  await appendWorkerLog(
    userId,
    'GIS-Hub',
    'success',
    `Imported ${safeFilename} from ${item.provider} (${epsgCode}, ${jobDetailPrefix}).`
  );

  return { scene, roi: defaultRoi };
}

// NDJSON Streaming GIS Import with live MB/%, speed, and ROI Crop support
gisRouter.post('/import-stream', async (req: AuthenticatedRequest, res) => {
  const { item, mode = 'roi-crop', cropBbox } = req.body ?? {};
  if (!item || typeof item.downloadUrl !== 'string' || !Array.isArray(item.bounds)) {
    res.status(400).json({ error: 'Valid GIS catalog item is required.' });
    return;
  }

  const abortCtrl = new AbortController();
  req.on('close', () => {
    if (!res.writableEnded) {
      abortCtrl.abort();
    }
  });

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const writeLine = (obj: unknown) => {
    if (!res.writableEnded) {
      res.write(`${JSON.stringify(obj)}\n`);
    }
  };

  try {
    const resolvedMode: 'roi-crop' | 'cog-overview' | 'full-stream' =
      mode === 'full-stream' || mode === 'cog-overview' || mode === 'roi-crop' ? mode : 'roi-crop';

    const result = await executeGisImport({
      userId: req.user!.id,
      item,
      mode: resolvedMode,
      cropBbox: isValidBbox4(cropBbox) ? cropBbox : undefined,
      signal: abortCtrl.signal,
      onProgress: (p) => writeLine({ type: 'progress', ...p }),
    });
    writeLine({ type: 'done', ...result });
    res.end();
  } catch (err) {
    writeLine({
      type: 'error',
      error: err instanceof Error ? err.message : 'Failed to import GIS dataset.',
    });
    if (!res.writableEnded) res.end();
  }
});

// Standard JSON GIS Import endpoint (ROI crop, COG Range Stream, or Full Stream)
gisRouter.post('/import', async (req: AuthenticatedRequest, res) => {
  try {
    const { item, mode = 'cog-overview', cropBbox } = req.body ?? {};
    if (!item || typeof item.downloadUrl !== 'string' || !Array.isArray(item.bounds)) {
      res.status(400).json({ error: 'Valid GIS catalog item is required.' });
      return;
    }
    const resolvedMode: 'roi-crop' | 'cog-overview' | 'full-stream' =
      mode === 'full-stream' || mode === 'cog-overview' || mode === 'roi-crop' ? mode : 'cog-overview';

    const result = await executeGisImport({
      userId: req.user!.id,
      item,
      mode: resolvedMode,
      cropBbox: isValidBbox4(cropBbox) ? cropBbox : undefined,
    });
    res.status(201).json(result);
  } catch (err) {
    const status = (err as { statusCode?: number })?.statusCode || 500;
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Failed to import GIS dataset.',
    });
  }
});

// Proxy external COG range requests safely for in-browser geotiff.js decoding (avoids browser CORS issues)
gisRouter.get('/cog-proxy', async (req, res) => {
  try {
    const raw = String(req.query.url || '');
    const safeUrl = await validateSafeGisUrl(raw);
    const headers: Record<string, string> = {};
    if (typeof req.headers.range === 'string') {
      headers.Range = req.headers.range;
    }
    const upstream = await fetch(safeUrl.toString(), {
      headers,
      signal: AbortSignal.timeout(20000),
    });
    res.status(upstream.status);
    ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag'].forEach((h) => {
      const val = upstream.headers.get(h);
      if (val) res.setHeader(h, val);
    });
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.send(buf);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'COG proxy error' });
  }
});

// Fetch REAL building / road / harbor / landuse polygons from OpenStreetMap Overpass API for a scene's ROI/bbox
gisRouter.post('/osm-features', async (req: AuthenticatedRequest, res) => {
  try {
    const { sceneId, bbox } = req.body ?? {};
    if (typeof sceneId !== 'string') {
      res.status(400).json({ error: 'sceneId is required.' });
      return;
    }
    const scene = await getSceneById(sceneId, req.user!.id);
    if (!scene) {
      res.status(404).json({ error: 'Scene not found.' });
      return;
    }

    const parsedBbox: [number, number, number, number] =
      Array.isArray(bbox) &&
      bbox.length === 4 &&
      bbox.every((n) => typeof n === 'number' && Number.isFinite(n))
        ? [Number(bbox[0]), Number(bbox[1]), Number(bbox[2]), Number(bbox[3])]
        : scene.bounds_json;
    let [minLng, minLat, maxLng, maxLat] = parsedBbox;

    // Clamp query window to <= 0.025 deg (~2.5 km) around center so Overpass responds rapidly & reliably
    const cLng = (minLng + maxLng) / 2;
    const cLat = (minLat + maxLat) / 2;
    if (maxLng - minLng > 0.025) {
      minLng = cLng - 0.012;
      maxLng = cLng + 0.012;
    }
    if (maxLat - minLat > 0.025) {
      minLat = cLat - 0.012;
      maxLat = cLat + 0.012;
    }

    const overpassQuery = `
[out:json][timeout:14];
(
  way["building"](${minLat},${minLng},${maxLat},${maxLng});
  way["harbour"](${minLat},${minLng},${maxLat},${maxLng});
  way["man_made"="pier"](${minLat},${minLng},${maxLat},${maxLng});
  way["amenity"="parking"](${minLat},${minLng},${maxLat},${maxLng});
  way["industrial"](${minLat},${minLng},${maxLat},${maxLng});
);
out body geom 160;
`;

    const resp = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `data=${encodeURIComponent(overpassQuery)}`,
      signal: AbortSignal.timeout(15000),
    });

    if (!resp.ok) {
      res.status(502).json({ error: `Overpass API returned HTTP ${resp.status}` });
      return;
    }

    const osm = (await resp.json()) as {
      elements?: Array<{
        id: number;
        type: string;
        tags?: Record<string, string>;
        geometry?: Array<{ lat: number; lon: number }>;
      }>;
    };

    const now = new Date().toISOString();
    const rows: StoredDetectionRow[] = [];

    for (const el of osm.elements ?? []) {
      if (!el.geometry || el.geometry.length < 3) continue;
      const ring = el.geometry.map((pt) => [pt.lon, pt.lat]);
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) ring.push([...first]);

      const lngs = ring.map((c) => c[0]);
      const lats = ring.map((c) => c[1]);
      const cX = (Math.min(...lngs) + Math.max(...lngs)) / 2;
      const cY = (Math.min(...lats) + Math.max(...lats)) / 2;
      const widthM = (Math.max(...lngs) - Math.min(...lngs)) * 111320 * Math.cos(cY * (Math.PI / 180));
      const heightM = (Math.max(...lats) - Math.min(...lats)) * 111320;
      const areaSqm = Math.max(4, Math.round(widthM * heightM * 0.78));

      const tags = el.tags ?? {};
      let classLabel: 'Building' | 'Vehicle' | 'Anomaly' | 'Vessel' = 'Building';
      if (tags.man_made === 'pier' || tags.harbour) classLabel = 'Vessel';
      else if (tags.amenity === 'parking') classLabel = 'Vehicle';
      else if (tags.industrial || tags.building === 'industrial') classLabel = 'Anomaly';

      rows.push({
        id: `osm_${el.id}`,
        owner_id: req.user!.id,
        scene_id: scene.id,
        display_code: tags.name ? `${tags.name} (#${el.id % 1000})` : `${classLabel} #${el.id % 10000}`,
        class_label: classLabel,
        confidence: 1.0, // Real verified OpenStreetMap geometry
        area_sqm: areaSqm,
        verified_status: 'unverified',
        orientation_deg: 0,
        centroid_json: [+cX.toFixed(6), +cY.toFixed(6)],
        geometry_json: { type: 'Polygon', coordinates: [ring] },
        source: 'osm',
        created_at: now,
      });
    }

    await replaceSceneDetections(req.user!.id, scene.id, 'osm', rows);
    await appendWorkerLog(
      req.user!.id,
      'OSM-Overpass',
      'success',
      `Fetched ${rows.length} real OpenStreetMap features for ${scene.name}.`
    );

    res.json({ features: rows });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to fetch OSM vector features.',
    });
  }
});
