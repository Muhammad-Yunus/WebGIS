import crypto from 'node:crypto';
import os from 'node:os';
import { Router } from 'express';
import {
  createDownloadTicket,
  requireAuth,
  verifyDownloadTicket,
  type AuthenticatedRequest,
} from '../auth.ts';
import { getDbHealth, type StoredDetectionRow, type StoredModelRow, type StoredPipelineRow, type StoredRoiRow } from '../db.ts';
import {
  appendWorkerLog,
  clearCompletedJobs,
  clearWorkerLogs,
  createProject,
  deleteModelById,
  deleteRoi,
  deleteSceneById,
  getSceneById,
  listDetections,
  listJobs,
  listLogs,
  listModels,
  listPipelines,
  listProjects,
  listRois,
  listScenes,
  listUploadSessions,
  replaceSceneDetections,
  upsertJob,
  upsertModel,
  upsertPipeline,
  upsertRoi,
} from '../repo.ts';
import { deleteStorageObject, getRustfsHealth, getStoragePresignedDownloadUrl, getStorageStream } from '../rustfs.ts';

export const workspacePublicRouter = Router();
export const workspaceRouter = Router();

workspacePublicRouter.get('/scenes/download-stream', async (req, res) => {
  try {
    const ticket = String(req.query.ticket || '');
    const payload = verifyDownloadTicket(ticket);
    if (!payload || payload.kind !== 'scene' || !payload.sceneId) {
      res.status(401).json({ error: 'Invalid or expired download ticket.' });
      return;
    }
    const scene = await getSceneById(payload.sceneId, payload.userId);
    if (!scene) {
      res.status(404).json({ error: 'Scene not found.' });
      return;
    }
    const { stream, contentLength, contentType } = await getStorageStream(scene.storage_key);
    const safeName = payload.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    res.setHeader('Content-Type', contentType || 'application/octet-stream');
    if (contentLength) res.setHeader('Content-Length', String(contentLength));
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('Cache-Control', 'no-store');
    stream.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Scene file unavailable.' });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

// Public health check (no sensitive details)
workspaceRouter.get('/system/status', async (_req, res) => {
  const [db, rustfs] = await Promise.all([getDbHealth(), getRustfsHealth()]);
  res.json({
    db,
    rustfs,
    gpuWorkerConfigured: Boolean(process.env.GPU_WORKER_URL),
    cpuGdalConfigured: Boolean(process.env.CPU_GDAL_URL),
  });
});

// Protected routes below
workspaceRouter.use(requireAuth);

// Real host OS & database/storage telemetry (zero fabricated numbers!)
workspaceRouter.get('/system/telemetry', async (req: AuthenticatedRequest, res) => {
  const [db, rustfs, jobs] = await Promise.all([
    getDbHealth(),
    getRustfsHealth(),
    listJobs(req.user!.id),
  ]);

  const cpus = os.cpus();
  const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
  const freeMemMb = Math.round(os.freemem() / (1024 * 1024));
  const usedMemMb = totalMemMb - freeMemMb;
  const load1m = os.loadavg()[0] ?? 0;
  const cpuLoadPct = Math.min(100, Math.round((load1m / Math.max(1, cpus.length)) * 100));
  const procMem = process.memoryUsage();

  res.json({
    timestamp: new Date().toISOString(),
    server: {
      hostname: os.hostname(),
      platform: `${os.platform()} ${os.arch()}`,
      cpuCount: cpus.length,
      cpuModel: cpus[0]?.model || 'Server CPU',
      cpuLoadPct,
      usedMemMb,
      totalMemMb,
      processRssMb: Math.round(procMem.rss / (1024 * 1024)),
      uptimeSec: Math.round(process.uptime()),
    },
    db,
    rustfs,
    gpuWorkerUrl: process.env.GPU_WORKER_URL || null,
    activeJobCount: jobs.filter((j) => j.status === 'running').length,
    queuedJobCount: jobs.filter((j) => j.status === 'queued').length,
  });
});

workspaceRouter.get('/workspace/state', async (req: AuthenticatedRequest, res) => {
  try {
    const uid = req.user!.id;
    const [projects, scenes, rois, detections, pipelines, models, uploads, jobs, logs] =
      await Promise.all([
        listProjects(uid),
        listScenes(uid),
        listRois(uid),
        listDetections(uid),
        listPipelines(uid),
        listModels(uid),
        listUploadSessions(uid),
        listJobs(uid),
        listLogs(uid),
      ]);

    res.json({
      projects,
      scenes,
      rois,
      detections,
      pipelines,
      models,
      uploads,
      jobs,
      logs,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load workspace.' });
  }
});

workspaceRouter.post('/projects', async (req: AuthenticatedRequest, res) => {
  try {
    const { name, region = '', crs = 'EPSG:4326' } = req.body ?? {};
    if (typeof name !== 'string' || name.trim().length < 2) {
      res.status(400).json({ error: 'Project name must be at least 2 characters.' });
      return;
    }
    const project = await createProject(req.user!.id, name, String(region), String(crs));
    res.status(201).json({ project });
  } catch {
    res.status(500).json({ error: 'Failed to create project.' });
  }
});

// Issue short-lived signed download ticket (or presigned S3 URL) for native browser download
workspaceRouter.post('/scenes/:id/download-ticket', async (req: AuthenticatedRequest, res) => {
  try {
    const scene = await getSceneById(String(req.params.id), req.user!.id);
    if (!scene) {
      res.status(404).json({ error: 'Scene not found.' });
      return;
    }
    const safeName = scene.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const presigned = await getStoragePresignedDownloadUrl(scene.storage_key);
    if (presigned) {
      res.json({ downloadPath: presigned });
      return;
    }
    const ticket = createDownloadTicket({
      userId: req.user!.id,
      kind: 'scene',
      sceneId: scene.id,
      filename: safeName,
    });
    res.json({
      downloadPath: `/api/scenes/download-stream?ticket=${encodeURIComponent(ticket)}`,
    });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Scene file unavailable.' });
  }
});

// Stream raw GeoTIFF/file directly from RustFS
workspaceRouter.get('/scenes/:id/file', async (req: AuthenticatedRequest, res) => {
  try {
    const scene = await getSceneById(String(req.params.id), req.user!.id);
    if (!scene) {
      res.status(404).json({ error: 'Scene not found.' });
      return;
    }
    if (req.query.presigned === 'true') {
      const signed = await getStoragePresignedDownloadUrl(scene.storage_key);
      if (signed) {
        res.json({ url: signed });
        return;
      }
    }
    const { stream, contentLength, contentType } = await getStorageStream(scene.storage_key);
    res.setHeader('Content-Type', contentType || 'application/octet-stream');
    if (contentLength) res.setHeader('Content-Length', String(contentLength));
    if (req.query.download === 'true') {
      const safeName = scene.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    }
    stream.pipe(res);
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Scene file unavailable.' });
  }
});

workspaceRouter.delete('/scenes/:id', async (req: AuthenticatedRequest, res) => {
  try {
    const deleted = await deleteSceneById(String(req.params.id), req.user!.id);
    if (!deleted) {
      res.status(404).json({ error: 'Scene not found.' });
      return;
    }
    try {
      await deleteStorageObject(deleted.storage_key);
    } catch {
      // Ignore if manifest-only or already removed
    }
    await appendWorkerLog(req.user!.id, 'RustFS', 'info', `Deleted scene ${deleted.name}.`);
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Failed to delete scene.' });
  }
});

workspaceRouter.post('/rois', async (req: AuthenticatedRequest, res) => {
  try {
    const { id, sceneId, name, visible = true, geometry, areaSqm } = req.body ?? {};
    if (typeof sceneId !== 'string' || typeof name !== 'string' || !geometry) {
      res.status(400).json({ error: 'sceneId, name, and geometry are required.' });
      return;
    }
    const row: StoredRoiRow = {
      id: typeof id === 'string' && id ? id : `roi_${crypto.randomUUID()}`,
      owner_id: req.user!.id,
      scene_id: sceneId,
      name: name.trim(),
      visible: Boolean(visible),
      geometry_json: geometry,
      area_sqm: Number(areaSqm) || 0,
      created_at: new Date().toISOString(),
    };
    await upsertRoi(row);
    res.status(201).json({ roi: row });
  } catch {
    res.status(500).json({ error: 'Failed to save ROI.' });
  }
});

workspaceRouter.delete('/rois/:id', async (req: AuthenticatedRequest, res) => {
  try {
    await deleteRoi(String(req.params.id), req.user!.id);
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Failed to delete ROI.' });
  }
});

workspaceRouter.post('/detections/batch', async (req: AuthenticatedRequest, res) => {
  try {
    const { sceneId, source = 'webgl-spectral', features } = req.body ?? {};
    if (typeof sceneId !== 'string' || !Array.isArray(features)) {
      res.status(400).json({ error: 'sceneId and features array are required.' });
      return;
    }
    const scene = await getSceneById(sceneId, req.user!.id);
    if (!scene) {
      res.status(404).json({ error: 'Scene not found.' });
      return;
    }
    const now = new Date().toISOString();
    const rows: StoredDetectionRow[] = features.slice(0, 500).map((f, idx) => ({
      id: typeof f.id === 'string' ? f.id : `det_${crypto.randomUUID()}`,
      owner_id: req.user!.id,
      scene_id: sceneId,
      display_code: String(f.displayCode || `Feature #${idx + 1}`),
      class_label: String(f.classLabel || 'Anomaly'),
      confidence: Number(f.confidence ?? 0.8),
      area_sqm: Number(f.areaSqm ?? 25),
      verified_status: String(f.verifiedStatus || 'unverified'),
      orientation_deg: Number(f.orientationDeg ?? 0),
      centroid_json: Array.isArray(f.centroid) ? f.centroid : [0, 0],
      geometry_json: f.geometry,
      source: String(source),
      created_at: now,
    }));
    await replaceSceneDetections(req.user!.id, sceneId, String(source), rows);
    await appendWorkerLog(
      req.user!.id,
      'PostgreSQL',
      'success',
      `Persisted ${rows.length} ${source} features for ${scene.name}.`
    );
    res.json({ count: rows.length, features: rows });
  } catch {
    res.status(500).json({ error: 'Failed to save detections.' });
  }
});

workspaceRouter.patch('/detections/verify', async (req: AuthenticatedRequest, res) => {
  try {
    const { ids, status } = req.body ?? {};
    if (!Array.isArray(ids) || (status !== 'approved' && status !== 'rejected' && status !== 'unverified')) {
      res.status(400).json({ error: 'ids array and valid status are required.' });
      return;
    }
    await updateStatusHelper(req.user!.id, ids.map(String), status);
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Failed to update verification status.' });
  }
});

async function updateStatusHelper(
  ownerId: string,
  ids: string[],
  status: 'unverified' | 'approved' | 'rejected'
) {
  const { updateDetectionStatus } = await import('../repo.ts');
  await updateDetectionStatus(ownerId, ids, status);
}

workspaceRouter.post('/pipelines', async (req: AuthenticatedRequest, res) => {
  try {
    const { id, name, description = '', nodes, edges } = req.body ?? {};
    if (typeof name !== 'string' || !Array.isArray(nodes) || !Array.isArray(edges)) {
      res.status(400).json({ error: 'name, nodes, and edges are required.' });
      return;
    }
    const row: StoredPipelineRow = {
      id: typeof id === 'string' && id ? id : `pipe_${crypto.randomUUID()}`,
      owner_id: req.user!.id,
      name: name.trim(),
      description: String(description),
      nodes_json: nodes,
      edges_json: edges,
      updated_at: new Date().toISOString(),
    };
    await upsertPipeline(row);
    res.json({ pipeline: row });
  } catch {
    res.status(500).json({ error: 'Failed to save pipeline.' });
  }
});

workspaceRouter.post('/models', async (req: AuthenticatedRequest, res) => {
  try {
    const body = req.body ?? {};
    if (typeof body.name !== 'string' || typeof body.filename !== 'string') {
      res.status(400).json({ error: 'name and filename are required.' });
      return;
    }
    const row: StoredModelRow = {
      id: typeof body.id === 'string' && body.id ? body.id : `mdl_${crypto.randomUUID()}`,
      owner_id: req.user!.id,
      name: body.name.trim(),
      filename: body.filename.trim(),
      runtime: String(body.runtime || 'ONNX Runtime'),
      task: String(body.task || 'Geospatial Detection'),
      target_classes_json: Array.isArray(body.targetClasses) ? body.targetClasses : ['Building'],
      speed_ms_per_tile: typeof body.speedMsPerTile === 'number' ? body.speedMsPerTile : null,
      m_ap50: typeof body.mAP50 === 'number' ? body.mAP50 : null,
      size_mb: Number(body.sizeMb || 0),
      storage_key: String(body.storageKey || ''),
      sha256: typeof body.sha256 === 'string' ? body.sha256 : null,
      active: body.active !== false,
      sahi_tile_size: Number(body.sahiTileSize || 640),
      sahi_overlap: Number(body.sahiOverlap || 20),
      created_at: new Date().toISOString(),
    };
    await upsertModel(row);
    res.status(201).json({ model: row });
  } catch {
    res.status(500).json({ error: 'Failed to save model.' });
  }
});

workspaceRouter.delete('/models/:id', async (req: AuthenticatedRequest, res) => {
  try {
    const removed = await deleteModelById(String(req.params.id), req.user!.id);
    if (!removed) {
      res.status(404).json({ error: 'Model not found.' });
      return;
    }
    if (removed.storage_key) {
      try {
        await deleteStorageObject(removed.storage_key);
      } catch {
        // ignore
      }
    }
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Failed to delete model.' });
  }
});

workspaceRouter.post('/jobs', async (req: AuthenticatedRequest, res) => {
  try {
    const b = req.body ?? {};
    const id = typeof b.id === 'string' ? b.id : `job_${crypto.randomUUID()}`;
    await upsertJob({
      id,
      owner_id: req.user!.id,
      code: String(b.code || `JOB-${id.slice(-4).toUpperCase()}`),
      name: String(b.name || 'Geospatial Task'),
      worker: String(b.worker || 'WebGL2 Client'),
      model_or_tool: String(b.modelOrTool || 'WebGL2'),
      status: String(b.status || 'completed'),
      progress: Number(b.progress ?? 100),
      detail: String(b.detail || ''),
      started_at: new Date().toISOString(),
    });
    res.json({ id });
  } catch {
    res.status(500).json({ error: 'Failed to record job.' });
  }
});

workspaceRouter.delete('/jobs/completed', async (req: AuthenticatedRequest, res) => {
  try {
    await clearCompletedJobs(req.user!.id);
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Failed to clear completed jobs.' });
  }
});

workspaceRouter.post('/logs', async (req: AuthenticatedRequest, res) => {
  try {
    const { source = 'WebGL2', level = 'info', message = '' } = req.body ?? {};
    if (typeof message !== 'string' || !message.trim()) {
      res.status(400).json({ error: 'message is required.' });
      return;
    }
    const row = await appendWorkerLog(req.user!.id, String(source), level, message.trim());
    res.status(201).json({ log: row });
  } catch {
    res.status(500).json({ error: 'Failed to append log.' });
  }
});

workspaceRouter.delete('/logs', async (req: AuthenticatedRequest, res) => {
  try {
    await clearWorkerLogs(req.user!.id);
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Failed to clear logs.' });
  }
});
