import React, { useEffect, useMemo, useState } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  CheckCircle2,
  Compass,
  Crop,
  Database,
  Download,
  ExternalLink,
  Filter,
  Grid2x2,
  Image as ImageIcon,
  Layers,
  Loader2,
  ScanLine,
  SlidersHorizontal,
  Sparkles,
  SplitSquareVertical,
  Trash2,
} from 'lucide-react';
import {
  getCachedSceneRaster,
  loadSceneRaster,
  type LoadedSceneRaster,
} from '../../engine/realRasterEngine';
import { exportFeaturesAsGeoJSON } from '../../services/hybridAdapter';
import { useConnectionStore } from '../../stores/useConnectionStore';
import { useMapStore } from '../../stores/useMapStore';
import { useResourceStore } from '../../stores/useResourceStore';
import { useWorkflowStore, type GisFlowNode } from '../../stores/useWorkflowStore';
import { PORT_COLORS, PORT_LABELS, type WorkflowNodeKind } from '../../types/geospatial';

function nodeIcon(kind: WorkflowNodeKind): React.ReactNode {
  const cls = 'w-3.5 h-3.5 shrink-0';
  switch (kind) {
    case 'scene_ingest':
      return <ImageIcon className={`${cls} text-blue-500`} />;
    case 'aoi_clip':
      return <Crop className={`${cls} text-blue-500`} />;
    case 'clahe_enhance':
      return <SlidersHorizontal className={`${cls} text-purple-500`} />;
    case 'ndvi_calc':
      return <Sparkles className={`${cls} text-purple-500`} />;
    case 'band_split':
      return <SplitSquareVertical className={`${cls} text-purple-500`} />;
    case 'yolov11_obb':
      return <Grid2x2 className={`${cls} text-emerald-500`} />;
    case 'sam2_seg':
      return <ScanLine className={`${cls} text-emerald-500`} />;
    case 'nms_post':
      return <Compass className={`${cls} text-accent-focus-text`} />;
    case 'affine_proj':
      return <Compass className={`${cls} text-accent-focus-text`} />;
    case 'conf_area_filter':
      return <Filter className={`${cls} text-accent-focus-text`} />;
    case 'visual_render':
      return <Layers className={`${cls} text-accent-focus`} />;
    case 'postgis_sink':
      return <Database className={`${cls} text-accent-focus`} />;
  }
}

export const GisCustomNode: React.FC<NodeProps<GisFlowNode>> = ({ id, data, selected }) => {
  const updateNodeParam = useWorkflowStore((s) => s.updateNodeParam);
  const removeNode = useWorkflowStore((s) => s.removeNode);
  const allNodes = useWorkflowStore((s) => s.nodes);
  const scenes = useResourceStore((s) => s.scenes);
  const models = useResourceStore((s) => s.models);
  const rois = useMapStore((s) => s.rois);
  const detections = useMapStore((s) => s.detections);
  const setActiveSceneId = useMapStore((s) => s.setActiveSceneId);
  const setActiveRoute = useConnectionStore((s) => s.setActiveRoute);
  const showToast = useConnectionStore((s) => s.showToast);

  const ingestNode = allNodes.find((n) => n.data.kind === 'scene_ingest');
  const activeSceneId =
    (data.kind === 'scene_ingest'
      ? String(data.params.sceneId ?? '')
      : String(ingestNode?.data.params.sceneId ?? '')) ||
    scenes[0]?.id ||
    '';

  const activeScene = useMemo(
    () => scenes.find((s) => s.id === activeSceneId) ?? scenes[0] ?? null,
    [scenes, activeSceneId]
  );

  const needsRasterPreview =
    data.kind === 'scene_ingest' || data.kind === 'yolov11_obb' || data.kind === 'sam2_seg';

  const [raster, setRaster] = useState<LoadedSceneRaster | null>(() =>
    activeScene && needsRasterPreview ? getCachedSceneRaster(activeScene.id) : null
  );

  useEffect(() => {
    let cancelled = false;
    if (!activeScene || !needsRasterPreview) {
      setRaster(null);
      return;
    }
    const cached = getCachedSceneRaster(activeScene.id);
    if (cached) {
      setRaster(cached);
      return;
    }
    loadSceneRaster(activeScene)
      .then((loaded) => {
        if (!cancelled) setRaster(loaded);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeScene, needsRasterPreview]);

  const executorStyle =
    data.executor === 'WebGL'
      ? 'bg-accent-focus/12 text-accent-focus-text border-accent-focus/30'
      : data.executor === 'GPU Server'
        ? 'bg-accent-primary/15 text-accent-focus-text border-accent-primary/35'
        : 'bg-bg-elevated text-text-muted border-border-subtle';

  const borderClass =
    data.status === 'running'
      ? 'border-accent-focus shadow-[0_0_0_2px_rgba(212,252,52,0.28)]'
      : selected
        ? 'border-accent-focus shadow-[0_0_0_1px_rgba(212,252,52,0.45)]'
        : data.status === 'completed'
          ? 'border-emerald-500/60'
          : 'border-border-subtle hover:border-border-strong';

  const cardWidth =
    data.kind === 'yolov11_obb'
      ? 'w-[244px]'
      : data.kind === 'sam2_seg'
        ? 'w-[230px]'
        : data.kind === 'scene_ingest'
          ? 'w-[208px]'
          : 'w-[214px]';

  const sceneRois = activeScene ? rois.filter((r) => r.sceneId === activeScene.id) : [];

  return (
    <div
      className={`${cardWidth} rounded-md bg-bg-surface border ${borderClass} text-text-primary shadow-sm transition-colors relative group`}
    >
      {data.inputType && (
        <Handle
          type="target"
          position={Position.Left}
          id={`in-${data.inputType}`}
          title={`Input: ${PORT_LABELS[data.inputType]} (${data.inputType})`}
          style={{
            width: 11,
            height: 11,
            background: PORT_COLORS[data.inputType],
            border: '2px solid var(--bg-base)',
            left: -6,
          }}
        />
      )}

      {data.outputType && (
        <Handle
          type="source"
          position={Position.Right}
          id={`out-${data.outputType}`}
          title={`Output: ${PORT_LABELS[data.outputType]} (${data.outputType})`}
          style={{
            width: 11,
            height: 11,
            background: PORT_COLORS[data.outputType],
            border: '2px solid var(--bg-base)',
            right: -6,
          }}
        />
      )}

      <div className="px-3 pt-2.5 pb-2 flex items-start justify-between gap-2 border-b border-border-subtle">
        <div className="flex items-start gap-2 min-w-0">
          <span className="mt-0.5">{nodeIcon(data.kind)}</span>
          <span className="text-[12px] font-semibold leading-tight text-text-primary">
            {data.label}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {data.status === 'running' && <Loader2 className="w-3.5 h-3.5 text-accent-focus animate-spin" />}
          {data.status === 'completed' && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />}
          <button
            onClick={(e) => {
              e.stopPropagation();
              removeNode(id);
            }}
            title="Remove node"
            className="nodrag nopan opacity-0 group-hover:opacity-100 p-0.5 rounded text-text-muted hover:text-rose-500 hover:bg-bg-elevated transition-opacity cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>

      <div className="p-2.5 space-y-2 text-[11px]">
        {data.kind === 'scene_ingest' && (
          <>
            {raster && activeScene && (
              <div className="rounded overflow-hidden border border-border-subtle aspect-[16/10] bg-bg-elevated">
                <img
                  src={raster.thumbnailUrl}
                  alt={activeScene.name}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
            )}
            <select
              value={String(data.params.sceneId || scenes[0]?.id || '')}
              onChange={(e) => updateNodeParam(id, 'sceneId', e.target.value)}
              className="nodrag nopan w-full h-6 px-1.5 rounded bg-bg-elevated border border-border-subtle text-[10.5px] font-mono text-text-primary focus:outline-none focus:border-accent-focus"
            >
              {scenes.length === 0 && <option value="">No scenes (import/upload)</option>}
              {scenes.map((sc) => (
                <option key={sc.id} value={sc.id}>
                  {sc.name}
                </option>
              ))}
            </select>
          </>
        )}

        {data.kind === 'aoi_clip' && (
          <div className="space-y-1.5">
            <select
              value={String(data.params.roiId || sceneRois[0]?.id || '')}
              onChange={(e) => updateNodeParam(id, 'roiId', e.target.value)}
              className="nodrag nopan w-full h-6 px-1.5 rounded bg-bg-elevated border border-border-subtle text-[10.5px] text-text-primary focus:outline-none focus:border-accent-focus"
            >
              {sceneRois.length === 0 && <option value="">Entire Scene Footprint</option>}
              {sceneRois.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            <div className="flex items-center justify-between text-[10.5px] font-mono text-text-muted">
              <span className="px-1.5 py-0.5 rounded bg-bg-elevated border border-border-subtle text-text-primary">
                {String(data.params.epsg ?? 'EPSG:4326')}
              </span>
              <span className={`px-1.5 py-0.5 rounded border text-[10px] ${executorStyle}`}>{data.executor}</span>
            </div>
          </div>
        )}

        {data.kind === 'clahe_enhance' && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-text-muted">
              <span>Clip Limit</span>
              <span className="font-mono tabular-nums font-semibold text-text-primary">
                {Number(data.params.clipLimit ?? 2.0).toFixed(1)}
              </span>
            </div>
            <input
              type="range"
              min={0.5}
              max={5.0}
              step={0.1}
              value={Number(data.params.clipLimit ?? 2.0)}
              onChange={(e) => updateNodeParam(id, 'clipLimit', Number(e.target.value))}
              style={{
                '--slider-progress': `${((Number(data.params.clipLimit ?? 2.0) - 0.5) / 4.5) * 100}%`,
              } as React.CSSProperties}
              className="nodrag nopan gis-slider w-full"
            />
            <div className="flex items-center justify-between pt-0.5">
              <span className="text-[10px] font-mono text-text-muted">
                {data.executionMs ? `${data.executionMs} ms` : 'Grid 8×8'}
              </span>
              <span className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${executorStyle}`}>
                {data.executor}
              </span>
            </div>
          </div>
        )}

        {data.kind === 'ndvi_calc' && (
          <div className="space-y-2">
            <input
              type="text"
              value={String(data.params.formula ?? '(B8-B4)/(B8+B4)')}
              onChange={(e) => updateNodeParam(id, 'formula', e.target.value)}
              aria-label="Spectral band formula"
              className="nodrag nopan w-full h-7 px-2 rounded bg-bg-elevated border border-border-subtle font-mono text-[11px] text-accent-focus-text focus:outline-none focus:border-accent-focus"
            />
            <div className="flex items-center justify-between gap-1">
              <div className="flex items-center gap-1">
                {['(B8-B4)/(B8+B4)', '(B3-B8)/(B3+B8)'].map((preset) => (
                  <button
                    key={preset}
                    onClick={() => updateNodeParam(id, 'formula', preset)}
                    className="nodrag nopan px-1 py-0.5 rounded bg-bg-elevated border border-border-subtle text-[9.5px] font-mono text-text-muted hover:text-accent-focus-text cursor-pointer"
                  >
                    {preset.includes('B3') ? 'NDWI' : 'NDVI'}
                  </button>
                ))}
              </div>
              <span className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${executorStyle}`}>
                {data.executor}
              </span>
            </div>
          </div>
        )}

        {data.kind === 'band_split' && (
          <div className="space-y-2">
            <select
              value={String(data.params.band ?? 'B8 (NIR)')}
              onChange={(e) => updateNodeParam(id, 'band', e.target.value)}
              className="nodrag nopan w-full h-7 px-2 rounded bg-bg-elevated border border-border-subtle font-mono text-[10.5px] text-text-primary focus:outline-none focus:border-accent-focus"
            >
              <option value="B8 (NIR)">B8 (NIR) · False Color</option>
              <option value="B4 (Red)">B4 (Red)</option>
              <option value="B3 (Green)">B3 (Green)</option>
              <option value="B2 (Blue)">B2 (Blue)</option>
            </select>
            <div className="flex justify-end">
              <span className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${executorStyle}`}>
                {data.executor}
              </span>
            </div>
          </div>
        )}

        {data.kind === 'yolov11_obb' && (
          <div className="space-y-2">
            <select
              value={String(data.params.model ?? 'spectral-contrast-v1')}
              onChange={(e) => updateNodeParam(id, 'model', e.target.value)}
              className="nodrag nopan w-full h-7 px-2 rounded bg-bg-elevated border border-border-subtle font-mono text-[10.5px] text-text-primary focus:outline-none focus:border-accent-focus"
            >
              <option value="spectral-contrast-v1">Built-in: Spectral Contrast (WebGL)</option>
              {models.map((m) => (
                <option key={m.id} value={m.filename}>
                  Model: {m.filename}
                </option>
              ))}
            </select>
            <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-text-muted">
              <span>
                Tile: {Number(data.params.tileSize ?? 640)}px | Overlap: {Number(data.params.overlap ?? 20)}%
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-mono text-text-muted">
                {data.executionMs ? `${data.executionMs} ms` : 'Pixel scanner ready'}
              </span>
              <span className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${executorStyle}`}>
                {data.executor}
              </span>
            </div>
            {raster && (
              <div className="rounded overflow-hidden border border-border-subtle aspect-[16/10] bg-bg-elevated">
                <img
                  src={raster.ndviUrl}
                  alt="Spectral contrast analysis preview"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
            )}
          </div>
        )}

        {data.kind === 'sam2_seg' && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-text-muted">
              <span>NDVI/NDWI Thresh</span>
              <span className="font-mono tabular-nums font-semibold text-text-primary">
                {Number(data.params.maskThreshold ?? 0.24).toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min={0.08}
              max={0.65}
              step={0.02}
              value={Number(data.params.maskThreshold ?? 0.24)}
              onChange={(e) => updateNodeParam(id, 'maskThreshold', Number(e.target.value))}
              style={{
                '--slider-progress': `${((Number(data.params.maskThreshold ?? 0.24) - 0.08) / 0.57) * 100}%`,
              } as React.CSSProperties}
              className="nodrag nopan gis-slider w-full"
            />
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-mono text-text-muted">
                {data.executionMs ? `${data.executionMs} ms` : String(data.params.model ?? 'ndwi-ndvi-mask')}
              </span>
              <span className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${executorStyle}`}>
                {data.executor}
              </span>
            </div>
            {raster && (
              <div className="rounded overflow-hidden border border-border-subtle aspect-[16/10] bg-black">
                <img
                  src={raster.samMaskUrl}
                  alt="Land/water spectral segmentation mask"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
            )}
          </div>
        )}

        {data.kind === 'nms_post' && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-text-muted">
              <span>IoU Threshold</span>
              <span className="font-mono tabular-nums font-semibold text-text-primary">
                {Number(data.params.iou ?? 0.45).toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min={0.1}
              max={0.9}
              step={0.05}
              value={Number(data.params.iou ?? 0.45)}
              onChange={(e) => updateNodeParam(id, 'iou', Number(e.target.value))}
              style={{
                '--slider-progress': `${((Number(data.params.iou ?? 0.45) - 0.1) / 0.8) * 100}%`,
              } as React.CSSProperties}
              className="nodrag nopan gis-slider w-full"
            />
            <div className="flex items-center justify-between text-[10px] font-mono text-text-muted">
              <span>{data.executionMs ? `${data.executionMs} ms` : 'Turf IoU NMS'}</span>
              <span className={`px-1.5 py-0.5 rounded border ${executorStyle}`}>{data.executor}</span>
            </div>
          </div>
        )}

        {data.kind === 'affine_proj' && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-text-muted">Output</span>
              <select
                value={String(data.params.outputCrs ?? 'EPSG:4326')}
                onChange={(e) => updateNodeParam(id, 'outputCrs', e.target.value)}
                className="nodrag nopan h-6 px-1.5 rounded bg-bg-elevated border border-border-subtle font-mono text-[10.5px] text-text-primary focus:outline-none focus:border-accent-focus"
              >
                <option value="EPSG:4326">EPSG:4326</option>
                <option value="EPSG:3857">EPSG:3857</option>
              </select>
            </div>
          </div>
        )}

        {data.kind === 'conf_area_filter' && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-text-muted">
              <span>Conf &gt;</span>
              <span className="font-mono tabular-nums font-semibold text-text-primary">
                {Number(data.params.minConf ?? 0.65).toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min={0.1}
              max={0.95}
              step={0.01}
              value={Number(data.params.minConf ?? 0.65)}
              onChange={(e) => updateNodeParam(id, 'minConf', Number(e.target.value))}
              style={{
                '--slider-progress': `${((Number(data.params.minConf ?? 0.65) - 0.1) / 0.85) * 100}%`,
              } as React.CSSProperties}
              className="nodrag nopan gis-slider w-full"
            />
            <div className="flex items-center justify-between text-text-muted pt-0.5">
              <span>Min Area</span>
              <span className="font-mono tabular-nums font-semibold text-text-primary">
                {Number(data.params.minArea ?? 10)} sqm
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={400}
              step={5}
              value={Number(data.params.minArea ?? 10)}
              onChange={(e) => updateNodeParam(id, 'minArea', Number(e.target.value))}
              style={{
                '--slider-progress': `${(Number(data.params.minArea ?? 10) / 400) * 100}%`,
              } as React.CSSProperties}
              className="nodrag nopan gis-slider w-full"
            />
          </div>
        )}

        {data.kind === 'visual_render' && (
          <div className="space-y-2">
            <div className="text-[10.5px] font-mono text-text-muted truncate">
              Layer: {String(data.params.layerName ?? 'Vector & Detection Overlay')}
            </div>
            <button
              onClick={(e) => {
                e.stopPropagation();
                if (activeScene) setActiveSceneId(activeScene.id);
                setActiveRoute('map');
                showToast('Opened rendered layer in Interactive Map.', 'info');
              }}
              className="nodrag nopan w-full h-7 px-2 rounded bg-accent-focus/12 hover:bg-accent-focus/20 border border-accent-focus/40 text-accent-focus-text text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <ExternalLink className="w-3 h-3" />
              <span>View Layer on Map</span>
            </button>
          </div>
        )}

        {data.kind === 'postgis_sink' && (
          <div className="space-y-2">
            <div className="text-[10px] font-mono text-text-muted truncate">
              {String(data.params.table ?? 'public.detections')}
            </div>
            <button
              disabled={!activeScene}
              onClick={(e) => {
                e.stopPropagation();
                if (!activeScene) return;
                const sceneDet = detections.filter((d) => d.sceneId === activeScene.id);
                const visRois = rois.filter((r) => r.sceneId === activeScene.id && r.visible);
                exportFeaturesAsGeoJSON(sceneDet, activeScene.name, visRois);
              }}
              className="nodrag nopan w-full h-7 px-2 rounded bg-bg-elevated hover:bg-bg-elevated-hover disabled:opacity-40 border border-border-subtle text-text-primary text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Download className="w-3 h-3 text-accent-focus" />
              <span>Export GeoJSON</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
