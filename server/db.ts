import fs from 'node:fs';
import path from 'node:path';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';

export interface DbHealthInfo {
  configured: boolean;
  connected: boolean;
  engine: 'postgresql' | 'local-fallback';
  host?: string;
  database?: string;
  error?: string;
}

export interface StoredUserRow {
  id: string;
  email: string;
  full_name: string;
  role: 'admin' | 'analyst';
  password_hash: string;
  created_at: string;
}

export interface StoredSessionRow {
  id: string;
  user_id: string;
  token_hash: string;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}

export interface StoredProjectRow {
  id: string;
  owner_id: string;
  name: string;
  region: string;
  crs: string;
  default_scene_id: string | null;
  created_at: string;
}

export interface StoredSceneRow {
  id: string;
  owner_id: string;
  project_id: string | null;
  name: string;
  title: string;
  location_label: string;
  sensor_type: string;
  epsg_code: string;
  gsd_cm: number;
  size_bytes: number;
  acquisition_date: string;
  status: string;
  progress: number;
  storage_key: string;
  cog_url: string;
  source_provider: string;
  source_item_id: string | null;
  bounds_json: [number, number, number, number];
  bands_json: string[];
  band_urls_json: Record<string, string>;
  sha256: string | null;
  created_at: string;
}

export interface StoredUploadChunk {
  partNumber: number;
  sizeBytes: number;
  sha256: string;
  etag: string;
  status: 'uploaded' | 'failed';
  durationMs: number;
  throughputMbps: number;
  uploadedAt: string;
}

export interface StoredUploadSessionRow {
  id: string;
  owner_id: string;
  filename: string;
  content_type: string;
  total_bytes: number;
  chunk_size: number;
  total_chunks: number;
  uploaded_bytes: number;
  storage_key: string;
  s3_upload_id: string | null;
  target_type: 'scene' | 'model' | 'vector';
  status: 'initialized' | 'uploading' | 'paused' | 'completing' | 'completed' | 'aborted' | 'error';
  chunks_json: Record<string, StoredUploadChunk>;
  metadata_json: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface StoredRoiRow {
  id: string;
  owner_id: string;
  scene_id: string;
  name: string;
  visible: boolean;
  geometry_json: GeoJSON.Polygon;
  area_sqm: number;
  created_at: string;
}

export interface StoredDetectionRow {
  id: string;
  owner_id: string;
  scene_id: string;
  display_code: string;
  class_label: string;
  confidence: number;
  area_sqm: number;
  verified_status: string;
  orientation_deg: number;
  centroid_json: [number, number];
  geometry_json: GeoJSON.Polygon;
  source: string;
  created_at: string;
}

export interface StoredPipelineRow {
  id: string;
  owner_id: string;
  name: string;
  description: string;
  nodes_json: unknown[];
  edges_json: unknown[];
  updated_at: string;
}

export interface StoredModelRow {
  id: string;
  owner_id: string;
  name: string;
  filename: string;
  runtime: string;
  task: string;
  target_classes_json: string[];
  speed_ms_per_tile: number | null;
  m_ap50: number | null;
  size_mb: number;
  storage_key: string;
  sha256: string | null;
  active: boolean;
  sahi_tile_size: number;
  sahi_overlap: number;
  created_at: string;
}

export interface StoredJobRow {
  id: string;
  owner_id: string;
  code: string;
  name: string;
  worker: string;
  model_or_tool: string;
  status: string;
  progress: number;
  detail: string;
  started_at: string;
}

export interface StoredLogRow {
  id: string;
  owner_id: string | null;
  source: string;
  level: string;
  message: string;
  created_at: string;
}

interface LocalStoreData {
  users: StoredUserRow[];
  sessions: StoredSessionRow[];
  projects: StoredProjectRow[];
  scenes: StoredSceneRow[];
  upload_sessions: StoredUploadSessionRow[];
  rois: StoredRoiRow[];
  detections: StoredDetectionRow[];
  pipelines: StoredPipelineRow[];
  models: StoredModelRow[];
  worker_jobs: StoredJobRow[];
  worker_logs: StoredLogRow[];
}

const EMPTY_LOCAL_DATA: LocalStoreData = {
  users: [],
  sessions: [],
  projects: [],
  scenes: [],
  upload_sessions: [],
  rois: [],
  detections: [],
  pipelines: [],
  models: [],
  worker_jobs: [],
  worker_logs: [],
};

const LOCAL_STATE_DIR = path.resolve(process.cwd(), '.webgis-data');
const LOCAL_STATE_FILE = path.resolve(LOCAL_STATE_DIR, 'state.json');

let pool: Pool | null = null;
let pgReady = false;
let pgInitError: string | undefined;

export function isPostgresConfigured(): boolean {
  return Boolean(process.env.DB_HOST && process.env.DB_USER && process.env.DB_NAME);
}

export function getPgPool(): Pool | null {
  return pool;
}

export function isPgConnected(): boolean {
  return pgReady && pool !== null;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS webgis_users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'analyst')),
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webgis_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES webgis_users(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webgis_projects (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES webgis_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT '',
  crs TEXT NOT NULL DEFAULT 'EPSG:4326',
  default_scene_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webgis_scenes (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES webgis_users(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES webgis_projects(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  title TEXT NOT NULL,
  location_label TEXT NOT NULL DEFAULT '',
  sensor_type TEXT NOT NULL,
  epsg_code TEXT NOT NULL,
  gsd_cm DOUBLE PRECISION NOT NULL,
  size_bytes BIGINT NOT NULL,
  acquisition_date TEXT NOT NULL,
  status TEXT NOT NULL,
  progress INTEGER NOT NULL DEFAULT 100,
  storage_key TEXT NOT NULL,
  cog_url TEXT NOT NULL,
  source_provider TEXT NOT NULL DEFAULT 'upload',
  source_item_id TEXT,
  bounds_json JSONB NOT NULL,
  bands_json JSONB NOT NULL,
  band_urls_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  sha256 TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webgis_upload_sessions (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES webgis_users(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'image/tiff',
  total_bytes BIGINT NOT NULL,
  chunk_size INTEGER NOT NULL,
  total_chunks INTEGER NOT NULL,
  uploaded_bytes BIGINT NOT NULL DEFAULT 0,
  storage_key TEXT NOT NULL,
  s3_upload_id TEXT,
  target_type TEXT NOT NULL DEFAULT 'scene',
  status TEXT NOT NULL,
  chunks_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webgis_rois (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES webgis_users(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL REFERENCES webgis_scenes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  visible BOOLEAN NOT NULL DEFAULT true,
  geometry_json JSONB NOT NULL,
  area_sqm DOUBLE PRECISION NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webgis_detections (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES webgis_users(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL REFERENCES webgis_scenes(id) ON DELETE CASCADE,
  display_code TEXT NOT NULL,
  class_label TEXT NOT NULL,
  confidence DOUBLE PRECISION NOT NULL,
  area_sqm DOUBLE PRECISION NOT NULL,
  verified_status TEXT NOT NULL DEFAULT 'unverified',
  orientation_deg DOUBLE PRECISION NOT NULL DEFAULT 0,
  centroid_json JSONB NOT NULL,
  geometry_json JSONB NOT NULL,
  source TEXT NOT NULL DEFAULT 'osm',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webgis_pipelines (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES webgis_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  nodes_json JSONB NOT NULL,
  edges_json JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webgis_models (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES webgis_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  filename TEXT NOT NULL,
  runtime TEXT NOT NULL,
  task TEXT NOT NULL,
  target_classes_json JSONB NOT NULL,
  speed_ms_per_tile INTEGER,
  m_ap50 DOUBLE PRECISION,
  size_mb DOUBLE PRECISION NOT NULL,
  storage_key TEXT NOT NULL,
  sha256 TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  sahi_tile_size INTEGER NOT NULL DEFAULT 640,
  sahi_overlap INTEGER NOT NULL DEFAULT 20,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webgis_worker_jobs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES webgis_users(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  worker TEXT NOT NULL,
  model_or_tool TEXT NOT NULL,
  status TEXT NOT NULL,
  progress INTEGER NOT NULL DEFAULT 0,
  detail TEXT NOT NULL DEFAULT '',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webgis_worker_logs (
  id TEXT PRIMARY KEY,
  owner_id TEXT REFERENCES webgis_users(id) ON DELETE SET NULL,
  source TEXT NOT NULL,
  level TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_webgis_sessions_token ON webgis_sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_webgis_scenes_owner ON webgis_scenes(owner_id);
CREATE INDEX IF NOT EXISTS idx_webgis_rois_scene ON webgis_rois(owner_id, scene_id);
CREATE INDEX IF NOT EXISTS idx_webgis_detections_scene ON webgis_detections(owner_id, scene_id);
CREATE INDEX IF NOT EXISTS idx_webgis_uploads_owner ON webgis_upload_sessions(owner_id);
`;

export async function initDatabase(): Promise<DbHealthInfo> {
  if (!isPostgresConfigured()) {
    if (!fs.existsSync(LOCAL_STATE_DIR)) {
      fs.mkdirSync(LOCAL_STATE_DIR, { recursive: true });
    }
    if (!fs.existsSync(LOCAL_STATE_FILE)) {
      fs.writeFileSync(LOCAL_STATE_FILE, JSON.stringify(EMPTY_LOCAL_DATA, null, 2));
    }
    return {
      configured: false,
      connected: false,
      engine: 'local-fallback',
    };
  }

  try {
    pool = new Pool({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT || 5432),
      database: process.env.DB_NAME,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
      max: 12,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 4500,
    });

    await pool.query('SELECT 1');
    await pool.query(SCHEMA_SQL);
    pgReady = true;
    pgInitError = undefined;
    return {
      configured: true,
      connected: true,
      engine: 'postgresql',
      host: process.env.DB_HOST,
      database: process.env.DB_NAME,
    };
  } catch (err) {
    pgReady = false;
    pgInitError = err instanceof Error ? err.message : 'PostgreSQL connection error';
    if (!fs.existsSync(LOCAL_STATE_DIR)) {
      fs.mkdirSync(LOCAL_STATE_DIR, { recursive: true });
    }
    if (!fs.existsSync(LOCAL_STATE_FILE)) {
      fs.writeFileSync(LOCAL_STATE_FILE, JSON.stringify(EMPTY_LOCAL_DATA, null, 2));
    }
    return {
      configured: true,
      connected: false,
      engine: 'local-fallback',
      host: process.env.DB_HOST,
      database: process.env.DB_NAME,
      error: pgInitError,
    };
  }
}

export async function getDbHealth(): Promise<DbHealthInfo> {
  if (!isPostgresConfigured()) {
    return { configured: false, connected: false, engine: 'local-fallback' };
  }
  if (!pool) {
    return {
      configured: true,
      connected: false,
      engine: 'local-fallback',
      host: process.env.DB_HOST,
      database: process.env.DB_NAME,
      error: pgInitError ?? 'Pool not initialized',
    };
  }
  try {
    await pool.query('SELECT 1');
    pgReady = true;
    return {
      configured: true,
      connected: true,
      engine: 'postgresql',
      host: process.env.DB_HOST,
      database: process.env.DB_NAME,
    };
  } catch (err) {
    pgReady = false;
    return {
      configured: true,
      connected: false,
      engine: 'local-fallback',
      host: process.env.DB_HOST,
      database: process.env.DB_NAME,
      error: err instanceof Error ? err.message : 'Connection failed',
    };
  }
}

export async function pgQuery<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params: unknown[] = []
): Promise<QueryResult<T>> {
  if (!pool || !pgReady) {
    throw new Error('PostgreSQL pool is not connected');
  }
  return pool.query<T>(sql, params);
}

// Strict JSON local state fallback ONLY used when DB_HOST is unset in preview
export function readLocalStore(): LocalStoreData {
  try {
    if (!fs.existsSync(LOCAL_STATE_FILE)) return { ...EMPTY_LOCAL_DATA };
    const raw = fs.readFileSync(LOCAL_STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<LocalStoreData>;
    return {
      users: parsed.users ?? [],
      sessions: parsed.sessions ?? [],
      projects: parsed.projects ?? [],
      scenes: parsed.scenes ?? [],
      upload_sessions: parsed.upload_sessions ?? [],
      rois: parsed.rois ?? [],
      detections: parsed.detections ?? [],
      pipelines: parsed.pipelines ?? [],
      models: parsed.models ?? [],
      worker_jobs: parsed.worker_jobs ?? [],
      worker_logs: parsed.worker_logs ?? [],
    };
  } catch {
    return { ...EMPTY_LOCAL_DATA };
  }
}

export function writeLocalStore(mutate: (data: LocalStoreData) => void): LocalStoreData {
  if (!fs.existsSync(LOCAL_STATE_DIR)) {
    fs.mkdirSync(LOCAL_STATE_DIR, { recursive: true });
  }
  const current = readLocalStore();
  mutate(current);
  fs.writeFileSync(LOCAL_STATE_FILE, JSON.stringify(current, null, 2));
  return current;
}
