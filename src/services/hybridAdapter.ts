import * as turf from '@turf/turf';
import { fromBlob } from 'geotiff';
import { apiFetch, apiJson, getAuthToken } from '../api/client';
import {
  clearSceneRasterCache,
  detectSpectralAnomaliesInRaster,
  loadSceneRaster,
  segmentSpectralRegionsInRaster,
  type LoadedSceneRaster,
} from '../engine/realRasterEngine';
import { parseFormulaToMode, renderSpectralCanvas, type SpectralMode } from '../engine/webglSpectral';
import { useConnectionStore } from '../stores/useConnectionStore';
import { useMapStore } from '../stores/useMapStore';
import { useResourceStore } from '../stores/useResourceStore';
import { useWorkflowStore, type GisFlowEdge, type GisFlowNode } from '../stores/useWorkflowStore';
import type {
  ChunkUploadSession,
  DetectionFeature,
  GisSearchResult,
  ModelAsset,
  RoiPolygon,
  SavedPipeline,
  SceneAsset,
  WorkspaceProject,
} from '../types/geospatial';

// Control flags for live pause/abort of active chunk upload
let transferPaused = false;
let transferAborted = false;
let currentUploadFile: File | null = null;
let currentUploadMeta: Record<string, unknown> = {};

function asArray<T = unknown>(val: unknown): T[] {
  if (Array.isArray(val)) return val as T[];
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function mapServerScene(raw: Record<string, unknown>): SceneAsset {
  const rawBounds = asArray<number>(raw.bounds_json);
  const bounds: [number, number, number, number] =
    rawBounds.length === 4 && rawBounds.every((n) => Number.isFinite(Number(n)))
      ? [Number(rawBounds[0]), Number(rawBounds[1]), Number(rawBounds[2]), Number(rawBounds[3])]
      : [-122.45, 37.75, -122.4, 37.79];
  const gsdCm = Number(raw.gsd_cm || 100);
  const rawBands = asArray<string>(raw.bands_json);
  return {
    id: String(raw.id),
    name: String(raw.name),
    title: String(raw.title || raw.name),
    locationLabel: String(raw.location_label || ''),
    sensorType: String(raw.sensor_type || 'GeoTIFF Raster'),
    epsgCode: String(raw.epsg_code || 'EPSG:4326'),
    gsdCm,
    sizeBytes: Number(raw.size_bytes || 0),
    acquisitionDate: String(raw.acquisition_date || ''),
    status: (raw.status as SceneAsset['status']) || 'ready',
    progress: Number(raw.progress ?? 100),
    storageKey: String(raw.storage_key || ''),
    cogUrl: String(raw.cog_url || ''),
    sourceProvider: String(raw.source_provider || 'upload'),
    sourceItemId: raw.source_item_id ? String(raw.source_item_id) : null,
    bounds,
    center: [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2],
    defaultZoom: gsdCm >= 500 ? 12.2 : 15.2,
    bands: rawBands.length > 0 ? rawBands : ['B1', 'B2', 'B3'],
    bandUrls: (raw.band_urls_json && typeof raw.band_urls_json === 'object' ? (raw.band_urls_json as Record<string, string>) : {}),
    sha256: raw.sha256 ? String(raw.sha256) : null,
  };
}

export async function loadWorkspaceFromServer(): Promise<void> {
  const data = await apiJson<{
    projects?: Array<Record<string, unknown>>;
    scenes?: Array<Record<string, unknown>>;
    rois?: Array<Record<string, unknown>>;
    detections?: Array<Record<string, unknown>>;
    pipelines?: Array<Record<string, unknown>>;
    models?: Array<Record<string, unknown>>;
    uploads?: Array<Record<string, unknown>>;
    jobs?: Array<Record<string, unknown>>;
    logs?: Array<Record<string, unknown>>;
  }>('/api/workspace/state');

  const projects: WorkspaceProject[] = asArray<Record<string, unknown>>(data?.projects).map((p) => ({
    id: String(p.id),
    name: String(p.name),
    region: String(p.region || ''),
    crs: String(p.crs || 'EPSG:4326'),
    defaultSceneId: p.default_scene_id ? String(p.default_scene_id) : null,
  }));

  const scenes: SceneAsset[] = asArray<Record<string, unknown>>(data?.scenes).map(mapServerScene);

  const rois: RoiPolygon[] = asArray<Record<string, unknown>>(data?.rois).map((r) => ({
    id: String(r.id),
    sceneId: String(r.scene_id),
    name: String(r.name),
    visible: Boolean(r.visible),
    geometry: (r.geometry_json as GeoJSON.Polygon) || { type: 'Polygon', coordinates: [[]] },
    areaSqm: Number(r.area_sqm || 0),
  }));

  const detections: DetectionFeature[] = asArray<Record<string, unknown>>(data?.detections).map((d) => ({
    id: String(d.id),
    sceneId: String(d.scene_id),
    displayCode: String(d.display_code),
    classLabel: (d.class_label as DetectionFeature['classLabel']) || 'Building',
    confidence: Number(d.confidence ?? 1),
    areaSqm: Number(d.area_sqm ?? 0),
    verifiedStatus: (d.verified_status as DetectionFeature['verifiedStatus']) || 'unverified',
    orientationDeg: Number(d.orientation_deg ?? 0),
    centroid: Array.isArray(d.centroid_json) ? (d.centroid_json as [number, number]) : [0, 0],
    geometry: (d.geometry_json as GeoJSON.Polygon) || { type: 'Polygon', coordinates: [[]] },
    source: String(d.source || 'osm'),
  }));

  const pipelines: SavedPipeline[] = asArray<Record<string, unknown>>(data?.pipelines).map((p) => ({
    id: String(p.id),
    name: String(p.name),
    description: String(p.description || ''),
    updatedAt: String(p.updated_at || '').slice(0, 16).replace('T', ' '),
    nodes: asArray<SavedPipeline['nodes'][number]>(p.nodes_json),
    edges: asArray<SavedPipeline['edges'][number]>(p.edges_json),
  }));

  const models: ModelAsset[] = asArray<Record<string, unknown>>(data?.models).map((m) => ({
    id: String(m.id),
    name: String(m.name),
    filename: String(m.filename),
    runtime: (m.runtime as ModelAsset['runtime']) || 'ONNX Runtime',
    task: String(m.task || ''),
    targetClasses: asArray<string>(m.target_classes_json),
    speedMsPerTile: m.speed_ms_per_tile !== null && m.speed_ms_per_tile !== undefined ? Number(m.speed_ms_per_tile) : null,
    mAP50: m.m_ap50 !== null && m.m_ap50 !== undefined ? Number(m.m_ap50) : null,
    sizeMb: Number(m.size_mb || 0),
    storageKey: String(m.storage_key || ''),
    sha256: m.sha256 ? String(m.sha256) : null,
    active: Boolean(m.active),
    sahiTileSize: Number(m.sahi_tile_size || 640),
    sahiOverlap: Number(m.sahi_overlap || 20),
  }));

  const uploads: ChunkUploadSession[] = asArray<Record<string, unknown>>(data?.uploads).map((u) => ({
    id: String(u.id),
    filename: String(u.filename),
    contentType: String(u.content_type || 'image/tiff'),
    totalBytes: Number(u.total_bytes || 0),
    chunkSize: Number(u.chunk_size || 1048576),
    totalChunks: Number(u.total_chunks || 1),
    uploadedBytes: Number(u.uploaded_bytes || 0),
    storageKey: String(u.storage_key || ''),
    targetType: (u.target_type as ChunkUploadSession['targetType']) || 'scene',
    status: (u.status as ChunkUploadSession['status']) || 'completed',
    chunks: (u.chunks_json && typeof u.chunks_json === 'object' ? (u.chunks_json as ChunkUploadSession['chunks']) : {}),
    createdAt: String(u.created_at || ''),
    updatedAt: String(u.updated_at || ''),
  }));

  const jobs = asArray<Record<string, unknown>>(data?.jobs).map((j) => ({
    id: String(j.id),
    code: String(j.code),
    name: String(j.name),
    worker: String(j.worker),
    modelOrTool: String(j.model_or_tool),
    status: (j.status as 'queued' | 'running' | 'completed' | 'failed') || 'completed',
    progress: Number(j.progress ?? 0),
    detail: String(j.detail || ''),
    startedAt: String(j.started_at || '').slice(11, 19),
  }));

  const logs = asArray<Record<string, unknown>>(data?.logs).map((l) => ({
    id: String(l.id),
    timestamp: String(l.created_at || '').slice(11, 19),
    source: String(l.source),
    level: (l.level as 'info' | 'success' | 'warn' | 'error') || 'info',
    message: String(l.message),
  }));

  useResourceStore.getState().hydrateResources({ scenes, models, uploads, jobs, logs });
  useMapStore.getState().hydrateFromServer({
    projects,
    rois,
    detections,
    firstSceneId: scenes[0]?.id ?? null,
  });
  useWorkflowStore.getState().hydratePipelines(pipelines);
  if (scenes[0]) {
    useWorkflowStore.getState().setIngestSceneId(scenes[0].id);
  }
}

async function computeSha256Hex(buf: ArrayBuffer): Promise<string> {
  if (crypto?.subtle) {
    const hash = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(hash))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return '';
}

async function inspectLocalGeoTIFFMeta(file: File): Promise<Record<string, unknown>> {
  const lower = file.name.toLowerCase();
  if ((lower.endsWith('.tif') || lower.endsWith('.tiff')) && file.size > 128 && file.size <= 120 * 1024 * 1024) {
    try {
      const tiff = await fromBlob(file);
      const img = await tiff.getImage();
      const geoKeys = img.getGeoKeys?.() ?? {};
      const code = geoKeys.ProjectedCSTypeGeoKey || geoKeys.GeographicTypeGeoKey;
      const bbox = img.getBoundingBox?.();
      const res = img.getResolution?.();
      let gsdCm = 10;
      if (res && Number.isFinite(res[0])) {
        gsdCm = code === 4326 ? +(Math.abs(res[0]) * 111320 * 100).toFixed(1) : +(Math.abs(res[0]) * 100).toFixed(1);
      }
      const out: Record<string, unknown> = {
        epsgCode: code ? `EPSG:${code}` : 'EPSG:4326',
        gsdCm: gsdCm > 0 && gsdCm < 100000 ? gsdCm : 10,
      };
      if (bbox && bbox.length === 4 && bbox.every(Number.isFinite)) {
        if (Math.abs(bbox[0]) <= 180 && Math.abs(bbox[1]) <= 90) {
          out.bounds = bbox;
        }
      }
      return out;
    } catch {
      // Fallback
    }
  }
  return { epsgCode: 'EPSG:4326', gsdCm: 10 };
}

/**
 * Real Chunked Multipart Uploader into RustFS with live per-chunk SHA-256 verification, Pause/Resume/Abort.
 */
export async function startChunkedUpload(
  file: File,
  targetType: 'scene' | 'model' | 'vector' = 'scene',
  extraMeta: Record<string, unknown> = {},
  chunkSizeBytes = 1024 * 1024
): Promise<void> {
  transferPaused = false;
  transferAborted = false;
  currentUploadFile = file;

  const meta =
    targetType === 'scene'
      ? { ...(await inspectLocalGeoTIFFMeta(file)), ...extraMeta }
      : extraMeta;
  currentUploadMeta = meta;

  const initRes = await apiJson<{
    upload: {
      id: string;
      filename: string;
      total_bytes: number;
      chunk_size: number;
      total_chunks: number;
    };
  }>('/api/uploads/init', {
    method: 'POST',
    body: JSON.stringify({
      filename: file.name,
      totalBytes: file.size,
      chunkSize: chunkSizeBytes,
      contentType: file.type || 'application/octet-stream',
      targetType,
      metadata: meta,
    }),
  });

  const u = initRes.upload;
  const chunkMap: Record<number, { status: 'pending' | 'uploading' | 'uploaded' | 'error' }> = {};
  for (let i = 1; i <= u.total_chunks; i++) chunkMap[i] = { status: 'pending' };

  useResourceStore.getState().setActiveTransfer({
    uploadId: u.id,
    filename: u.filename,
    totalBytes: u.total_bytes,
    chunkSize: u.chunk_size,
    totalChunks: u.total_chunks,
    uploadedBytes: 0,
    status: 'uploading',
    speedMbps: 0,
    etaSeconds: 0,
    chunks: chunkMap,
  });

  await runChunkTransferLoop(u.id, file, u.chunk_size, u.total_chunks);
}

async function runChunkTransferLoop(
  uploadId: string,
  file: File,
  chunkSize: number,
  totalChunks: number
): Promise<void> {
  const resStore = useResourceStore.getState();
  const connStore = useConnectionStore.getState();
  const startedAt = performance.now();

  for (let partNumber = 1; partNumber <= totalChunks; partNumber++) {
    if (transferAborted) return;
    if (transferPaused) {
      resStore.updateActiveTransfer({ status: 'paused' });
      await apiJson(`/api/uploads/${uploadId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'paused' }),
      }).catch(() => undefined);
      return;
    }

    const existing = useResourceStore.getState().activeTransfer?.chunks[partNumber];
    if (existing?.status === 'uploaded') continue;

    useResourceStore.getState().updateTransferChunk(partNumber, { status: 'uploading' });

    const start = (partNumber - 1) * chunkSize;
    const end = Math.min(file.size, start + chunkSize);
    const slice = file.slice(start, end);
    const ab = await slice.arrayBuffer();
    const shaHex = await computeSha256Hex(ab);

    const headers: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
    };
    if (shaHex) headers['x-chunk-sha256'] = shaHex;

    const resp = await apiFetch(`/api/uploads/${uploadId}/chunk/${partNumber}`, {
      method: 'PUT',
      headers,
      body: ab,
    });

    if (!resp.ok) {
      const errData = (await resp.json().catch(() => ({}))) as { error?: string };
      useResourceStore.getState().updateTransferChunk(partNumber, { status: 'error' });
      useResourceStore.getState().updateActiveTransfer({
        status: 'error',
        errorMessage: errData.error || `Chunk ${partNumber} failed`,
      });
      connStore.showToast(`Chunk ${partNumber} failed: ${errData.error || resp.status}`, 'error');
      return;
    }

    const ack = (await resp.json()) as {
      sha256: string;
      durationMs: number;
      throughputMbps: number;
      uploadedBytes: number;
    };

    const elapsedSec = Math.max(0.05, (performance.now() - startedAt) / 1000);
    const avgMbps = +((ack.uploadedBytes / (1024 * 1024)) / elapsedSec).toFixed(2);
    const remainingBytes = Math.max(0, file.size - ack.uploadedBytes);
    const etaSec = avgMbps > 0 ? Math.ceil(remainingBytes / (avgMbps * 1024 * 1024)) : 0;

    useResourceStore.getState().updateTransferChunk(partNumber, {
      status: 'uploaded',
      sha256: ack.sha256,
      durationMs: ack.durationMs,
      throughputMbps: ack.throughputMbps,
    });
    useResourceStore.getState().updateActiveTransfer({
      uploadedBytes: ack.uploadedBytes,
      speedMbps: ack.throughputMbps || avgMbps,
      etaSeconds: etaSec,
    });
  }

  if (transferPaused || transferAborted) return;

  useResourceStore.getState().updateActiveTransfer({ status: 'completing', etaSeconds: 0 });
  const completed = await apiJson<{ scene: Record<string, unknown> | null }>(`/api/uploads/${uploadId}/complete`, {
    method: 'POST',
  });

  useResourceStore.getState().updateActiveTransfer({ status: 'completed', etaSeconds: 0 });
  await loadWorkspaceFromServer();

  if (completed.scene) {
    const mapped = mapServerScene(completed.scene);
    useMapStore.getState().setActiveSceneId(mapped.id);
    useConnectionStore.getState().showToast(`Uploaded ${mapped.name} to RustFS.`, 'success');
  } else {
    useConnectionStore.getState().showToast(`Upload ${file.name} completed.`, 'success');
  }
}

export function pauseChunkedUpload(): void {
  transferPaused = true;
}

export async function resumeChunkedUpload(): Promise<void> {
  const transfer = useResourceStore.getState().activeTransfer;
  if (!transfer || !currentUploadFile) return;
  transferPaused = false;
  transferAborted = false;
  useResourceStore.getState().updateActiveTransfer({ status: 'uploading', errorMessage: undefined });
  await apiJson(`/api/uploads/${transfer.uploadId}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status: 'uploading' }),
  }).catch(() => undefined);
  await runChunkTransferLoop(
    transfer.uploadId,
    currentUploadFile,
    transfer.chunkSize,
    transfer.totalChunks
  );
  void currentUploadMeta;
}

export async function abortChunkedUpload(): Promise<void> {
  const transfer = useResourceStore.getState().activeTransfer;
  if (!transfer) return;
  transferAborted = true;
  transferPaused = false;
  await apiJson(`/api/uploads/${transfer.uploadId}`, { method: 'DELETE' }).catch(() => undefined);
  useResourceStore.getState().updateActiveTransfer({ status: 'aborted' });
  await loadWorkspaceFromServer();
  useConnectionStore.getState().showToast('Multipart upload aborted & parts cleaned up.', 'info');
}

/**
 * Search real GIS catalogs (Sentinel-2 L2A STAC / OpenAerialMap)
 */
export async function searchRealGisCatalog(params: {
  source: 'sentinel-2-l2a' | 'openaerialmap';
  bbox: [number, number, number, number];
  maxCloud?: number;
}): Promise<GisSearchResult[]> {
  const res = await apiJson<{ results: GisSearchResult[] }>('/api/gis/search', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  return res.results;
}

export interface GisImportProgress {
  stage: string;
  pct: number;
  loadedBytes?: number;
  totalBytes?: number;
  speedMbps?: number;
  message: string;
}

/**
 * Import real GIS catalog scene into RustFS + PostgreSQL with live NDJSON progress events
 */
export async function importGisCatalogItem(
  item: GisSearchResult,
  mode: 'roi-crop' | 'cog-overview' | 'full-stream' = 'roi-crop',
  options?: {
    cropBbox?: [number, number, number, number];
    signal?: AbortSignal;
    onProgress?: (p: GisImportProgress) => void;
  }
): Promise<SceneAsset> {
  const resp = await apiFetch('/api/gis/import-stream', {
    method: 'POST',
    signal: options?.signal,
    body: JSON.stringify({
      item,
      mode,
      cropBbox: options?.cropBbox,
    }),
  });

  if (!resp.ok) {
    const errObj = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(errObj.error || `Import failed (${resp.status})`);
  }

  let sceneRow: Record<string, unknown> | null = null;
  if (resp.body) {
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        const msg = JSON.parse(line) as {
          type: 'progress' | 'done' | 'error';
          stage?: string;
          pct?: number;
          loadedBytes?: number;
          totalBytes?: number;
          speedMbps?: number;
          message?: string;
          scene?: Record<string, unknown>;
          error?: string;
        };
        if (msg.type === 'progress') {
          options?.onProgress?.({
            stage: msg.stage || 'importing',
            pct: msg.pct ?? 0,
            loadedBytes: msg.loadedBytes,
            totalBytes: msg.totalBytes,
            speedMbps: msg.speedMbps,
            message: msg.message || 'Importing...',
          });
        } else if (msg.type === 'error') {
          throw new Error(msg.error || 'Import failed.');
        } else if (msg.type === 'done' && msg.scene) {
          sceneRow = msg.scene;
        }
      }
    }
    if (buffer.trim()) {
      const msg = JSON.parse(buffer.trim()) as {
        type: 'done' | 'error';
        scene?: Record<string, unknown>;
        error?: string;
      };
      if (msg.type === 'error') throw new Error(msg.error || 'Import failed.');
      if (msg.type === 'done' && msg.scene) sceneRow = msg.scene;
    }
  }

  if (!sceneRow) {
    throw new Error('Import stream ended unexpectedly without creating a scene.');
  }

  await loadWorkspaceFromServer();
  const mapped = mapServerScene(sceneRow);
  useMapStore.getState().setActiveSceneId(mapped.id);
  useWorkflowStore.getState().setIngestSceneId(mapped.id);
  return mapped;
}

function triggerNativeStreamDownload(downloadUrl: string, filename: string): void {
  const a = document.createElement('a');
  a.href = downloadUrl;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/**
 * One-click native streaming download of real GIS dataset (no Blob RAM buffering for 300MB+ GeoTIFFs)
 */
export async function downloadGisItemFile(url: string, filename: string): Promise<void> {
  const res = await apiJson<{ downloadPath: string }>('/api/gis/download-ticket', {
    method: 'POST',
    body: JSON.stringify({ url, filename }),
  });
  triggerNativeStreamDownload(res.downloadPath, filename);
}

/**
 * Download ONLY the cropped ROI/BBox slice of a remote Cloud-Optimized GeoTIFF as a georeferenced .tif
 */
export async function downloadGisCroppedGeoTiff(
  item: GisSearchResult,
  cropBbox: [number, number, number, number],
  filename: string
): Promise<{ sizeBytes: number; dimensions: string; epsg: string }> {
  const resp = await apiFetch('/api/gis/download-crop', {
    method: 'POST',
    body: JSON.stringify({
      url: item.downloadUrl,
      filename,
      cropBbox,
      itemBounds: item.bounds,
      epsgCode: item.epsgCode,
    }),
  });
  if (!resp.ok) {
    const errObj = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(errObj.error || `ROI crop download failed (${resp.status})`);
  }
  const dimensions = resp.headers.get('X-Crop-Dimensions') || '';
  const epsg = resp.headers.get('X-Crop-Epsg') || item.epsgCode;
  const blob = await resp.blob();
  triggerBrowserDownload(blob, filename);
  return { sizeBytes: blob.size, dimensions, epsg };
}

/**
 * Native streaming download for stored RustFS scenes
 */
export async function downloadStoredSceneFile(sceneId: string, filename: string): Promise<void> {
  const res = await apiJson<{ downloadPath: string }>(`/api/scenes/${sceneId}/download-ticket`, {
    method: 'POST',
  });
  triggerNativeStreamDownload(res.downloadPath, filename);
}

/**
 * Fetch real building / pier / harbor / parking geometries from OpenStreetMap Overpass for active scene
 */
export async function fetchRealOsmVectorsForScene(scene: SceneAsset): Promise<DetectionFeature[]> {
  const res = await apiJson<{ features: Array<Record<string, unknown>> }>('/api/gis/osm-features', {
    method: 'POST',
    body: JSON.stringify({ sceneId: scene.id, bbox: scene.bounds }),
  });

  const mapped: DetectionFeature[] = res.features.map((d) => ({
    id: String(d.id),
    sceneId: String(d.scene_id),
    displayCode: String(d.display_code),
    classLabel: (d.class_label as DetectionFeature['classLabel']) || 'Building',
    confidence: Number(d.confidence ?? 1),
    areaSqm: Number(d.area_sqm ?? 10),
    verifiedStatus: (d.verified_status as DetectionFeature['verifiedStatus']) || 'unverified',
    orientationDeg: Number(d.orientation_deg ?? 0),
    centroid: d.centroid_json as [number, number],
    geometry: d.geometry_json as GeoJSON.Polygon,
    source: 'osm',
  }));

  useMapStore.getState().mergeDetectionsForScene(scene.id, 'osm', mapped);
  await loadWorkspaceFromServer();
  return mapped;
}

interface DagNodeArtifact {
  scene: SceneAsset;
  raster: LoadedSceneRaster;
  rgbCanvas: HTMLCanvasElement;
  nirCanvas: HTMLCanvasElement;
  rois: RoiPolygon[];
  epsg: string;
  features: DetectionFeature[];
}

function computePolygonIoU(polyA: GeoJSON.Polygon, polyB: GeoJSON.Polygon): number {
  try {
    const a = turf.polygon(polyA.coordinates);
    const b = turf.polygon(polyB.coordinates);
    const inter = turf.intersect(turf.featureCollection([a, b]));
    if (!inter) return 0;
    const interArea = turf.area(inter);
    if (interArea <= 0) return 0;
    const unionArea = turf.area(a) + turf.area(b) - interArea;
    return unionArea > 0 ? interArea / unionArea : 0;
  } catch {
    return 0;
  }
}

function projectCoordWgs84AndBack(lng: number, lat: number, epsg: string): [number, number] {
  if (epsg === 'EPSG:3857') {
    const R = 6378137.0;
    const clampedLat = Math.max(-85.051129, Math.min(85.051129, lat));
    const mx = ((lng * Math.PI) / 180) * R;
    const my = Math.log(Math.tan(Math.PI / 4 + ((clampedLat * Math.PI) / 180) / 2)) * R;
    // Snap through meter-precision Web Mercator grid & invert back to WGS84 for RFC 7946 GeoJSON
    const snappedX = Math.round(mx * 100) / 100;
    const snappedY = Math.round(my * 100) / 100;
    const outLng = ((snappedX / R) * 180) / Math.PI;
    const outLat = ((2 * Math.atan(Math.exp(snappedY / R)) - Math.PI / 2) * 180) / Math.PI;
    return [+outLng.toFixed(6), +outLat.toFixed(6)];
  }
  return [+lng.toFixed(6), +lat.toFixed(6)];
}

function topologicalSortDag(nodes: GisFlowNode[], edges: GisFlowEdge[]): GisFlowNode[] {
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  nodes.forEach((n) => {
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
  });
  edges.forEach((e) => {
    if (!inDegree.has(e.source) || !inDegree.has(e.target)) return;
    adj.get(e.source)?.push(e.target);
    inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
  });

  const queue: string[] = [];
  inDegree.forEach((deg, id) => {
    if (deg === 0) queue.push(id);
  });
  const ordered: GisFlowNode[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    const node = nodes.find((n) => n.id === id);
    if (node) ordered.push(node);
    for (const nxt of adj.get(id) ?? []) {
      const nextDeg = (inDegree.get(nxt) ?? 1) - 1;
      inDegree.set(nxt, nextDeg);
      if (nextDeg === 0) queue.push(nxt);
    }
  }
  return ordered;
}

async function runDagGraph(params: {
  pipelineId: string;
  pipelineName: string;
  nodes: GisFlowNode[];
  edges: GisFlowEdge[];
  scene: SceneAsset;
  activeRois: RoiPolygon[];
  updateStudioUi: boolean;
  onStepProgress?: (pct: number, text: string) => void;
}): Promise<{ features: DetectionFeature[]; totalMs: number; pushedToMap: boolean; persistedToDb: boolean }> {
  const { pipelineName, nodes, edges, scene, activeRois, updateStudioUi, onStepProgress } = params;
  const map = useMapStore.getState();

  const ordered = topologicalSortDag(nodes, edges);
  if (ordered.length !== nodes.length) {
    throw new Error('Workflow DAG contains a cycle or invalid connection.');
  }

  const tStart = performance.now();
  const baseRaster = await loadSceneRaster(scene);
  const nodeOutputs = new Map<string, DagNodeArtifact>();

  let finalFeatures: DetectionFeature[] = [];
  let pushedToMap = false;
  let persistedToDb = false;

  for (let i = 0; i < ordered.length; i++) {
    const node = ordered[i];
    const stepT0 = performance.now();
    const pct = Math.min(94, Math.max(12, Math.round(((i + 1) / Math.max(1, ordered.length)) * 88)));
    onStepProgress?.(pct, `Step ${i + 1}/${ordered.length} · ${node.data.label}`);

    if (updateStudioUi) {
      useWorkflowStore.getState().setNodeStatus(node.id, 'running');
      useWorkflowStore.getState().setEdgesAnimated(true, node.id);
      useWorkflowStore.getState().setExecutionState(true, `Step ${i + 1}/${ordered.length} · ${node.data.label}`);
    }

    // Gather incoming edge artifacts from upstream DAG parents
    const incomingEdges = edges.filter((e) => e.target === node.id);
    const parentArtifacts = incomingEdges
      .map((e) => nodeOutputs.get(e.source))
      .filter((a): a is DagNodeArtifact => Boolean(a));

    const primaryParent = parentArtifacts[0];
    const upstreamRaster = primaryParent?.raster ?? baseRaster;
    const upstreamRgb = primaryParent?.rgbCanvas ?? upstreamRaster.rgbCanvas;
    const upstreamNir = primaryParent?.nirCanvas ?? upstreamRaster.nirCanvas;
    const upstreamRois = primaryParent?.rois ?? activeRois;
    const upstreamEpsg = primaryParent?.epsg ?? 'EPSG:4326';
    const upstreamFeatures = parentArtifacts.flatMap((a) => a.features);

    let outArtifact: DagNodeArtifact = {
      scene,
      raster: upstreamRaster,
      rgbCanvas: upstreamRgb,
      nirCanvas: upstreamNir,
      rois: upstreamRois,
      epsg: upstreamEpsg,
      features: upstreamFeatures,
    };

    if (node.data.kind === 'scene_ingest') {
      const loaded = await loadSceneRaster(scene);
      map.setActiveSceneId(scene.id);
      outArtifact = {
        ...outArtifact,
        raster: loaded,
        rgbCanvas: loaded.rgbCanvas,
        nirCanvas: loaded.nirCanvas,
      };
    } else if (node.data.kind === 'aoi_clip') {
      const paramRoiId = String(node.data.params.roiId || '');
      const matched = paramRoiId ? activeRois.filter((r) => r.id === paramRoiId) : activeRois;
      const targetRois = matched.length > 0 ? matched : activeRois;
      const epsg = String(node.data.params.epsg || 'EPSG:4326');
      outArtifact = { ...outArtifact, rois: targetRois, epsg };
    } else if (node.data.kind === 'clahe_enhance') {
      const clip = Number(node.data.params.clipLimit ?? 2.0);
      const enhanced = renderSpectralCanvas(upstreamRgb, upstreamNir, 'clahe', clip);
      upstreamRaster.spectralCache.set(`clahe:${clip.toFixed(1)}`, enhanced.dataUrl);
      map.setClaheClipLimit(clip);
      outArtifact = { ...outArtifact, rgbCanvas: enhanced.canvas };
    } else if (node.data.kind === 'band_split') {
      const band = String(node.data.params.band ?? 'B8 (NIR)');
      const mode: SpectralMode = band.includes('B4')
        ? 'band_r'
        : band.includes('B3')
          ? 'band_g'
          : band.includes('B2')
            ? 'band_b'
            : 'band_nir';
      const split = renderSpectralCanvas(upstreamRgb, upstreamNir, mode, 2.0);
      upstreamRaster.spectralCache.set(`${mode}:2.0`, split.dataUrl);
      outArtifact = { ...outArtifact, rgbCanvas: split.canvas };
    } else if (node.data.kind === 'ndvi_calc') {
      const formula = String(node.data.params.formula ?? '(B8-B4)/(B8+B4)');
      const mode = parseFormulaToMode(formula);
      const spectral = renderSpectralCanvas(upstreamRgb, upstreamNir, mode, 2.0);
      upstreamRaster.spectralCache.set(`${mode}:2.0`, spectral.dataUrl);
      map.setSpectralFormula(formula);
    } else if (node.data.kind === 'yolov11_obb') {
      const tileSize = Number(node.data.params.tileSize ?? 640);
      const overlapPct = Number(node.data.params.overlap ?? 20);
      const detected = detectSpectralAnomaliesInRaster(scene, upstreamRaster, upstreamRois, 0.52, {
        overrideRgbCanvas: upstreamRgb,
        overrideNirCanvas: upstreamNir,
        tileSize,
        overlapPct,
      });
      outArtifact = { ...outArtifact, features: detected };
      finalFeatures = detected;
    } else if (node.data.kind === 'sam2_seg') {
      const thresh = Number(node.data.params.maskThreshold ?? 0.24);
      const seg = segmentSpectralRegionsInRaster(scene, upstreamRaster, upstreamRois, thresh, upstreamRgb);
      upstreamRaster.samMaskUrl = seg.maskUrl;
      outArtifact = { ...outArtifact, features: seg.features };
      finalFeatures = seg.features;
    } else if (node.data.kind === 'nms_post') {
      const iouThreshold = Math.max(0.05, Math.min(0.95, Number(node.data.params.iou ?? 0.45)));
      const kept: DetectionFeature[] = [];
      for (const f of [...upstreamFeatures].sort((a, b) => b.confidence - a.confidence)) {
        const suppressed = kept.some((k) => computePolygonIoU(k.geometry, f.geometry) >= iouThreshold);
        if (!suppressed) kept.push(f);
      }
      outArtifact = { ...outArtifact, features: kept };
      finalFeatures = kept;
    } else if (node.data.kind === 'affine_proj') {
      const outputCrs = String(node.data.params.outputCrs || 'EPSG:4326');
      const reprojected = upstreamFeatures.map((f) => {
        const ring = f.geometry.coordinates[0].map(([lng, lat]) =>
          projectCoordWgs84AndBack(lng, lat, outputCrs)
        );
        const poly: GeoJSON.Polygon = { type: 'Polygon', coordinates: [ring] };
        const cent = turf.centroid(turf.polygon(poly.coordinates)).geometry.coordinates;
        return {
          ...f,
          geometry: poly,
          centroid: [+cent[0].toFixed(6), +cent[1].toFixed(6)] as [number, number],
          areaSqm: Math.max(4, Math.round(turf.area(turf.polygon(poly.coordinates)))),
        };
      });
      outArtifact = { ...outArtifact, epsg: outputCrs, features: reprojected };
      finalFeatures = reprojected;
    } else if (node.data.kind === 'conf_area_filter') {
      const minConf = Number(node.data.params.minConf ?? 0.65);
      const minArea = Number(node.data.params.minArea ?? 10);
      map.setConfidenceThreshold(minConf);
      map.setAreaRange(minArea, map.areaMaxSqm);
      const filtered = upstreamFeatures.filter((f) => f.confidence >= minConf && f.areaSqm >= minArea);
      outArtifact = { ...outArtifact, features: filtered };
      finalFeatures = filtered;
    } else if (node.data.kind === 'visual_render') {
      pushedToMap = true;
      finalFeatures = upstreamFeatures;
      map.mergeDetectionsForScene(scene.id, 'webgl-spectral', upstreamFeatures);
      map.upsertPipelineLayer({
        id: 'layer-ai-detections',
        name: String(node.data.params.layerName || 'Vector & Detection Overlay'),
        type: 'vector-detections',
        visible: true,
        opacity: 88,
        description: `Executed from "${pipelineName}"`,
        sourceNodeId: node.id,
      });
    } else if (node.data.kind === 'postgis_sink') {
      persistedToDb = true;
      finalFeatures = upstreamFeatures;
      await apiJson('/api/detections/batch', {
        method: 'POST',
        body: JSON.stringify({ sceneId: scene.id, source: 'webgl-spectral', features: upstreamFeatures }),
      });
    }

    nodeOutputs.set(node.id, outArtifact);
    const elapsed = Math.max(1, Math.round(performance.now() - stepT0));
    if (updateStudioUi) {
      useWorkflowStore.getState().setNodeStatus(node.id, 'completed', elapsed);
    }
  }

  return {
    features: finalFeatures,
    totalMs: Math.round(performance.now() - tStart),
    pushedToMap,
    persistedToDb,
  };
}

/**
 * Run the selected DAG pipeline on the active ROI in Interactive Map
 */
export async function runPipelineOnActiveRoi(pipelineId: string): Promise<void> {
  const mapStore = useMapStore.getState();
  const wfStore = useWorkflowStore.getState();
  const resStore = useResourceStore.getState();
  const connStore = useConnectionStore.getState();

  const scene = resStore.scenes.find((s) => s.id === mapStore.activeSceneId);
  if (!scene) {
    connStore.showToast('Import or upload a real GIS scene first.', 'warn');
    return;
  }
  const activeRois = mapStore.rois.filter((r) => r.sceneId === scene.id && r.visible);
  if (activeRois.length === 0) {
    connStore.showToast('Enable or draw an ROI polygon first.', 'warn');
    return;
  }

  const pipeline = wfStore.pipelines.find((p) => p.id === pipelineId) ?? wfStore.pipelines[0];
  connStore.setExecutorStatus('running');
  mapStore.setMapPipelineState(true, 10, `Executing "${pipeline?.name ?? 'Pipeline'}" on ROI...`);

  try {
    const result = await runDagGraph({
      pipelineId: pipeline?.id ?? 'tpl-spectral-osm-v1',
      pipelineName: pipeline?.name ?? 'Spectral & Vector Analysis',
      nodes: (pipeline?.nodes ?? wfStore.nodes) as GisFlowNode[],
      edges: (pipeline?.edges ?? wfStore.edges) as GisFlowEdge[],
      scene,
      activeRois,
      updateStudioUi: pipeline?.id === wfStore.activePipelineId,
      onStepProgress: (pct, text) => mapStore.setMapPipelineState(true, pct, text),
    });

    if (!result.persistedToDb) {
      await apiJson('/api/detections/batch', {
        method: 'POST',
        body: JSON.stringify({ sceneId: scene.id, source: 'webgl-spectral', features: result.features }),
      });
    }
    if (!result.pushedToMap) {
      mapStore.mergeDetectionsForScene(scene.id, 'webgl-spectral', result.features);
    }

    mapStore.setMapPipelineState(false, 100, '');
    connStore.setExecutorStatus('ready');
    await loadWorkspaceFromServer();
    connStore.showToast(
      `Detected ${result.features.length} features inside ${activeRois[0].name} (${result.totalMs} ms).`,
      'success'
    );
  } catch (err) {
    mapStore.setMapPipelineState(false, 0, '');
    connStore.setExecutorStatus('ready');
    connStore.showToast(err instanceof Error ? err.message : 'Pipeline execution failed.', 'error');
  }
}

/**
 * Execute the Workflow Studio DAG on real loaded raster + WebGL2 shaders + Turf.js + PostgreSQL persistence
 */
export async function executeWorkflowDag(): Promise<void> {
  const wf = useWorkflowStore.getState();
  const res = useResourceStore.getState();
  const conn = useConnectionStore.getState();
  const map = useMapStore.getState();
  if (wf.isExecuting) return;

  const { nodes, edges } = wf;
  if (nodes.length === 0) {
    conn.showToast('Add at least one node to the canvas before running.', 'warn');
    return;
  }

  const ingestNode = nodes.find((n) => n.data.kind === 'scene_ingest');
  const targetSceneId = String(ingestNode?.data.params.sceneId || map.activeSceneId || res.scenes[0]?.id || '');
  const scene = res.scenes.find((s) => s.id === targetSceneId);
  if (!scene) {
    conn.showToast('Select or import a real GeoTIFF scene in Scene Ingest first.', 'warn');
    return;
  }

  wf.resetAllNodeStatuses();
  wf.setExecutionState(true, `Executing ${nodes.length} nodes...`);
  conn.setExecutorStatus('running');

  try {
    const sceneRois = map.rois.filter((r) => r.sceneId === scene.id && r.visible);
    const result = await runDagGraph({
      pipelineId: wf.activePipelineId,
      pipelineName: wf.pipelineName,
      nodes,
      edges,
      scene,
      activeRois: sceneRois,
      updateStudioUi: true,
    });

    useWorkflowStore.getState().setEdgesAnimated(false);
    useWorkflowStore
      .getState()
      .setExecutionState(false, `Completed in ${(result.totalMs / 1000).toFixed(2)}s`, result.totalMs);
    await useWorkflowStore.getState().saveCurrentPipeline();

    await apiJson('/api/jobs', {
      method: 'POST',
      body: JSON.stringify({
        code: `DAG-${Date.now().toString().slice(-4)}`,
        name: `Workflow · ${wf.pipelineName}`,
        worker: 'WebGL2 + PostgreSQL',
        modelOrTool: `${nodes.length} nodes`,
        status: 'completed',
        progress: 100,
        detail: `${result.features.length} features (${result.totalMs} ms)`,
      }),
    }).catch(() => undefined);

    conn.setExecutorStatus('ready');
    await loadWorkspaceFromServer();
    conn.showToast(
      result.pushedToMap
        ? `Pipeline completed in ${result.totalMs} ms — ${result.features.length} features pushed to Map.`
        : `Pipeline completed in ${result.totalMs} ms (${result.features.length} features).`,
      'success'
    );
  } catch (err) {
    useWorkflowStore.getState().setEdgesAnimated(false);
    useWorkflowStore.getState().setExecutionState(false, 'Execution error');
    conn.setExecutorStatus('ready');
    conn.showToast(err instanceof Error ? err.message : 'DAG execution failed.', 'error');
  }
}

/**
 * Strict Turf.js ROI spatial clipping and filtering
 */
export function filterFeaturesInRois(
  features: DetectionFeature[],
  visibleRois: RoiPolygon[],
  confidenceThreshold: number,
  areaMinSqm: number,
  areaMaxSqm: number,
  hiddenClasses: string[]
): DetectionFeature[] {
  if (visibleRois.length === 0) return [];
  const roiTurfPolys = visibleRois.map((r) => turf.polygon(r.geometry.coordinates));

  const out: DetectionFeature[] = [];
  for (const f of features) {
    if (f.confidence < confidenceThreshold) continue;
    if (f.areaSqm < areaMinSqm) continue;
    if (areaMaxSqm < 1000 && f.areaSqm > areaMaxSqm) continue;
    if (hiddenClasses.includes(f.classLabel)) continue;

    const pt = turf.point(f.centroid);
    const matchedRoi = roiTurfPolys.find((rp) => turf.booleanPointInPolygon(pt, rp));
    if (!matchedRoi) continue;

    let clippedGeom: GeoJSON.Polygon = f.geometry;
    const ring = f.geometry.coordinates[0];
    const anyOutside = ring.some((c) => !turf.booleanPointInPolygon(turf.point(c), matchedRoi));
    if (anyOutside) {
      try {
        const inter = turf.intersect(turf.featureCollection([turf.polygon(f.geometry.coordinates), matchedRoi]));
        if (!inter) continue;
        if (inter.geometry.type === 'Polygon') {
          clippedGeom = inter.geometry;
        } else if (inter.geometry.type === 'MultiPolygon' && inter.geometry.coordinates.length > 0) {
          clippedGeom = { type: 'Polygon', coordinates: inter.geometry.coordinates[0] };
        }
      } catch {
        // Keep original
      }
    }

    out.push({ ...f, geometry: clippedGeom });
  }
  return out;
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function exportFeaturesAsGeoJSON(
  features: DetectionFeature[],
  sceneName: string,
  rois: RoiPolygon[]
): void {
  const turfFeatures = features.map((f) =>
    turf.polygon(f.geometry.coordinates, {
      id: f.id,
      code: f.displayCode,
      class_label: f.classLabel,
      confidence: +f.confidence.toFixed(4),
      area_sqm: f.areaSqm,
      orientation_deg: f.orientationDeg,
      verified_status: f.verifiedStatus,
      source: f.source,
      crs: 'EPSG:4326',
    })
  );

  const fc = turf.featureCollection(turfFeatures);
  const payload = {
    ...fc,
    metadata: {
      generator: 'Web GIS Hybrid Geospatial AI Workstation',
      scene: sceneName,
      crs: 'EPSG:4326',
      exported_at: new Date().toISOString(),
      active_rois: rois.map((r) => r.name),
      feature_count: features.length,
    },
  };

  const base = sceneName.replace(/\.[^.]+$/, '').toLowerCase();
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/geo+json' });
  triggerBrowserDownload(blob, `${base}_detections.geojson`);

  useConnectionStore.getState().showToast(`Exported ${features.length} features to .geojson`, 'success');
}

export function exportFeaturesAsWktCsv(features: DetectionFeature[], sceneName: string): void {
  const header = 'id,code,class_label,confidence,area_sqm,orientation_deg,verified_status,source,wkt_epsg4326';
  const rows = features.map((f) => {
    const coords = f.geometry.coordinates[0].map(([lng, lat]) => `${lng} ${lat}`).join(', ');
    return `${f.id},"${f.displayCode}",${f.classLabel},${f.confidence.toFixed(4)},${f.areaSqm},${f.orientationDeg},${f.verifiedStatus},${f.source},"POLYGON ((${coords}))"`;
  });
  const base = sceneName.replace(/\.[^.]+$/, '').toLowerCase();
  const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
  triggerBrowserDownload(blob, `${base}_detections_wkt.csv`);

  useConnectionStore.getState().showToast(`Exported ${features.length} features to WKT CSV.`, 'success');
}

export function clearCachedRasters(): void {
  clearSceneRasterCache();
}
export { getAuthToken };
