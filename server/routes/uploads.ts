import crypto from 'node:crypto';
import express, { Router } from 'express';
import { fromArrayBuffer } from 'geotiff';
import { requireAuth, type AuthenticatedRequest } from '../auth.ts';
import type { StoredSceneRow, StoredUploadSessionRow } from '../db.ts';
import {
  appendWorkerLog,
  getUploadSession,
  insertScene,
  listUploadSessions,
  saveUploadSession,
  upsertJob,
  upsertModel,
} from '../repo.ts';
import {
  abortMultipartStorageUpload,
  completeMultipartStorageUpload,
  createMultipartStorageUpload,
  getStorageStream,
  uploadStoragePart,
} from '../rustfs.ts';

export const uploadsRouter = Router();
uploadsRouter.use(requireAuth);

const MIN_CHUNK_BYTES = 256 * 1024;
const MAX_CHUNK_BYTES = 8 * 1024 * 1024;
const DEFAULT_CHUNK_BYTES = 1024 * 1024; // 1 MB chunks for responsive chunk-by-chunk monitoring

function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 140) || 'dataset.tif';
}

uploadsRouter.get('/', async (req: AuthenticatedRequest, res) => {
  try {
    const sessions = await listUploadSessions(req.user!.id);
    res.json({ uploads: sessions });
  } catch {
    res.status(500).json({ error: 'Failed to list upload sessions.' });
  }
});

uploadsRouter.get('/:id', async (req: AuthenticatedRequest, res) => {
  try {
    const id = String(req.params.id);
    const session = await getUploadSession(id, req.user!.id);
    if (!session) {
      res.status(404).json({ error: 'Upload session not found.' });
      return;
    }
    res.json({ upload: session });
  } catch {
    res.status(500).json({ error: 'Failed to load upload session.' });
  }
});

uploadsRouter.post('/init', async (req: AuthenticatedRequest, res) => {
  try {
    const {
      filename,
      totalBytes,
      chunkSize,
      contentType,
      targetType,
      metadata,
    } = req.body ?? {};

    if (typeof filename !== 'string' || filename.trim().length === 0) {
      res.status(400).json({ error: 'Filename is required.' });
      return;
    }
    const total = Number(totalBytes);
    if (!Number.isFinite(total) || total <= 0 || total > 5 * 1024 * 1024 * 1024) {
      res.status(400).json({ error: 'Invalid totalBytes (must be > 0 and <= 5 GB).' });
      return;
    }

    const resolvedChunkSize = Math.max(
      MIN_CHUNK_BYTES,
      Math.min(MAX_CHUNK_BYTES, Number(chunkSize) || DEFAULT_CHUNK_BYTES)
    );
    const totalChunks = Math.max(1, Math.ceil(total / resolvedChunkSize));
    const safeName = sanitizeFilename(filename.trim());
    const tType: 'scene' | 'model' | 'vector' =
      targetType === 'model' || targetType === 'vector' ? targetType : 'scene';

    const uploadId = `upl_${crypto.randomUUID()}`;
    const prefix = tType === 'model' ? 'models' : 'scenes';
    const storageKey = `${prefix}/${req.user!.id}/${uploadId}_${safeName}`;

    const { s3UploadId } = await createMultipartStorageUpload(
      storageKey,
      typeof contentType === 'string' ? contentType : 'application/octet-stream'
    );

    const now = new Date().toISOString();
    const session: StoredUploadSessionRow = {
      id: uploadId,
      owner_id: req.user!.id,
      filename: safeName,
      content_type: typeof contentType === 'string' ? contentType : 'application/octet-stream',
      total_bytes: total,
      chunk_size: resolvedChunkSize,
      total_chunks: totalChunks,
      uploaded_bytes: 0,
      storage_key: storageKey,
      s3_upload_id: s3UploadId,
      target_type: tType,
      status: 'initialized',
      chunks_json: {},
      metadata_json: metadata && typeof metadata === 'object' ? metadata : {},
      created_at: now,
      updated_at: now,
    };

    await saveUploadSession(session);
    await upsertJob({
      id: `job_${uploadId}`,
      owner_id: req.user!.id,
      code: `UPL-${uploadId.slice(-4).toUpperCase()}`,
      name: `Chunked Upload · ${safeName}`,
      worker: 'RustFS Multipart',
      model_or_tool: `${totalChunks} chunks (${Math.round(resolvedChunkSize / 1024)} KB/part)`,
      status: 'running',
      progress: 0,
      detail: `0 / ${totalChunks} chunks verified`,
      started_at: now,
    });
    await appendWorkerLog(
      req.user!.id,
      'RustFS',
      'info',
      `Initialized multipart upload ${safeName} (${totalChunks} chunks → ${storageKey}).`
    );

    res.status(201).json({ upload: session });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to initialize chunked upload.',
    });
  }
});

// Binary chunk upload route
uploadsRouter.put(
  '/:id/chunk/:partNumber',
  express.raw({ type: 'application/octet-stream', limit: '10mb' }),
  async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id);
      const partNumber = Number(req.params.partNumber);
      const session = await getUploadSession(id, req.user!.id);
      if (!session) {
        res.status(404).json({ error: 'Upload session not found.' });
        return;
      }
      if (session.status === 'aborted' || session.status === 'completed') {
        res.status(409).json({ error: `Cannot upload chunk while session is ${session.status}.` });
        return;
      }
      if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > session.total_chunks) {
        res.status(400).json({ error: 'Invalid partNumber.' });
        return;
      }

      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
      if (buf.length === 0) {
        res.status(400).json({ error: 'Empty chunk payload.' });
        return;
      }

      const t0 = performance.now();
      const { etag, sha256 } = await uploadStoragePart(
        session.storage_key,
        session.s3_upload_id || '',
        partNumber,
        buf
      );
      const durationMs = Math.max(1, Math.round(performance.now() - t0));
      const throughputMbps = +((buf.length / (1024 * 1024)) / (durationMs / 1000)).toFixed(2);

      // Verify optional client-sent SHA-256 header if present
      const expectedSha = req.headers['x-chunk-sha256'];
      if (typeof expectedSha === 'string' && expectedSha !== sha256) {
        res.status(422).json({ error: 'Chunk SHA-256 checksum mismatch.' });
        return;
      }

      const chunks = { ...session.chunks_json };
      chunks[String(partNumber)] = {
        partNumber,
        sizeBytes: buf.length,
        sha256,
        etag,
        status: 'uploaded',
        durationMs,
        throughputMbps,
        uploadedAt: new Date().toISOString(),
      };

      const uploadedBytes = Object.values(chunks)
        .filter((c) => c.status === 'uploaded')
        .reduce((acc, c) => acc + c.sizeBytes, 0);

      const updated: StoredUploadSessionRow = {
        ...session,
        status: 'uploading',
        uploaded_bytes: uploadedBytes,
        chunks_json: chunks,
        updated_at: new Date().toISOString(),
      };
      await saveUploadSession(updated);

      const uploadedCount = Object.values(chunks).filter((c) => c.status === 'uploaded').length;
      const pct = Math.min(99, Math.round((uploadedCount / session.total_chunks) * 100));
      await upsertJob({
        id: `job_${session.id}`,
        owner_id: req.user!.id,
        code: `UPL-${session.id.slice(-4).toUpperCase()}`,
        name: `Chunked Upload · ${session.filename}`,
        worker: 'RustFS Multipart',
        model_or_tool: `${session.total_chunks} chunks`,
        status: 'running',
        progress: pct,
        detail: `${uploadedCount}/${session.total_chunks} parts · SHA-256 ok (${throughputMbps} MB/s)`,
        started_at: session.created_at,
      });

      res.json({
        partNumber,
        etag,
        sha256,
        durationMs,
        throughputMbps,
        uploadedBytes,
        uploadedCount,
        totalChunks: session.total_chunks,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Chunk upload failed.',
      });
    }
  }
);

uploadsRouter.patch('/:id/status', async (req: AuthenticatedRequest, res) => {
  try {
    const id = String(req.params.id);
    const { status } = req.body ?? {};
    const session = await getUploadSession(id, req.user!.id);
    if (!session) {
      res.status(404).json({ error: 'Upload session not found.' });
      return;
    }
    if (status !== 'paused' && status !== 'uploading') {
      res.status(400).json({ error: 'Invalid status transition.' });
      return;
    }
    const updated: StoredUploadSessionRow = {
      ...session,
      status,
      updated_at: new Date().toISOString(),
    };
    await saveUploadSession(updated);
    res.json({ upload: updated });
  } catch {
    res.status(500).json({ error: 'Failed to update upload status.' });
  }
});

uploadsRouter.post('/:id/complete', async (req: AuthenticatedRequest, res) => {
  try {
    const id = String(req.params.id);
    const session = await getUploadSession(id, req.user!.id);
    if (!session) {
      res.status(404).json({ error: 'Upload session not found.' });
      return;
    }

    const uploadedParts = Object.values(session.chunks_json)
      .filter((c) => c.status === 'uploaded')
      .map((c) => ({ partNumber: c.partNumber, etag: c.etag }));

    if (uploadedParts.length < session.total_chunks) {
      res.status(400).json({
        error: `Incomplete upload: ${uploadedParts.length}/${session.total_chunks} chunks uploaded.`,
      });
      return;
    }

    const completed = await completeMultipartStorageUpload(
      session.storage_key,
      session.s3_upload_id || '',
      uploadedParts
    );

    const now = new Date().toISOString();
    const updatedSession: StoredUploadSessionRow = {
      ...session,
      status: 'completed',
      uploaded_bytes: completed.sizeBytes || session.total_bytes,
      updated_at: now,
    };
    await saveUploadSession(updatedSession);

    let createdScene: StoredSceneRow | null = null;
    if (session.target_type === 'scene') {
      // Inspect real GeoTIFF headers from assembled RustFS object if file <= 120MB
      let epsgCode = String(session.metadata_json.epsgCode || 'EPSG:4326');
      let gsdCm = Number(session.metadata_json.gsdCm || 10.0);
      let bounds: [number, number, number, number] = Array.isArray(session.metadata_json.bounds)
        ? (session.metadata_json.bounds as [number, number, number, number])
        : [-122.45, 37.75, -122.40, 37.79];
      let bands: string[] = ['B1 (Red)', 'B2 (Green)', 'B3 (Blue)'];

      if (
        (session.filename.toLowerCase().endsWith('.tif') ||
          session.filename.toLowerCase().endsWith('.tiff')) &&
        (completed.sizeBytes || session.total_bytes) <= 120 * 1024 * 1024
      ) {
        try {
          const { stream } = await getStorageStream(session.storage_key);
          const chunks: Buffer[] = [];
          for await (const c of stream) {
            chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
          }
          const fullBuf = Buffer.concat(chunks);
          const ab = fullBuf.buffer.slice(fullBuf.byteOffset, fullBuf.byteOffset + fullBuf.byteLength);
          const tiff = await fromArrayBuffer(ab);
          const img = await tiff.getImage();
          const geoKeys = img.getGeoKeys?.() ?? {};
          const code = geoKeys.ProjectedCSTypeGeoKey || geoKeys.GeographicTypeGeoKey;
          if (code) epsgCode = `EPSG:${code}`;
          const bbox = img.getBoundingBox?.();
          if (bbox && bbox.length === 4 && bbox.every(Number.isFinite)) {
            if (Math.abs(bbox[0]) <= 180 && Math.abs(bbox[1]) <= 90 && Math.abs(bbox[2]) <= 180 && Math.abs(bbox[3]) <= 90) {
              bounds = [bbox[0], bbox[1], bbox[2], bbox[3]];
            }
          }
          const spp = img.getSamplesPerPixel?.() ?? 3;
          bands = Array.from({ length: spp }, (_, i) =>
            i === 0 ? 'B1 (Red)' : i === 1 ? 'B2 (Green)' : i === 2 ? 'B3 (Blue)' : i === 3 ? 'B4 (NIR)' : `Band ${i + 1}`
          );
          const reso = img.getResolution?.();
          if (reso && Number.isFinite(reso[0])) {
            const absR = Math.abs(reso[0]);
            gsdCm = code === 4326 ? +(absR * 111320 * 100).toFixed(1) : +(absR * 100).toFixed(1);
          }
        } catch {
          // Keep client-inspected metadata if non-standard TIFF
        }
      }

      const sceneId = `scn_${crypto.randomUUID()}`;
      createdScene = await insertScene({
        id: sceneId,
        owner_id: req.user!.id,
        project_id: typeof session.metadata_json.projectId === 'string' ? session.metadata_json.projectId : null,
        name: session.filename,
        title: session.filename.replace(/\.(tif|tiff|jp2|cog)$/i, '').replace(/[_-]+/g, ' '),
        location_label: `Lat ${((bounds[1] + bounds[3]) / 2).toFixed(4)}° · Lon ${((bounds[0] + bounds[2]) / 2).toFixed(4)}°`,
        sensor_type: gsdCm >= 500 ? 'Satellite Imagery' : 'UAV / GeoTIFF Raster',
        epsg_code: epsgCode,
        gsd_cm: gsdCm,
        size_bytes: completed.sizeBytes || session.total_bytes,
        acquisition_date: now.slice(0, 10),
        status: 'ready',
        progress: 100,
        storage_key: session.storage_key,
        cog_url: completed.storageUrl,
        source_provider: 'rustfs-upload',
        source_item_id: null,
        bounds_json: bounds,
        bands_json: bands,
        band_urls_json: {},
        sha256: completed.sha256,
        created_at: now,
      });
    } else if (session.target_type === 'model') {
      const mMeta = session.metadata_json;
      await upsertModel({
        id: `mdl_${crypto.randomUUID()}`,
        owner_id: req.user!.id,
        name: String(mMeta.name || session.filename.replace(/\.[^.]+$/, '')),
        filename: session.filename,
        runtime: String(mMeta.runtime || 'ONNX Runtime'),
        task: String(mMeta.task || 'Custom GeoAI Weights'),
        target_classes_json: Array.isArray(mMeta.targetClasses)
          ? (mMeta.targetClasses as string[])
          : ['Building', 'Vehicle'],
        speed_ms_per_tile: typeof mMeta.speedMsPerTile === 'number' ? mMeta.speedMsPerTile : null,
        m_ap50: typeof mMeta.mAP50 === 'number' ? mMeta.mAP50 : null,
        size_mb: +((completed.sizeBytes || session.total_bytes) / (1024 * 1024)).toFixed(2),
        storage_key: session.storage_key,
        sha256: completed.sha256,
        active: true,
        sahi_tile_size: Number(mMeta.sahiTileSize || 640),
        sahi_overlap: Number(mMeta.sahiOverlap || 20),
        created_at: now,
      });
    }

    await upsertJob({
      id: `job_${session.id}`,
      owner_id: req.user!.id,
      code: `UPL-${session.id.slice(-4).toUpperCase()}`,
      name: `Chunked Upload · ${session.filename}`,
      worker: 'RustFS Multipart',
      model_or_tool: `${session.total_chunks} chunks`,
      status: 'completed',
      progress: 100,
      detail: `Stored in ${completed.storageUrl}`,
      started_at: session.created_at,
    });
    await appendWorkerLog(
      req.user!.id,
      'RustFS',
      'success',
      `Completed multipart upload ${session.filename} (${completed.sizeBytes} bytes, sha256=${completed.sha256.slice(0, 12)}...).`
    );

    res.json({ upload: updatedSession, scene: createdScene });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to complete multipart upload.',
    });
  }
});

uploadsRouter.delete('/:id', async (req: AuthenticatedRequest, res) => {
  try {
    const id = String(req.params.id);
    const session = await getUploadSession(id, req.user!.id);
    if (!session) {
      res.status(404).json({ error: 'Upload session not found.' });
      return;
    }
    await abortMultipartStorageUpload(session.storage_key, session.s3_upload_id);
    const updated: StoredUploadSessionRow = {
      ...session,
      status: 'aborted',
      updated_at: new Date().toISOString(),
    };
    await saveUploadSession(updated);
    await upsertJob({
      id: `job_${session.id}`,
      owner_id: req.user!.id,
      code: `UPL-${session.id.slice(-4).toUpperCase()}`,
      name: `Chunked Upload · ${session.filename}`,
      worker: 'RustFS Multipart',
      model_or_tool: `${session.total_chunks} chunks`,
      status: 'failed',
      progress: Math.round((Object.keys(session.chunks_json).length / session.total_chunks) * 100),
      detail: 'Aborted by operator',
      started_at: session.created_at,
    });
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Failed to abort upload.' });
  }
});
