import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Database,
  Download,
  ExternalLink,
  FolderUp,
  GitBranch,
  Globe2,
  HardDrive,
  Loader2,
  Pause,
  Play,
  Plus,
  Search,
  Server,
  Settings2,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiJson } from '../../api/client';
import {
  getCachedSceneRaster,
  loadSceneRaster,
} from '../../engine/realRasterEngine';
import {
  abortChunkedUpload,
  downloadGisItemFile,
  downloadStoredSceneFile,
  loadWorkspaceFromServer,
  pauseChunkedUpload,
  resumeChunkedUpload,
  startChunkedUpload,
} from '../../services/hybridAdapter';
import { useConnectionStore } from '../../stores/useConnectionStore';
import { useMapStore } from '../../stores/useMapStore';
import { useResourceStore } from '../../stores/useResourceStore';
import { useWorkflowStore } from '../../stores/useWorkflowStore';
import {
  formatBytes,
  formatGsd,
  type ModelAsset,
  type SceneAsset,
} from '../../types/geospatial';

const SparklineSvg: React.FC<{
  data: number[];
  maxVal?: number;
  stroke: string;
  fillId: string;
  height?: number;
}> = ({ data, maxVal = 100, stroke, fillId, height = 54 }) => {
  const w = 220;
  const h = height;
  const safeData = data.length > 0 ? data : [0, 0];
  const pts = safeData.map((v, i) => {
    const x = (i / Math.max(1, safeData.length - 1)) * w;
    const y = h - (Math.max(0, Math.min(maxVal, v)) / maxVal) * (h - 6) - 3;
    return [x, y] as const;
  });
  const lineD = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const areaD = `${lineD} L${w},${h} L0,${h} Z`;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="w-full" style={{ height }}>
      <defs>
        <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0.0" />
        </linearGradient>
      </defs>
      <line x1={0} y1={h * 0.25} x2={w} y2={h * 0.25} stroke="var(--border-subtle)" strokeWidth={0.8} />
      <line x1={0} y1={h * 0.5} x2={w} y2={h * 0.5} stroke="var(--border-subtle)" strokeWidth={0.8} />
      <line x1={0} y1={h * 0.75} x2={w} y2={h * 0.75} stroke="var(--border-subtle)" strokeWidth={0.8} />
      <path d={areaD} fill={`url(#${fillId})`} />
      <path d={lineD} fill="none" stroke={stroke} strokeWidth={1.7} strokeLinejoin="round" />
    </svg>
  );
};

const SceneThumbBox: React.FC<{ scene: SceneAsset }> = ({ scene }) => {
  const [thumbUrl, setThumbUrl] = useState<string | null>(
    () => getCachedSceneRaster(scene.id)?.thumbnailUrl ?? null
  );

  useEffect(() => {
    let active = true;
    const cached = getCachedSceneRaster(scene.id);
    if (cached) {
      setThumbUrl(cached.thumbnailUrl);
      return;
    }
    loadSceneRaster(scene)
      .then((r) => {
        if (active) setThumbUrl(r.thumbnailUrl);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [scene]);

  if (!thumbUrl) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center bg-bg-base text-[10px] font-mono text-text-muted">
        <span>{scene.epsgCode}</span>
        <span className="text-[9px] text-text-muted opacity-80">{formatGsd(scene.gsdCm)}</span>
      </div>
    );
  }
  return (
    <img
      src={thumbUrl}
      alt={scene.name}
      referrerPolicy="no-referrer"
      className="w-full h-full object-cover"
    />
  );
};

export const ResourceManagerPage: React.FC = () => {
  const {
    scenes,
    models,
    uploadHistory,
    activeTransfer,
    jobs,
    cpuHistory,
    memHistory,
    removeScene,
    toggleModelActive,
    updateModelConfig,
    deleteModel,
    clearCompletedJobs,
  } = useResourceStore();

  const detections = useMapStore((s) => s.detections);
  const setActiveSceneId = useMapStore((s) => s.setActiveSceneId);
  const setIngestSceneId = useWorkflowStore((s) => s.setIngestSceneId);
  const telemetry = useConnectionStore((s) => s.telemetry);
  const setActiveRoute = useConnectionStore((s) => s.setActiveRoute);
  const setGisHubOpen = useConnectionStore((s) => s.setGisHubOpen);
  const showToast = useConnectionStore((s) => s.showToast);

  const [subTab, setSubTab] = useState<'split' | 'datasets' | 'models'>('split');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'date' | 'name' | 'size'>('date');
  const [statusFilter, setStatusFilter] = useState<'all' | 'ready' | 'processing'>('all');
  const [crsFilter, setCrsFilter] = useState<string>('all');
  const [isDragOver, setIsDragOver] = useState(false);
  const [chunkSizeBytes, setChunkSizeBytes] = useState<number>(1024 * 1024);

  // Model upload / registration modal
  const [editingModelId, setEditingModelId] = useState<string | null>(null);
  const [registerOpen, setRegisterOpen] = useState(false);
  const [newModelName, setNewModelName] = useState('');
  const [newModelFile, setNewModelFile] = useState('');
  const [newModelRuntime, setNewModelRuntime] = useState<ModelAsset['runtime']>('ONNX Runtime');
  const [newModelClasses, setNewModelClasses] = useState('Building, Vehicle, Anomaly');
  const [newModelBinaryFile, setNewModelBinaryFile] = useState<File | null>(null);
  const [registeringModel, setRegisteringModel] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const modelFileInputRef = useRef<HTMLInputElement | null>(null);

  const uniqueCrs = useMemo(
    () => Array.from(new Set(scenes.map((s) => s.epsgCode))),
    [scenes]
  );

  const filteredScenes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return scenes
      .filter((sc) => {
        if (q && !sc.name.toLowerCase().includes(q) && !sc.title.toLowerCase().includes(q)) return false;
        if (statusFilter === 'ready' && sc.status !== 'ready') return false;
        if (statusFilter === 'processing' && sc.status === 'ready') return false;
        if (crsFilter !== 'all' && sc.epsgCode !== crsFilter) return false;
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'name') return a.name.localeCompare(b.name);
        if (sortBy === 'size') return b.sizeBytes - a.sizeBytes;
        return b.acquisitionDate.localeCompare(a.acquisitionDate);
      });
  }, [scenes, search, sortBy, statusFilter, crsFilter]);

  const handleFilesSelected = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    void startChunkedUpload(file, 'scene', {}, chunkSizeBytes).catch((err) => {
      showToast(err instanceof Error ? err.message : 'Upload failed.', 'error');
    });
  };

  const handleViewOnMap = (scene: SceneAsset) => {
    setActiveSceneId(scene.id);
    setActiveRoute('map');
    showToast(`Loaded ${scene.name} on Interactive Map.`, 'info');
  };

  const handleUseInWorkflow = (scene: SceneAsset) => {
    setIngestSceneId(scene.id);
    setActiveRoute('studio');
    showToast(`Assigned ${scene.name} to Scene Ingest node.`, 'info');
  };

  const handleDownloadScene = async (scene: SceneAsset) => {
    try {
      if (scene.sourceProvider === 'rustfs-upload' || scene.cogUrl.startsWith('s3://') || scene.cogUrl.startsWith('staging://')) {
        await downloadStoredSceneFile(scene.id, scene.name);
      } else {
        await downloadGisItemFile(scene.cogUrl, scene.name);
      }
      showToast(`Downloading ${scene.name}.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Download failed.', 'error');
    }
  };

  const handleRegisterModelSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newModelName.trim()) return;
    setRegisteringModel(true);
    try {
      const targetClasses = newModelClasses
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);

      if (newModelBinaryFile) {
        await startChunkedUpload(
          newModelBinaryFile,
          'model',
          {
            name: newModelName.trim(),
            runtime: newModelRuntime,
            targetClasses,
            sahiTileSize: 640,
            sahiOverlap: 20,
          },
          chunkSizeBytes
        );
        showToast(`Uploaded ${newModelBinaryFile.name} to RustFS & registered model.`, 'success');
      } else {
        const filename = newModelFile.trim() || `${newModelName.toLowerCase().replace(/\s+/g, '-')}.onnx`;
        await apiJson('/api/models', {
          method: 'POST',
          body: JSON.stringify({
            name: newModelName.trim(),
            filename,
            runtime: newModelRuntime,
            task: 'Custom Oriented Detection / Segmentation',
            targetClasses,
            sizeMb: 0,
            active: true,
            sahiTileSize: 640,
            sahiOverlap: 20,
          }),
        });
        await loadWorkspaceFromServer();
        showToast(`Registered model metadata ${filename} in PostgreSQL.`, 'success');
      }

      setNewModelName('');
      setNewModelFile('');
      setNewModelBinaryFile(null);
      setRegisterOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Model registration failed.', 'error');
    } finally {
      setRegisteringModel(false);
    }
  };

  const transferPct = activeTransfer
    ? Math.min(100, Math.round((activeTransfer.uploadedBytes / Math.max(1, activeTransfer.totalBytes)) * 100))
    : 0;
  const uploadedChunkCount = activeTransfer
    ? Object.values(activeTransfer.chunks).filter((c) => c.status === 'uploaded').length
    : 0;

  const memPct = telemetry
    ? Math.round((telemetry.server.usedMemMb / Math.max(1, telemetry.server.totalMemMb)) * 100)
    : 0;
  const cpuPct = telemetry?.server.cpuLoadPct ?? 0;

  const activeTaskCount = jobs.filter((j) => j.status === 'running').length;
  const queuedTaskCount = jobs.filter((j) => j.status === 'queued').length;

  return (
    <div className="flex-1 min-w-0 h-full bg-bg-base flex flex-col overflow-hidden">
      {/* Sub-Navigation Bar */}
      <div className="h-11 px-4 border-b border-border-subtle bg-bg-surface flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-1 p-0.5 rounded bg-bg-base border border-border-subtle">
          {(
            [
              ['split', 'Unified View'],
              ['datasets', 'Datasets & Chunk Uploads'],
              ['models', 'Models & Infrastructure'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setSubTab(key)}
              className={`px-3 py-1 rounded-[3px] text-[12px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                subTab === key
                  ? 'bg-bg-surface text-accent-focus-text shadow-xs'
                  : 'text-text-muted hover:text-text-primary'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="hidden md:flex items-center gap-4 text-[11.5px] font-mono tabular-nums text-text-muted">
          <span>
            Scenes: <strong className="text-text-primary">{scenes.length}</strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Active Models: <strong className="text-text-primary">{models.filter((m) => m.active).length}</strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Tasks:{' '}
            <strong className="text-accent-focus-text">{activeTaskCount} running</strong> / {queuedTaskCount} queued
          </span>
        </div>
      </div>

      {/* Main Content Grid */}
      <div
        className={`flex-1 min-h-0 overflow-y-auto p-4 grid gap-4 ${
          subTab === 'split' ? 'grid-cols-1 xl:grid-cols-[1.28fr_0.92fr]' : 'grid-cols-1 max-w-6xl w-full mx-auto'
        }`}
      >
        {/* LEFT SECTION: Chunked Multipart Ingestion & Scene Catalog */}
        {(subTab === 'split' || subTab === 'datasets') && (
          <div className="space-y-4 min-w-0">
            {/* Chunked Multipart Ingestion Panel */}
            <section className="rounded-md bg-bg-surface border border-border-subtle p-4 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-[14px] font-semibold text-text-primary">
                    Chunked Multipart Ingestion (RustFS S3)
                  </h2>
                  <p className="text-[11px] text-text-muted">
                    SHA-256 verified per part with live Pause / Resume / Abort controls
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <select
                    value={chunkSizeBytes}
                    onChange={(e) => setChunkSizeBytes(Number(e.target.value))}
                    aria-label="Chunk size"
                    className="h-7 px-2 rounded bg-bg-elevated border border-border-subtle text-[11px] font-mono text-text-primary focus:outline-none focus:border-accent-focus"
                  >
                    <option value={512 * 1024}>Part: 512 KB</option>
                    <option value={1024 * 1024}>Part: 1 MB</option>
                    <option value={2 * 1024 * 1024}>Part: 2 MB</option>
                    <option value={4 * 1024 * 1024}>Part: 4 MB</option>
                  </select>

                  <button
                    onClick={() => setGisHubOpen(true)}
                    className="h-7 px-2.5 rounded bg-accent-primary hover:bg-accent-primary-hover text-[11.5px] font-semibold text-accent-primary-fg flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Globe2 className="w-3.5 h-3.5" />
                    <span>Browse GIS Sources</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-[220px_1fr] gap-3.5 items-stretch">
                {/* Drag & Drop Zone */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragOver(true);
                  }}
                  onDragLeave={() => setIsDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragOver(false);
                    handleFilesSelected(e.dataTransfer.files);
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  className={`rounded border-2 border-dashed p-4 flex flex-col items-center justify-center text-center cursor-pointer transition-colors min-h-[164px] ${
                    isDragOver
                      ? 'border-accent-focus bg-accent-focus/10'
                      : 'border-border-strong bg-bg-elevated/60 hover:border-accent-focus hover:bg-bg-elevated'
                  }`}
                >
                  <FolderUp className="w-8 h-8 text-accent-focus mb-2 stroke-[1.5]" />
                  <div className="text-[12.5px] font-medium text-text-primary">Upload GeoTIFF / COG</div>
                  <div className="text-[11px] text-text-muted mt-0.5">Drag &amp; drop or click to select</div>
                  <div className="text-[10px] font-mono text-text-muted mt-1.5">
                    Streams parts to RustFS + parses CRS
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".tif,.tiff,.jp2,.cog,.geojson"
                    onChange={(e) => {
                      handleFilesSelected(e.target.files);
                      e.target.value = '';
                    }}
                    className="hidden"
                  />
                </div>

                {/* Live Chunk Monitor */}
                <div className="rounded bg-bg-elevated border border-border-subtle p-3.5 flex flex-col justify-between gap-3">
                  {activeTransfer ? (
                    <>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-medium text-text-primary truncate">
                            <span className="font-mono text-accent-focus-text">{activeTransfer.filename}</span>
                          </div>
                          <div className="text-[11px] font-mono tabular-nums text-text-muted mt-0.5 flex flex-wrap items-center gap-2">
                            <span>
                              {formatBytes(activeTransfer.uploadedBytes)} / {formatBytes(activeTransfer.totalBytes)}
                            </span>
                            <span>·</span>
                            <span>
                              Parts: {uploadedChunkCount}/{activeTransfer.totalChunks}
                            </span>
                            <span>·</span>
                            <span className="capitalize text-accent-focus-text">{activeTransfer.status}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {activeTransfer.status === 'uploading' && (
                            <button
                              onClick={pauseChunkedUpload}
                              title="Pause upload"
                              className="h-6 px-2 rounded border border-border-subtle bg-bg-surface hover:bg-bg-elevated-hover text-[10.5px] text-text-primary flex items-center gap-1 cursor-pointer"
                            >
                              <Pause className="w-3 h-3" /> Pause
                            </button>
                          )}
                          {activeTransfer.status === 'paused' && (
                            <button
                              onClick={() => void resumeChunkedUpload()}
                              title="Resume upload"
                              className="h-6 px-2 rounded border border-accent-focus/40 bg-accent-focus/12 hover:bg-accent-focus/20 text-[10.5px] text-accent-focus-text flex items-center gap-1 cursor-pointer"
                            >
                              <Play className="w-3 h-3" /> Resume
                            </button>
                          )}
                          {(activeTransfer.status === 'uploading' || activeTransfer.status === 'paused' || activeTransfer.status === 'error') && (
                            <button
                              onClick={() => void abortChunkedUpload()}
                              title="Abort & cleanup parts"
                              className="h-6 px-2 rounded border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-[10.5px] text-rose-600 dark:text-rose-300 flex items-center gap-1 cursor-pointer"
                            >
                              <Square className="w-2.5 h-2.5" /> Abort
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div className="h-2 rounded-full bg-bg-base overflow-hidden">
                          <div
                            className="h-full bg-accent-focus transition-all duration-150"
                            style={{ width: `${transferPct}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-[10.5px] font-mono tabular-nums text-text-muted">
                          <span>Throughput: {activeTransfer.speedMbps.toFixed(2)} MB/s</span>
                          <span>{transferPct}%</span>
                          <span>
                            {activeTransfer.status === 'completed'
                              ? 'Assembled & verified'
                              : activeTransfer.status === 'aborted'
                                ? 'Aborted'
                                : `ETA ${activeTransfer.etaSeconds}s`}
                          </span>
                        </div>
                      </div>

                      {/* Per-Chunk SHA-256 Telemetry Grid */}
                      <div className="space-y-1 pt-1 border-t border-border-subtle">
                        <div className="text-[10px] font-mono text-text-muted flex items-center justify-between">
                          <span>Per-Part Status Grid (hover chunk for SHA-256 &amp; latency)</span>
                          <span>{Math.round(activeTransfer.chunkSize / 1024)} KB/part</span>
                        </div>
                        <div className="flex flex-wrap gap-1 max-h-16 overflow-y-auto">
                          {Array.from({ length: activeTransfer.totalChunks }, (_, idx) => {
                            const partNum = idx + 1;
                            const c = activeTransfer.chunks[partNum];
                            const st = c?.status ?? 'pending';
                            const cls =
                              st === 'uploaded'
                                ? 'bg-emerald-500 border-emerald-400'
                                : st === 'uploading'
                                  ? 'bg-accent-focus border-lime-200 animate-pulse'
                                  : st === 'error'
                                    ? 'bg-rose-500 border-rose-400'
                                    : 'bg-bg-surface border-border-strong';
                            const title =
                              st === 'uploaded' && c
                                ? `Part #${partNum} · ${c.throughputMbps} MB/s · ${c.durationMs}ms · sha256=${c.sha256?.slice(0, 12)}...`
                                : `Part #${partNum} · ${st}`;
                            return (
                              <span
                                key={partNum}
                                title={title}
                                className={`w-3.5 h-3.5 rounded-[2px] border text-[8px] font-mono flex items-center justify-center ${cls}`}
                              />
                            );
                          })}
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="flex-1 flex flex-col items-center justify-center text-center gap-2 py-3">
                      <Upload className="w-5 h-5 text-text-muted" />
                      <div className="text-[12px] text-text-muted">
                        Drop a GeoTIFF scene to start monitored chunked multipart upload to RustFS, or browse Sentinel-2 / OpenAerialMap datasets.
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Recent Persisted Multipart Sessions */}
              {uploadHistory.length > 0 && (
                <div className="pt-2 border-t border-border-subtle">
                  <div className="text-[11px] font-medium text-text-muted mb-1.5">
                    Recent Multipart Sessions ({uploadHistory.length})
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {uploadHistory.slice(0, 4).map((u) => {
                      const doneParts = Object.values(u.chunks || {}).filter((c) => c.status === 'uploaded').length;
                      return (
                        <div
                          key={u.id}
                          className="px-2.5 py-1.5 rounded bg-bg-elevated border border-border-subtle flex items-center justify-between gap-2 text-[11px] font-mono"
                        >
                          <span className="text-text-primary truncate">{u.filename}</span>
                          <span className="text-text-muted shrink-0">
                            {doneParts}/{u.totalChunks}p · {formatBytes(u.totalBytes)} ·{' '}
                            <span className={u.status === 'completed' ? 'text-emerald-600 dark:text-emerald-400' : 'text-accent-focus-text'}>
                              {u.status}
                            </span>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>

            {/* Active Scene Catalog */}
            <section className="rounded-md bg-bg-surface border border-border-subtle p-4 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2">
                  <h2 className="text-[14px] font-semibold text-text-primary">Active Scene Catalog</h2>
                  <span className="text-[11px] font-mono tabular-nums text-text-muted">
                    {filteredScenes.length} scenes
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-text-muted absolute left-2 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search scenes..."
                      className="h-7 w-40 pl-7 pr-2 rounded bg-bg-elevated border border-border-subtle text-[11.5px] text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-focus"
                    />
                  </div>
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as 'date' | 'name' | 'size')}
                    aria-label="Sort scenes"
                    className="h-7 px-2 rounded bg-bg-elevated border border-border-subtle text-[11px] text-text-primary focus:outline-none focus:border-accent-focus"
                  >
                    <option value="date">Sort: Date</option>
                    <option value="name">Sort: Name</option>
                    <option value="size">Sort: Size</option>
                  </select>
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as 'all' | 'ready' | 'processing')}
                    aria-label="Filter status"
                    className="h-7 px-2 rounded bg-bg-elevated border border-border-subtle text-[11px] text-text-primary focus:outline-none focus:border-accent-focus"
                  >
                    <option value="all">Status: All</option>
                    <option value="ready">Ready</option>
                    <option value="processing">Converting</option>
                  </select>
                  <select
                    value={crsFilter}
                    onChange={(e) => setCrsFilter(e.target.value)}
                    aria-label="Filter CRS"
                    className="h-7 px-2 rounded bg-bg-elevated border border-border-subtle text-[11px] font-mono text-text-primary focus:outline-none focus:border-accent-focus"
                  >
                    <option value="all">CRS: All</option>
                    {uniqueCrs.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-3">
                {filteredScenes.map((scene) => {
                  const isReady = scene.status === 'ready';
                  const detCount = detections.filter((d) => d.sceneId === scene.id).length;
                  return (
                    <article
                      key={scene.id}
                      className="rounded border border-border-subtle bg-bg-elevated p-3.5 hover:border-border-strong transition-colors space-y-3"
                    >
                      <div className="grid grid-cols-1 md:grid-cols-[120px_1fr] gap-3.5 items-start">
                        <div className="rounded overflow-hidden border border-border-subtle aspect-[4/3] bg-bg-base">
                          <SceneThumbBox scene={scene} />
                        </div>

                        <div className="min-w-0 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="text-[13px] font-semibold font-mono text-text-primary truncate">
                              {scene.name}
                            </h3>
                            <button
                              onClick={() => {
                                void removeScene(scene.id).then(() =>
                                  showToast(`Deleted ${scene.name} from catalog & storage.`, 'info')
                                );
                              }}
                              title="Delete scene"
                              className="p-1 rounded text-text-muted hover:text-rose-500 hover:bg-rose-500/10 shrink-0 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                            {isReady ? (
                              <span className="inline-flex items-center gap-1 text-accent-focus-text font-medium">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Ready
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-accent-focus-text font-medium font-mono tabular-nums">
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                {scene.status}
                              </span>
                            )}
                            <span className="text-border-strong" aria-hidden="true">·</span>
                            <span className="text-text-muted">{scene.sensorType}</span>
                            <span className="text-border-strong" aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums text-text-muted">{scene.acquisitionDate}</span>
                            <span className="text-border-strong" aria-hidden="true">·</span>
                            <span className="font-mono text-accent-focus-text">{detCount} features</span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-text-primary pt-0.5">
                            <span>CRS: {scene.epsgCode}</span>
                            <span className="text-border-strong" aria-hidden="true">|</span>
                            <span>GSD: {formatGsd(scene.gsdCm)}</span>
                            <span className="text-border-strong" aria-hidden="true">|</span>
                            <span>Size: {formatBytes(scene.sizeBytes)}</span>
                            {scene.sha256 && (
                              <>
                                <span className="text-border-strong" aria-hidden="true">|</span>
                                <span title={scene.sha256}>SHA: {scene.sha256.slice(0, 10)}</span>
                              </>
                            )}
                          </div>

                          <div className="text-[10.5px] font-mono text-text-muted truncate">
                            {scene.locationLabel} · {scene.bands.length} bands · {scene.sourceProvider}
                          </div>
                        </div>
                      </div>

                      <div className="pt-2.5 border-t border-border-subtle flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[10.5px] font-mono text-text-muted truncate max-w-[260px]">
                          {scene.storageKey}
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => void handleDownloadScene(scene)}
                            className="h-7 px-2.5 rounded bg-bg-surface hover:bg-bg-elevated-hover border border-border-subtle text-text-primary text-[11.5px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                          >
                            <Download className="w-3 h-3 text-accent-focus" />
                            <span>Download</span>
                          </button>
                          <button
                            onClick={() => handleViewOnMap(scene)}
                            className="h-7 px-3 rounded bg-accent-focus/12 hover:bg-accent-focus/20 border border-accent-focus/40 text-accent-focus-text text-[11.5px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>View on Map</span>
                          </button>
                          <button
                            onClick={() => handleUseInWorkflow(scene)}
                            className="h-7 px-3 rounded bg-bg-surface hover:bg-bg-elevated-hover border border-border-subtle text-text-primary text-[11.5px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                          >
                            <GitBranch className="w-3 h-3 text-text-muted" />
                            <span>Use in Workflow</span>
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}

                {filteredScenes.length === 0 && (
                  <div className="py-10 px-4 text-center rounded border border-dashed border-border-subtle space-y-2.5">
                    <p className="text-[12.5px] text-text-muted">
                      No real geospatial scenes loaded yet.
                    </p>
                    <button
                      onClick={() => setGisHubOpen(true)}
                      className="h-8 px-3.5 mx-auto rounded bg-accent-primary hover:bg-accent-primary-hover text-accent-primary-fg text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Globe2 className="w-3.5 h-3.5" />
                      <span>Browse Sentinel-2 &amp; OpenAerialMap Catalog</span>
                    </button>
                  </div>
                )}
              </div>
            </section>
          </div>
        )}

        {/* RIGHT SECTION: Model Registry & Real Server Telemetry */}
        {(subTab === 'split' || subTab === 'models') && (
          <div className="space-y-4 min-w-0">
            {/* Model Registry */}
            <section className="rounded-md bg-bg-surface border border-border-subtle p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[14px] font-semibold text-text-primary">Model Weights Registry</h2>
                <button
                  onClick={() => setRegisterOpen(true)}
                  className="h-7 px-2.5 rounded bg-accent-primary hover:bg-accent-primary-hover text-accent-primary-fg text-[11.5px] font-semibold flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Upload / Register Model</span>
                </button>
              </div>

              <div className="space-y-2.5">
                {models.map((m) => {
                  const isEditing = editingModelId === m.id;
                  return (
                    <div
                      key={m.id}
                      className="rounded border border-border-subtle bg-bg-elevated p-3 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[13px] font-semibold text-text-primary">{m.name}</span>
                            <span className="text-[11px] font-mono text-text-muted">({m.filename})</span>
                          </div>
                          <div className="text-[11px] text-text-muted mt-0.5">
                            {m.targetClasses.length} classes: {m.targetClasses.join(', ')}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            onClick={() => setEditingModelId(isEditing ? null : m.id)}
                            title="Configure SAHI tiling"
                            className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-elevated-hover cursor-pointer"
                          >
                            <Settings2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => void toggleModelActive(m.id)}
                            role="switch"
                            aria-checked={m.active}
                            aria-label={`Toggle ${m.name}`}
                            className={`w-9 h-5 rounded-full transition-colors relative cursor-pointer ${
                              m.active ? 'bg-accent-focus' : 'bg-border-strong'
                            }`}
                          >
                            <span
                              className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform shadow-xs ${
                                m.active ? 'translate-x-4 left-0.5' : 'left-0.5'
                              }`}
                            />
                          </button>
                          <button
                            onClick={() => void deleteModel(m.id)}
                            title="Delete model"
                            className="p-1 rounded text-text-muted hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums text-text-primary">
                        <span className={m.active ? 'text-accent-focus-text font-medium' : 'text-text-muted'}>
                          {m.active ? 'Active' : 'Standby'}
                        </span>
                        <span className="text-border-strong" aria-hidden="true">·</span>
                        <span>{m.runtime}</span>
                        {m.sizeMb > 0 && (
                          <>
                            <span className="text-border-strong" aria-hidden="true">·</span>
                            <span>{m.sizeMb} MB</span>
                          </>
                        )}
                        {m.mAP50 !== null && (
                          <>
                            <span className="text-border-strong" aria-hidden="true">·</span>
                            <span className="text-accent-focus-text">mAP50: {m.mAP50.toFixed(1)}%</span>
                          </>
                        )}
                        {m.sha256 && (
                          <>
                            <span className="text-border-strong" aria-hidden="true">·</span>
                            <span className="text-text-muted">sha:{m.sha256.slice(0, 8)}</span>
                          </>
                        )}
                      </div>

                      {isEditing && (
                        <div className="pt-2 border-t border-border-subtle grid grid-cols-2 gap-2.5 text-[11px]">
                          <label className="space-y-1">
                            <span className="text-text-muted block">SAHI Tile Size (px)</span>
                            <select
                              value={m.sahiTileSize}
                              onChange={(e) => void updateModelConfig(m.id, { sahiTileSize: Number(e.target.value) })}
                              className="w-full h-7 px-2 rounded bg-bg-surface border border-border-subtle font-mono text-text-primary"
                            >
                              <option value={512}>512 px</option>
                              <option value={640}>640 px</option>
                              <option value={1024}>1024 px</option>
                            </select>
                          </label>
                          <label className="space-y-1">
                            <span className="text-text-muted block">Overlap (%)</span>
                            <input
                              type="number"
                              min={0}
                              max={50}
                              value={m.sahiOverlap}
                              onChange={(e) => void updateModelConfig(m.id, { sahiOverlap: Number(e.target.value) })}
                              className="w-full h-7 px-2 rounded bg-bg-surface border border-border-subtle font-mono text-text-primary"
                            />
                          </label>
                        </div>
                      )}
                    </div>
                  );
                })}

                {models.length === 0 && (
                  <div className="py-6 px-3 text-center rounded border border-dashed border-border-subtle text-[12px] text-text-muted">
                    No ONNX / TensorRT weights uploaded yet. Click <strong>Upload / Register Model</strong> to store weights in RustFS.
                  </div>
                )}
              </div>
            </section>

            {/* Real Host OS, PostgreSQL & RustFS Infrastructure Telemetry */}
            <section className="rounded-md bg-bg-surface border border-border-subtle p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-[14px] font-semibold text-text-primary">
                  Server Infrastructure &amp; Storage Telemetry
                </h2>
                <span className="text-[11px] font-mono text-accent-focus-text">
                  {telemetry?.server.hostname ?? 'Connecting...'}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* Database & Object Storage Health */}
                <div className="rounded border border-border-subtle bg-bg-elevated p-3.5 space-y-2.5 text-[11.5px]">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 font-medium text-text-primary">
                      <Database className="w-3.5 h-3.5 text-accent-focus" />
                      PostgreSQL Persistence
                    </span>
                    <span className={telemetry?.db.connected ? 'text-accent-focus-text font-mono' : 'text-text-muted font-mono'}>
                      {telemetry?.db.connected ? 'Connected' : telemetry?.db.configured ? 'Error' : 'Local Fallback'}
                    </span>
                  </div>
                  <div className="text-[10.5px] font-mono text-text-muted truncate">
                    {telemetry?.db.connected
                      ? `${telemetry.db.host} / ${telemetry.db.database}`
                      : 'Set DB_HOST, DB_USER, DB_NAME in env'}
                  </div>

                  <div className="pt-2 border-t border-border-subtle flex items-center justify-between">
                    <span className="flex items-center gap-1.5 font-medium text-text-primary">
                      <HardDrive className="w-3.5 h-3.5 text-accent-focus" />
                      RustFS S3 Storage
                    </span>
                    <span className={telemetry?.rustfs.connected ? 'text-accent-focus-text font-mono' : 'text-text-muted font-mono'}>
                      {telemetry?.rustfs.connected ? 'Connected' : telemetry?.rustfs.configured ? 'Error' : 'Local Staging'}
                    </span>
                  </div>
                  <div className="text-[10.5px] font-mono text-text-muted truncate">
                    Bucket: {telemetry?.rustfs.bucket ?? 'webgis-datasets'}
                  </div>

                  <div className="pt-2 border-t border-border-subtle flex items-center justify-between">
                    <span className="flex items-center gap-1.5 font-medium text-text-primary">
                      <Server className="w-3.5 h-3.5 text-text-muted" />
                      External GPU Worker
                    </span>
                    <span className="font-mono text-text-muted">
                      {telemetry?.gpuWorkerUrl ? 'Configured' : 'WebGL2 Local'}
                    </span>
                  </div>
                </div>

                {/* Live Server CPU & Memory Sparklines */}
                <div className="rounded border border-border-subtle bg-bg-elevated p-3.5 flex flex-col justify-between gap-2.5">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-text-primary font-medium flex items-center gap-1.5">
                        <Cpu className="w-3 h-3 text-accent-focus" />
                        Host CPU ({telemetry?.server.cpuCount ?? 0} cores)
                      </span>
                      <span className="font-mono tabular-nums text-accent-focus-text font-medium">{cpuPct}%</span>
                    </div>
                    <SparklineSvg data={cpuHistory} maxVal={100} stroke="#D4FC34" fillId="cpuFill" />
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-text-primary font-medium">
                        Host Memory ({telemetry?.server.usedMemMb ?? 0}/{telemetry?.server.totalMemMb ?? 0} MB)
                      </span>
                      <span className="font-mono tabular-nums text-contrast-white font-medium">{memPct}%</span>
                    </div>
                    <SparklineSvg data={memHistory} maxVal={100} stroke="var(--contrast-white)" fillId="memFill" />
                  </div>
                </div>
              </div>
            </section>

            {/* Background Tasks Table */}
            <section className="rounded-md bg-bg-surface border border-border-subtle overflow-hidden">
              <div className="px-4 py-2.5 border-b border-border-subtle flex items-center justify-between">
                <h2 className="text-[13px] font-semibold text-text-primary">Task &amp; Transfer History</h2>
                <button
                  onClick={() => void clearCompletedJobs()}
                  className="text-[11px] text-text-muted hover:text-text-primary cursor-pointer"
                >
                  Clear completed
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-[11.5px]">
                  <thead className="bg-bg-base text-text-muted border-b border-border-subtle">
                    <tr>
                      <th className="py-2 px-3 font-medium">Task</th>
                      <th className="py-2 px-3 font-medium">Engine</th>
                      <th className="py-2 px-3 font-medium">Status</th>
                      <th className="py-2 px-3 font-medium text-right">Progress</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle">
                    {jobs.map((job) => (
                      <tr key={job.id} className="hover:bg-bg-elevated">
                        <td className="py-2 px-3">
                          <div className="font-medium text-text-primary truncate max-w-[190px]">{job.name}</div>
                          <div className="text-[10px] font-mono text-text-muted truncate max-w-[190px]">
                            {job.code} · {job.detail}
                          </div>
                        </td>
                        <td className="py-2 px-3 font-mono text-[10.5px] text-text-muted whitespace-nowrap">
                          {job.worker}
                        </td>
                        <td className="py-2 px-3 capitalize text-[11px] font-medium whitespace-nowrap">
                          <span
                            className={
                              job.status === 'running'
                                ? 'text-accent-focus-text'
                                : job.status === 'completed'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : job.status === 'failed'
                                    ? 'text-rose-500'
                                    : 'text-text-muted'
                            }
                          >
                            {job.status}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-text-primary">
                          {job.progress}%
                        </td>
                      </tr>
                    ))}
                    {jobs.length === 0 && (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-text-muted">
                          No jobs recorded yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}
      </div>

      {/* Upload / Register Model Modal */}
      {registerOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => setRegisterOpen(false)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleRegisterModelSubmit}
            className="w-full max-w-md rounded-md bg-bg-surface border border-border-subtle shadow-2xl overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-border-subtle bg-bg-base flex items-center justify-between">
              <h3 className="text-[13.5px] font-semibold text-text-primary">Upload / Register ONNX Model</h3>
              <button
                type="button"
                onClick={() => setRegisterOpen(false)}
                className="text-text-muted hover:text-text-primary cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-[12px]">
              <label className="block space-y-1">
                <span className="text-text-muted">Display Name</span>
                <input
                  required
                  value={newModelName}
                  onChange={(e) => setNewModelName(e.target.value)}
                  placeholder="e.g. YOLOv11-OBB Maritime"
                  className="w-full h-8 px-2.5 rounded bg-bg-elevated border border-border-subtle text-text-primary focus:outline-none focus:border-accent-focus"
                />
              </label>

              <div className="space-y-1">
                <span className="text-text-muted block">Model Weights File (.onnx / .pt / .engine)</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => modelFileInputRef.current?.click()}
                    className="h-8 px-3 rounded border border-border-subtle bg-bg-elevated hover:border-accent-focus text-text-primary text-[11.5px] flex items-center gap-1.5 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5 text-accent-focus" />
                    <span>{newModelBinaryFile ? newModelBinaryFile.name : 'Choose Weights File (Chunked RustFS)'}</span>
                  </button>
                  {newModelBinaryFile && (
                    <button
                      type="button"
                      onClick={() => setNewModelBinaryFile(null)}
                      className="text-text-muted hover:text-rose-500 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <input
                    ref={modelFileInputRef}
                    type="file"
                    accept=".onnx,.pt,.engine,.safetensors"
                    onChange={(e) => {
                      const f = e.target.files?.[0] ?? null;
                      setNewModelBinaryFile(f);
                      if (f && !newModelFile) setNewModelFile(f.name);
                    }}
                    className="hidden"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-text-muted">Weights Filename</span>
                  <input
                    value={newModelFile}
                    onChange={(e) => setNewModelFile(e.target.value)}
                    placeholder="yolov11s-obb.onnx"
                    className="w-full h-8 px-2.5 rounded bg-bg-elevated border border-border-subtle font-mono text-[11.5px] text-text-primary focus:outline-none focus:border-accent-focus"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-text-muted">Runtime Engine</span>
                  <select
                    value={newModelRuntime}
                    onChange={(e) => setNewModelRuntime(e.target.value as ModelAsset['runtime'])}
                    className="w-full h-8 px-2 rounded bg-bg-elevated border border-border-subtle text-text-primary focus:outline-none focus:border-accent-focus"
                  >
                    <option value="ONNX Runtime">ONNX Runtime</option>
                    <option value="TensorRT FP16">TensorRT FP16</option>
                    <option value="WebGPU Fallback">WebGPU Fallback</option>
                  </select>
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-text-muted">Target Classes (comma separated)</span>
                <input
                  value={newModelClasses}
                  onChange={(e) => setNewModelClasses(e.target.value)}
                  className="w-full h-8 px-2.5 rounded bg-bg-elevated border border-border-subtle text-text-primary focus:outline-none focus:border-accent-focus"
                />
              </label>
            </div>
            <div className="px-4 py-3 border-t border-border-subtle bg-bg-base flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setRegisterOpen(false)}
                className="h-8 px-3 rounded border border-border-subtle text-[12px] text-text-primary hover:bg-bg-elevated cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={registeringModel}
                className="h-8 px-3.5 rounded bg-accent-primary hover:bg-accent-primary-hover disabled:opacity-60 text-accent-primary-fg text-[12px] font-semibold cursor-pointer flex items-center gap-1.5"
              >
                {registeringModel && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{newModelBinaryFile ? 'Upload & Register' : 'Save Metadata'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
