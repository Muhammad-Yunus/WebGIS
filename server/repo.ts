import crypto from 'node:crypto';
import {
  isPgConnected,
  pgQuery,
  readLocalStore,
  writeLocalStore,
  type StoredDetectionRow,
  type StoredJobRow,
  type StoredLogRow,
  type StoredModelRow,
  type StoredPipelineRow,
  type StoredProjectRow,
  type StoredRoiRow,
  type StoredSceneRow,
  type StoredUploadSessionRow,
} from './db.ts';

export async function appendWorkerLog(
  ownerId: string | null,
  source: string,
  level: 'info' | 'success' | 'warn' | 'error',
  message: string
): Promise<StoredLogRow> {
  const row: StoredLogRow = {
    id: `log_${crypto.randomUUID()}`,
    owner_id: ownerId,
    source,
    level,
    message,
    created_at: new Date().toISOString(),
  };

  if (isPgConnected()) {
    await pgQuery(
      `INSERT INTO webgis_worker_logs (id, owner_id, source, level, message, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [row.id, row.owner_id, row.source, row.level, row.message, row.created_at]
    );
    return row;
  }

  writeLocalStore((d) => {
    d.worker_logs.unshift(row);
    d.worker_logs = d.worker_logs.slice(0, 150);
  });
  return row;
}

export async function clearWorkerLogs(ownerId: string): Promise<void> {
  if (isPgConnected()) {
    await pgQuery(`DELETE FROM webgis_worker_logs WHERE owner_id = $1 OR owner_id IS NULL`, [ownerId]);
    return;
  }
  writeLocalStore((d) => {
    d.worker_logs = d.worker_logs.filter((l) => l.owner_id && l.owner_id !== ownerId);
  });
}

export async function listProjects(ownerId: string): Promise<StoredProjectRow[]> {
  if (isPgConnected()) {
    const res = await pgQuery<StoredProjectRow>(
      `SELECT id, owner_id, name, region, crs, default_scene_id, created_at::text
       FROM webgis_projects WHERE owner_id = $1 ORDER BY created_at DESC`,
      [ownerId]
    );
    return res.rows;
  }
  return readLocalStore().projects.filter((p) => p.owner_id === ownerId);
}

export async function createProject(
  ownerId: string,
  name: string,
  region: string,
  crs: string
): Promise<StoredProjectRow> {
  const row: StoredProjectRow = {
    id: `proj_${crypto.randomUUID()}`,
    owner_id: ownerId,
    name: name.trim(),
    region: region.trim(),
    crs: crs.trim() || 'EPSG:4326',
    default_scene_id: null,
    created_at: new Date().toISOString(),
  };

  if (isPgConnected()) {
    await pgQuery(
      `INSERT INTO webgis_projects (id, owner_id, name, region, crs, default_scene_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [row.id, row.owner_id, row.name, row.region, row.crs, row.default_scene_id, row.created_at]
    );
    return row;
  }

  writeLocalStore((d) => {
    d.projects.unshift(row);
  });
  return row;
}

export async function listScenes(ownerId: string): Promise<StoredSceneRow[]> {
  if (isPgConnected()) {
    const res = await pgQuery<StoredSceneRow>(
      `SELECT id, owner_id, project_id, name, title, location_label, sensor_type,
              epsg_code, gsd_cm, size_bytes::bigint, acquisition_date, status, progress,
              storage_key, cog_url, source_provider, source_item_id, bounds_json,
              bands_json, band_urls_json, sha256, created_at::text
       FROM webgis_scenes WHERE owner_id = $1 ORDER BY created_at DESC`,
      [ownerId]
    );
    return res.rows.map((r) => ({ ...r, size_bytes: Number(r.size_bytes) }));
  }
  return readLocalStore().scenes.filter((s) => s.owner_id === ownerId);
}

export async function getSceneById(sceneId: string, ownerId: string): Promise<StoredSceneRow | null> {
  if (isPgConnected()) {
    const res = await pgQuery<StoredSceneRow>(
      `SELECT id, owner_id, project_id, name, title, location_label, sensor_type,
              epsg_code, gsd_cm, size_bytes::bigint, acquisition_date, status, progress,
              storage_key, cog_url, source_provider, source_item_id, bounds_json,
              bands_json, band_urls_json, sha256, created_at::text
       FROM webgis_scenes WHERE id = $1 AND owner_id = $2 LIMIT 1`,
      [sceneId, ownerId]
    );
    return res.rows[0] ? { ...res.rows[0], size_bytes: Number(res.rows[0].size_bytes) } : null;
  }
  return readLocalStore().scenes.find((s) => s.id === sceneId && s.owner_id === ownerId) ?? null;
}

export async function insertScene(row: StoredSceneRow): Promise<StoredSceneRow> {
  if (isPgConnected()) {
    await pgQuery(
      `INSERT INTO webgis_scenes (
        id, owner_id, project_id, name, title, location_label, sensor_type,
        epsg_code, gsd_cm, size_bytes, acquisition_date, status, progress,
        storage_key, cog_url, source_provider, source_item_id, bounds_json,
        bands_json, band_urls_json, sha256, created_at
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22
      )`,
      [
        row.id,
        row.owner_id,
        row.project_id,
        row.name,
        row.title,
        row.location_label,
        row.sensor_type,
        row.epsg_code,
        row.gsd_cm,
        row.size_bytes,
        row.acquisition_date,
        row.status,
        row.progress,
        row.storage_key,
        row.cog_url,
        row.source_provider,
        row.source_item_id,
        JSON.stringify(row.bounds_json),
        JSON.stringify(row.bands_json),
        JSON.stringify(row.band_urls_json),
        row.sha256,
        row.created_at,
      ]
    );
    return row;
  }
  writeLocalStore((d) => {
    d.scenes.unshift(row);
  });
  return row;
}

export async function deleteSceneById(sceneId: string, ownerId: string): Promise<StoredSceneRow | null> {
  const existing = await getSceneById(sceneId, ownerId);
  if (!existing) return null;
  if (isPgConnected()) {
    await pgQuery(`DELETE FROM webgis_scenes WHERE id = $1 AND owner_id = $2`, [sceneId, ownerId]);
    return existing;
  }
  writeLocalStore((d) => {
    d.scenes = d.scenes.filter((s) => !(s.id === sceneId && s.owner_id === ownerId));
    d.rois = d.rois.filter((r) => !(r.scene_id === sceneId && r.owner_id === ownerId));
    d.detections = d.detections.filter((det) => !(det.scene_id === sceneId && det.owner_id === ownerId));
  });
  return existing;
}

export async function listUploadSessions(ownerId: string): Promise<StoredUploadSessionRow[]> {
  if (isPgConnected()) {
    const res = await pgQuery<StoredUploadSessionRow>(
      `SELECT id, owner_id, filename, content_type, total_bytes::bigint, chunk_size,
              total_chunks, uploaded_bytes::bigint, storage_key, s3_upload_id, target_type,
              status, chunks_json, metadata_json, created_at::text, updated_at::text
       FROM webgis_upload_sessions WHERE owner_id = $1 ORDER BY created_at DESC LIMIT 25`,
      [ownerId]
    );
    return res.rows.map((r) => ({
      ...r,
      total_bytes: Number(r.total_bytes),
      uploaded_bytes: Number(r.uploaded_bytes),
    }));
  }
  return readLocalStore()
    .upload_sessions.filter((u) => u.owner_id === ownerId)
    .slice(0, 25);
}

export async function getUploadSession(id: string, ownerId: string): Promise<StoredUploadSessionRow | null> {
  if (isPgConnected()) {
    const res = await pgQuery<StoredUploadSessionRow>(
      `SELECT id, owner_id, filename, content_type, total_bytes::bigint, chunk_size,
              total_chunks, uploaded_bytes::bigint, storage_key, s3_upload_id, target_type,
              status, chunks_json, metadata_json, created_at::text, updated_at::text
       FROM webgis_upload_sessions WHERE id = $1 AND owner_id = $2 LIMIT 1`,
      [id, ownerId]
    );
    const r = res.rows[0];
    return r ? { ...r, total_bytes: Number(r.total_bytes), uploaded_bytes: Number(r.uploaded_bytes) } : null;
  }
  return readLocalStore().upload_sessions.find((u) => u.id === id && u.owner_id === ownerId) ?? null;
}

export async function saveUploadSession(row: StoredUploadSessionRow): Promise<void> {
  if (isPgConnected()) {
    await pgQuery(
      `INSERT INTO webgis_upload_sessions (
        id, owner_id, filename, content_type, total_bytes, chunk_size,
        total_chunks, uploaded_bytes, storage_key, s3_upload_id, target_type,
        status, chunks_json, metadata_json, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
      ON CONFLICT (id) DO UPDATE SET
        uploaded_bytes = EXCLUDED.uploaded_bytes,
        status = EXCLUDED.status,
        chunks_json = EXCLUDED.chunks_json,
        metadata_json = EXCLUDED.metadata_json,
        updated_at = EXCLUDED.updated_at`,
      [
        row.id,
        row.owner_id,
        row.filename,
        row.content_type,
        row.total_bytes,
        row.chunk_size,
        row.total_chunks,
        row.uploaded_bytes,
        row.storage_key,
        row.s3_upload_id,
        row.target_type,
        row.status,
        JSON.stringify(row.chunks_json),
        JSON.stringify(row.metadata_json),
        row.created_at,
        row.updated_at,
      ]
    );
    return;
  }
  writeLocalStore((d) => {
    const idx = d.upload_sessions.findIndex((u) => u.id === row.id);
    if (idx >= 0) d.upload_sessions[idx] = row;
    else d.upload_sessions.unshift(row);
  });
}

export async function listRois(ownerId: string): Promise<StoredRoiRow[]> {
  if (isPgConnected()) {
    const res = await pgQuery<StoredRoiRow>(
      `SELECT id, owner_id, scene_id, name, visible, geometry_json, area_sqm, created_at::text
       FROM webgis_rois WHERE owner_id = $1 ORDER BY created_at ASC`,
      [ownerId]
    );
    return res.rows;
  }
  return readLocalStore().rois.filter((r) => r.owner_id === ownerId);
}

export async function upsertRoi(row: StoredRoiRow): Promise<StoredRoiRow> {
  if (isPgConnected()) {
    await pgQuery(
      `INSERT INTO webgis_rois (id, owner_id, scene_id, name, visible, geometry_json, area_sqm, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         visible = EXCLUDED.visible,
         geometry_json = EXCLUDED.geometry_json,
         area_sqm = EXCLUDED.area_sqm`,
      [row.id, row.owner_id, row.scene_id, row.name, row.visible, JSON.stringify(row.geometry_json), row.area_sqm, row.created_at]
    );
    return row;
  }
  writeLocalStore((d) => {
    const idx = d.rois.findIndex((r) => r.id === row.id && r.owner_id === row.owner_id);
    if (idx >= 0) d.rois[idx] = row;
    else d.rois.push(row);
  });
  return row;
}

export async function deleteRoi(roiId: string, ownerId: string): Promise<void> {
  if (isPgConnected()) {
    await pgQuery(`DELETE FROM webgis_rois WHERE id = $1 AND owner_id = $2`, [roiId, ownerId]);
    return;
  }
  writeLocalStore((d) => {
    d.rois = d.rois.filter((r) => !(r.id === roiId && r.owner_id === ownerId));
  });
}

export async function listDetections(ownerId: string, sceneId?: string): Promise<StoredDetectionRow[]> {
  if (isPgConnected()) {
    if (sceneId) {
      const res = await pgQuery<StoredDetectionRow>(
        `SELECT id, owner_id, scene_id, display_code, class_label, confidence, area_sqm,
                verified_status, orientation_deg, centroid_json, geometry_json, source, created_at::text
         FROM webgis_detections WHERE owner_id = $1 AND scene_id = $2 ORDER BY confidence DESC`,
        [ownerId, sceneId]
      );
      return res.rows;
    }
    const res = await pgQuery<StoredDetectionRow>(
      `SELECT id, owner_id, scene_id, display_code, class_label, confidence, area_sqm,
              verified_status, orientation_deg, centroid_json, geometry_json, source, created_at::text
       FROM webgis_detections WHERE owner_id = $1 ORDER BY confidence DESC`,
      [ownerId]
    );
    return res.rows;
  }
  return readLocalStore().detections.filter(
    (det) => det.owner_id === ownerId && (!sceneId || det.scene_id === sceneId)
  );
}

export async function replaceSceneDetections(
  ownerId: string,
  sceneId: string,
  source: string,
  rows: StoredDetectionRow[]
): Promise<void> {
  if (isPgConnected()) {
    await pgQuery(`DELETE FROM webgis_detections WHERE owner_id = $1 AND scene_id = $2 AND source = $3`, [
      ownerId,
      sceneId,
      source,
    ]);
    for (const r of rows) {
      await pgQuery(
        `INSERT INTO webgis_detections (
          id, owner_id, scene_id, display_code, class_label, confidence, area_sqm,
          verified_status, orientation_deg, centroid_json, geometry_json, source, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          r.id,
          r.owner_id,
          r.scene_id,
          r.display_code,
          r.class_label,
          r.confidence,
          r.area_sqm,
          r.verified_status,
          r.orientation_deg,
          JSON.stringify(r.centroid_json),
          JSON.stringify(r.geometry_json),
          r.source,
          r.created_at,
        ]
      );
    }
    return;
  }
  writeLocalStore((d) => {
    d.detections = d.detections.filter(
      (det) => !(det.owner_id === ownerId && det.scene_id === sceneId && det.source === source)
    );
    d.detections.push(...rows);
  });
}

export async function updateDetectionStatus(
  ownerId: string,
  ids: string[],
  status: 'unverified' | 'approved' | 'rejected'
): Promise<void> {
  if (ids.length === 0) return;
  if (isPgConnected()) {
    await pgQuery(
      `UPDATE webgis_detections SET verified_status = $1 WHERE owner_id = $2 AND id = ANY($3::text[])`,
      [status, ownerId, ids]
    );
    return;
  }
  writeLocalStore((d) => {
    const idSet = new Set(ids);
    d.detections.forEach((det) => {
      if (det.owner_id === ownerId && idSet.has(det.id)) det.verified_status = status;
    });
  });
}

export async function listPipelines(ownerId: string): Promise<StoredPipelineRow[]> {
  if (isPgConnected()) {
    const res = await pgQuery<StoredPipelineRow>(
      `SELECT id, owner_id, name, description, nodes_json, edges_json, updated_at::text
       FROM webgis_pipelines WHERE owner_id = $1 ORDER BY updated_at DESC`,
      [ownerId]
    );
    return res.rows;
  }
  return readLocalStore().pipelines.filter((p) => p.owner_id === ownerId);
}

export async function upsertPipeline(row: StoredPipelineRow): Promise<StoredPipelineRow> {
  if (isPgConnected()) {
    await pgQuery(
      `INSERT INTO webgis_pipelines (id, owner_id, name, description, nodes_json, edges_json, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         description = EXCLUDED.description,
         nodes_json = EXCLUDED.nodes_json,
         edges_json = EXCLUDED.edges_json,
         updated_at = EXCLUDED.updated_at`,
      [
        row.id,
        row.owner_id,
        row.name,
        row.description,
        JSON.stringify(row.nodes_json),
        JSON.stringify(row.edges_json),
        row.updated_at,
      ]
    );
    return row;
  }
  writeLocalStore((d) => {
    const idx = d.pipelines.findIndex((p) => p.id === row.id && p.owner_id === row.owner_id);
    if (idx >= 0) d.pipelines[idx] = row;
    else d.pipelines.unshift(row);
  });
  return row;
}

export async function listModels(ownerId: string): Promise<StoredModelRow[]> {
  if (isPgConnected()) {
    const res = await pgQuery<StoredModelRow>(
      `SELECT id, owner_id, name, filename, runtime, task, target_classes_json,
              speed_ms_per_tile, m_ap50, size_mb, storage_key, sha256, active,
              sahi_tile_size, sahi_overlap, created_at::text
       FROM webgis_models WHERE owner_id = $1 ORDER BY created_at DESC`,
      [ownerId]
    );
    return res.rows;
  }
  return readLocalStore().models.filter((m) => m.owner_id === ownerId);
}

export async function upsertModel(row: StoredModelRow): Promise<StoredModelRow> {
  if (isPgConnected()) {
    await pgQuery(
      `INSERT INTO webgis_models (
        id, owner_id, name, filename, runtime, task, target_classes_json,
        speed_ms_per_tile, m_ap50, size_mb, storage_key, sha256, active,
        sahi_tile_size, sahi_overlap, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
      ON CONFLICT (id) DO UPDATE SET
        active = EXCLUDED.active,
        sahi_tile_size = EXCLUDED.sahi_tile_size,
        sahi_overlap = EXCLUDED.sahi_overlap`,
      [
        row.id,
        row.owner_id,
        row.name,
        row.filename,
        row.runtime,
        row.task,
        JSON.stringify(row.target_classes_json),
        row.speed_ms_per_tile,
        row.m_ap50,
        row.size_mb,
        row.storage_key,
        row.sha256,
        row.active,
        row.sahi_tile_size,
        row.sahi_overlap,
        row.created_at,
      ]
    );
    return row;
  }
  writeLocalStore((d) => {
    const idx = d.models.findIndex((m) => m.id === row.id && m.owner_id === row.owner_id);
    if (idx >= 0) d.models[idx] = row;
    else d.models.unshift(row);
  });
  return row;
}

export async function deleteModelById(modelId: string, ownerId: string): Promise<StoredModelRow | null> {
  const list = await listModels(ownerId);
  const existing = list.find((m) => m.id === modelId);
  if (!existing) return null;
  if (isPgConnected()) {
    await pgQuery(`DELETE FROM webgis_models WHERE id = $1 AND owner_id = $2`, [modelId, ownerId]);
    return existing;
  }
  writeLocalStore((d) => {
    d.models = d.models.filter((m) => !(m.id === modelId && m.owner_id === ownerId));
  });
  return existing;
}

export async function listJobs(ownerId: string): Promise<StoredJobRow[]> {
  if (isPgConnected()) {
    const res = await pgQuery<StoredJobRow>(
      `SELECT id, owner_id, code, name, worker, model_or_tool, status, progress, detail, started_at::text
       FROM webgis_worker_jobs WHERE owner_id = $1 ORDER BY started_at DESC LIMIT 30`,
      [ownerId]
    );
    return res.rows;
  }
  return readLocalStore().worker_jobs.filter((j) => j.owner_id === ownerId).slice(0, 30);
}

export async function upsertJob(row: StoredJobRow): Promise<void> {
  if (isPgConnected()) {
    await pgQuery(
      `INSERT INTO webgis_worker_jobs (id, owner_id, code, name, worker, model_or_tool, status, progress, detail, started_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         progress = EXCLUDED.progress,
         detail = EXCLUDED.detail`,
      [row.id, row.owner_id, row.code, row.name, row.worker, row.model_or_tool, row.status, row.progress, row.detail, row.started_at]
    );
    return;
  }
  writeLocalStore((d) => {
    const idx = d.worker_jobs.findIndex((j) => j.id === row.id);
    if (idx >= 0) d.worker_jobs[idx] = row;
    else d.worker_jobs.unshift(row);
    d.worker_jobs = d.worker_jobs.slice(0, 30);
  });
}

export async function clearCompletedJobs(ownerId: string): Promise<void> {
  if (isPgConnected()) {
    await pgQuery(
      `DELETE FROM webgis_worker_jobs WHERE owner_id = $1 AND status IN ('completed', 'failed')`,
      [ownerId]
    );
    return;
  }
  writeLocalStore((d) => {
    d.worker_jobs = d.worker_jobs.filter(
      (j) => j.owner_id !== ownerId || (j.status !== 'completed' && j.status !== 'failed')
    );
  });
}

export async function listLogs(ownerId: string): Promise<StoredLogRow[]> {
  if (isPgConnected()) {
    const res = await pgQuery<StoredLogRow>(
      `SELECT id, owner_id, source, level, message, created_at::text
       FROM webgis_worker_logs WHERE owner_id = $1 OR owner_id IS NULL ORDER BY created_at DESC LIMIT 100`,
      [ownerId]
    );
    return res.rows;
  }
  return readLocalStore()
    .worker_logs.filter((l) => l.owner_id === ownerId || l.owner_id === null)
    .slice(0, 100);
}
