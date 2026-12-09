import { create } from 'zustand';
import { apiJson } from '../api/client';
import type {
  BackgroundJob,
  ChunkUploadSession,
  ModelAsset,
  SceneAsset,
  WorkerLogEntry,
} from '../types/geospatial';

export interface ActiveClientChunkTransfer {
  uploadId: string;
  filename: string;
  totalBytes: number;
  chunkSize: number;
  totalChunks: number;
  uploadedBytes: number;
  status: 'uploading' | 'paused' | 'completing' | 'completed' | 'aborted' | 'error';
  speedMbps: number;
  etaSeconds: number;
  chunks: Record<
    number,
    {
      status: 'pending' | 'uploading' | 'uploaded' | 'error';
      sha256?: string;
      durationMs?: number;
      throughputMbps?: number;
    }
  >;
  errorMessage?: string;
}

interface ResourceState {
  scenes: SceneAsset[];
  models: ModelAsset[];
  uploadHistory: ChunkUploadSession[];
  activeTransfer: ActiveClientChunkTransfer | null;
  jobs: BackgroundJob[];
  logs: WorkerLogEntry[];
  cpuHistory: number[];
  memHistory: number[];

  hydrateResources: (data: {
    scenes: SceneAsset[];
    models: ModelAsset[];
    uploads: ChunkUploadSession[];
    jobs: BackgroundJob[];
    logs: WorkerLogEntry[];
  }) => void;
  resetResources: () => void;

  addScene: (scene: SceneAsset) => void;
  removeScene: (sceneId: string) => Promise<void>;

  setActiveTransfer: (t: ActiveClientChunkTransfer | null) => void;
  updateActiveTransfer: (patch: Partial<ActiveClientChunkTransfer>) => void;
  updateTransferChunk: (
    partNumber: number,
    chunkState: ActiveClientChunkTransfer['chunks'][number]
  ) => void;

  upsertModelLocal: (m: ModelAsset) => void;
  toggleModelActive: (modelId: string) => Promise<void>;
  updateModelConfig: (modelId: string, patch: Partial<ModelAsset>) => Promise<void>;
  deleteModel: (modelId: string) => Promise<void>;

  upsertJobLocal: (job: BackgroundJob) => void;
  clearCompletedJobs: () => Promise<void>;

  appendLogLocal: (source: string, level: WorkerLogEntry['level'], message: string) => void;
  clearLogs: () => Promise<void>;
  pushHostSample: (cpuPct: number, memPct: number) => void;
}

export const useResourceStore = create<ResourceState>((set, get) => ({
  scenes: [],
  models: [],
  uploadHistory: [],
  activeTransfer: null,
  jobs: [],
  logs: [],
  cpuHistory: [],
  memHistory: [],

  hydrateResources: ({ scenes, models, uploads, jobs, logs }) =>
    set({ scenes, models, uploadHistory: uploads, jobs, logs }),

  resetResources: () =>
    set({
      scenes: [],
      models: [],
      uploadHistory: [],
      activeTransfer: null,
      jobs: [],
      logs: [],
      cpuHistory: [],
      memHistory: [],
    }),

  addScene: (scene) =>
    set((s) => ({
      scenes: [scene, ...s.scenes.filter((x) => x.id !== scene.id)],
    })),

  removeScene: async (sceneId) => {
    await apiJson(`/api/scenes/${sceneId}`, { method: 'DELETE' });
    set((s) => ({ scenes: s.scenes.filter((sc) => sc.id !== sceneId) }));
  },

  setActiveTransfer: (t) => set({ activeTransfer: t }),
  updateActiveTransfer: (patch) =>
    set((s) => ({
      activeTransfer: s.activeTransfer ? { ...s.activeTransfer, ...patch } : null,
    })),

  updateTransferChunk: (partNumber, chunkState) =>
    set((s) => {
      if (!s.activeTransfer) return s;
      return {
        activeTransfer: {
          ...s.activeTransfer,
          chunks: { ...s.activeTransfer.chunks, [partNumber]: chunkState },
        },
      };
    }),

  upsertModelLocal: (m) =>
    set((s) => ({
      models: [m, ...s.models.filter((x) => x.id !== m.id)],
    })),

  toggleModelActive: async (modelId) => {
    const target = get().models.find((m) => m.id === modelId);
    if (!target) return;
    const updated = { ...target, active: !target.active };
    set((s) => ({ models: s.models.map((m) => (m.id === modelId ? updated : m)) }));
    await apiJson('/api/models', { method: 'POST', body: JSON.stringify(updated) }).catch(() => undefined);
  },

  updateModelConfig: async (modelId, patch) => {
    const target = get().models.find((m) => m.id === modelId);
    if (!target) return;
    const updated = { ...target, ...patch };
    set((s) => ({ models: s.models.map((m) => (m.id === modelId ? updated : m)) }));
    await apiJson('/api/models', { method: 'POST', body: JSON.stringify(updated) }).catch(() => undefined);
  },

  deleteModel: async (modelId) => {
    await apiJson(`/api/models/${modelId}`, { method: 'DELETE' });
    set((s) => ({ models: s.models.filter((m) => m.id !== modelId) }));
  },

  upsertJobLocal: (job) =>
    set((s) => {
      const idx = s.jobs.findIndex((j) => j.id === job.id);
      if (idx >= 0) {
        const next = [...s.jobs];
        next[idx] = job;
        return { jobs: next };
      }
      return { jobs: [job, ...s.jobs].slice(0, 30) };
    }),

  clearCompletedJobs: async () => {
    await apiJson('/api/jobs/completed', { method: 'DELETE' });
    set((s) => ({
      jobs: s.jobs.filter((j) => j.status === 'running' || j.status === 'queued'),
    }));
  },

  appendLogLocal: (source, level, message) =>
    set((s) => ({
      logs: [
        {
          id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          timestamp: new Date().toTimeString().slice(0, 8),
          source,
          level,
          message,
        },
        ...s.logs,
      ].slice(0, 120),
    })),

  clearLogs: async () => {
    await apiJson('/api/logs', { method: 'DELETE' });
    set({ logs: [] });
  },

  pushHostSample: (cpuPct, memPct) =>
    set((s) => ({
      cpuHistory: [...s.cpuHistory.slice(-23), cpuPct],
      memHistory: [...s.memHistory.slice(-23), memPct],
    })),
}));
