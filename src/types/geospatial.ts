import type { Feature, Polygon } from 'geojson';

export type PortDataType = 'raster_cog' | 'image_tensor' | 'vector_geojson';
export type ExecutorTarget = 'WebGL' | 'GPU Server' | 'CPU Worker';
export type DetectionClass = 'Building' | 'Vehicle' | 'Anomaly' | 'Vessel';
export type VerificationStatus = 'unverified' | 'approved' | 'rejected';
export type WorkspaceRoute = 'map' | 'studio' | 'resources';
export type MapToolMode = 'pan' | 'select' | 'measure-distance' | 'measure-area' | 'swipe';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: 'admin' | 'analyst';
  createdAt: string;
}

export interface SceneAsset {
  id: string;
  name: string;
  title: string;
  locationLabel: string;
  sensorType: string;
  epsgCode: string;
  gsdCm: number;
  sizeBytes: number;
  acquisitionDate: string;
  status: 'uploading' | 'validating' | 'converting_cog' | 'ready' | 'error';
  progress: number;
  storageKey: string;
  cogUrl: string;
  sourceProvider: string;
  sourceItemId?: string | null;
  bounds: [number, number, number, number]; // [minLng, minLat, maxLng, maxLat]
  center: [number, number]; // [lng, lat]
  defaultZoom: number;
  bands: string[];
  bandUrls: Record<string, string>;
  sha256?: string | null;
}

export interface DetectionFeature {
  id: string;
  displayCode: string;
  classLabel: DetectionClass;
  confidence: number;
  areaSqm: number;
  verifiedStatus: VerificationStatus;
  geometry: Polygon;
  centroid: [number, number];
  orientationDeg: number;
  sceneId: string;
  source: string;
  anomalyThumbUrl?: string;
}

export interface RoiPolygon {
  id: string;
  name: string;
  visible: boolean;
  sceneId: string;
  geometry: Polygon;
  areaSqm: number;
}

export interface MapLayerConfig {
  id: string;
  name: string;
  type: 'vector-detections' | 'raster-rgb' | 'raster-ndvi' | 'raster-sam2';
  visible: boolean;
  opacity: number;
  description?: string;
  sourceNodeId?: string;
}

export type WorkflowNodeKind =
  | 'scene_ingest'
  | 'aoi_clip'
  | 'clahe_enhance'
  | 'ndvi_calc'
  | 'band_split'
  | 'yolov11_obb'
  | 'sam2_seg'
  | 'nms_post'
  | 'affine_proj'
  | 'conf_area_filter'
  | 'visual_render'
  | 'postgis_sink';

export interface WorkflowNodeData extends Record<string, unknown> {
  kind: WorkflowNodeKind;
  label: string;
  category: 'input' | 'preprocess' | 'ai' | 'gis' | 'output';
  executor: ExecutorTarget;
  inputType?: PortDataType;
  outputType?: PortDataType;
  params: Record<string, number | string | boolean>;
  status: 'idle' | 'running' | 'completed' | 'error';
  executionMs?: number;
}

export interface SavedPipeline {
  id: string;
  name: string;
  description: string;
  updatedAt: string;
  nodes: Array<{
    id: string;
    type: string;
    position: { x: number; y: number };
    data: WorkflowNodeData;
  }>;
  edges: Array<{
    id: string;
    source: string;
    target: string;
    sourceHandle?: string | null;
    targetHandle?: string | null;
    data?: { portType: PortDataType };
  }>;
}

export interface ModelAsset {
  id: string;
  name: string;
  filename: string;
  runtime: 'ONNX Runtime' | 'TensorRT FP16' | 'WebGPU Fallback';
  task: string;
  targetClasses: string[];
  speedMsPerTile: number | null;
  mAP50: number | null;
  sizeMb: number;
  storageKey: string;
  sha256?: string | null;
  active: boolean;
  sahiTileSize: number;
  sahiOverlap: number;
}

export interface UploadChunkInfo {
  partNumber: number;
  sizeBytes: number;
  sha256: string;
  etag: string;
  status: 'uploaded' | 'failed';
  durationMs: number;
  throughputMbps: number;
  uploadedAt: string;
}

export interface ChunkUploadSession {
  id: string;
  filename: string;
  contentType: string;
  totalBytes: number;
  chunkSize: number;
  totalChunks: number;
  uploadedBytes: number;
  storageKey: string;
  targetType: 'scene' | 'model' | 'vector';
  status: 'initialized' | 'uploading' | 'paused' | 'completing' | 'completed' | 'aborted' | 'error';
  chunks: Record<string, UploadChunkInfo>;
  createdAt: string;
  updatedAt: string;
}

export interface BackgroundJob {
  id: string;
  code: string;
  name: string;
  worker: string;
  modelOrTool: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  progress: number;
  detail: string;
  startedAt: string;
}

export interface WorkerLogEntry {
  id: string;
  timestamp: string;
  source: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export interface WorkspaceProject {
  id: string;
  name: string;
  region: string;
  defaultSceneId: string | null;
  crs: string;
}

export interface SystemTelemetry {
  timestamp: string;
  server: {
    hostname: string;
    platform: string;
    cpuCount: number;
    cpuModel: string;
    cpuLoadPct: number;
    usedMemMb: number;
    totalMemMb: number;
    processRssMb: number;
    uptimeSec: number;
  };
  db: {
    configured: boolean;
    connected: boolean;
    engine: 'postgresql' | 'local-fallback';
    host?: string;
    database?: string;
    error?: string;
  };
  rustfs: {
    configured: boolean;
    connected: boolean;
    endpoint?: string;
    bucket: string;
    engine: 'rustfs-s3' | 'local-staging';
    error?: string;
  };
  gpuWorkerUrl: string | null;
  activeJobCount: number;
  queuedJobCount: number;
}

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

export interface AppNotification {
  id: string;
  title: string;
  detail: string;
  level: 'info' | 'success' | 'warn' | 'error';
  timestamp: string;
  read: boolean;
  actionRoute?: WorkspaceRoute;
}

export interface ToastMessage {
  id: string;
  text: string;
  level: 'info' | 'success' | 'warn' | 'error';
}

export const PORT_COLORS: Record<PortDataType, string> = {
  raster_cog: '#3B82F6',
  image_tensor: '#A855F7',
  vector_geojson: '#22C55E',
};

export const PORT_LABELS: Record<PortDataType, string> = {
  raster_cog: 'Raster COG',
  image_tensor: 'Image Tensor',
  vector_geojson: 'Vector GeoJSON',
};

export const CLASS_COLORS: Record<
  DetectionClass,
  { hex: string; rgba: [number, number, number, number]; stroke: [number, number, number, number]; label: string }
> = {
  Building: {
    hex: '#22C55E',
    rgba: [34, 197, 94, 78],
    stroke: [34, 197, 94, 235],
    label: 'Buildings',
  },
  Vehicle: {
    hex: '#EAB308',
    rgba: [234, 179, 8, 95],
    stroke: [250, 204, 21, 245],
    label: 'Vehicles',
  },
  Anomaly: {
    hex: '#EF4444',
    rgba: [239, 68, 68, 105],
    stroke: [248, 113, 113, 255],
    label: 'Anomalies',
  },
  Vessel: {
    hex: '#3B82F6',
    rgba: [59, 130, 246, 95],
    stroke: [96, 165, 250, 245],
    label: 'Vessels',
  },
};

export type DetectionGeoJSONFeature = Feature<
  Polygon,
  {
    id: string;
    displayCode: string;
    classLabel: DetectionClass;
    confidence: number;
    areaSqm: number;
    verifiedStatus: VerificationStatus;
    orientationDeg: number;
    sceneId: string;
  }
>;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v.toFixed(1)} ${units[u]}`;
}

export function formatGsd(gsdCm: number): string {
  if (gsdCm >= 100) {
    return `${(gsdCm / 100).toFixed(gsdCm % 100 === 0 ? 0 : 1)} m/px`;
  }
  return `${gsdCm.toFixed(1)} cm/px`;
}
