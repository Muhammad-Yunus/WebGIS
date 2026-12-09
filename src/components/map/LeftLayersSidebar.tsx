import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  Eye,
  EyeOff,
  FolderUp,
  Globe2,
  GripVertical,
  Loader2,
  MapPinned,
  PenTool,
  Play,
  Trash2,
  X,
} from 'lucide-react';
import * as turf from '@turf/turf';
import { runPipelineOnActiveRoi } from '../../services/hybridAdapter';
import { useConnectionStore } from '../../stores/useConnectionStore';
import { useMapStore } from '../../stores/useMapStore';
import { useResourceStore } from '../../stores/useResourceStore';
import { useWorkflowStore } from '../../stores/useWorkflowStore';
import { CLASS_COLORS, formatGsd, type SceneAsset } from '../../types/geospatial';

interface LeftLayersSidebarProps {
  scene: SceneAsset | null;
  fetchingOsm: boolean;
  onFetchOsmVectors: () => void;
}

export const LeftLayersSidebar: React.FC<LeftLayersSidebarProps> = ({
  scene,
  fetchingOsm,
  onFetchOsmVectors,
}) => {
  const {
    leftSidebarOpen,
    setLeftSidebarOpen,
    focusSection,
    rois,
    activeRoiId,
    isDrawingRoi,
    draftRoiVertices,
    toggleRoiVisibility,
    setActiveRoiId,
    startDrawingRoi,
    finishDrawingRoi,
    cancelDrawingRoi,
    deleteRoi,
    clearRoisForScene,
    layers,
    toggleLayerVisibility,
    setLayerOpacity,
    reorderLayer,
    spectralFormula,
    selectedPipelineId,
    setSelectedPipelineId,
    isRunningMapPipeline,
    mapPipelineProgress,
    mapPipelineStage,
    requestFitBounds,
    setActiveSceneId,
  } = useMapStore();

  const scenes = useResourceStore((s) => s.scenes);
  const pipelines = useWorkflowStore((s) => s.pipelines);
  const setGisHubOpen = useConnectionStore((s) => s.setGisHubOpen);
  const setActiveRoute = useConnectionStore((s) => s.setActiveRoute);
  const showToast = useConnectionStore((s) => s.showToast);

  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);

  if (!leftSidebarOpen) return null;

  const sceneRois = scene ? rois.filter((r) => r.sceneId === scene.id) : [];

  const handleFocusRoi = (roiId: string) => {
    setActiveRoiId(roiId);
    const roi = sceneRois.find((r) => r.id === roiId);
    if (roi) {
      const bb = turf.bbox(turf.polygon(roi.geometry.coordinates)) as [number, number, number, number];
      requestFitBounds(bb);
    }
  };

  const handleFinishRoi = async () => {
    const created = await finishDrawingRoi();
    if (created) {
      showToast(`Created ${created.name} (${(created.areaSqm / 10000).toFixed(2)} ha).`, 'success');
    } else {
      showToast('Place at least 3 vertices to close an ROI polygon.', 'warn');
    }
  };

  const handleClearRois = async () => {
    if (!scene) return;
    await clearRoisForScene(scene.id);
    showToast('Hidden active ROI overlays for this scene.', 'info');
  };

  const formatAreaLabel = (sqm: number) =>
    sqm >= 10_000 ? `${(sqm / 10_000).toFixed(1)} ha` : `${sqm.toLocaleString()} sqm`;

  return (
    <aside className="w-[280px] shrink-0 h-full bg-bg-surface border-r border-border-subtle flex flex-col select-none z-20">
      {/* Sidebar Header */}
      <div className="h-10 px-3.5 border-b border-border-subtle flex items-center justify-between shrink-0">
        <h2 className="text-[13px] font-semibold text-text-primary tracking-tight">Layers &amp; ROIs</h2>
        <button
          onClick={() => setLeftSidebarOpen(false)}
          title="Collapse sidebar"
          className="w-6 h-6 rounded flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-colors cursor-pointer"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto divide-y divide-border-subtle">
        {/* Section 1: Inference Regions (ROI) */}
        <section className={`p-3.5 space-y-2.5 ${focusSection === 'roi' ? 'bg-accent-focus/[0.04]' : ''}`}>
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-text-muted">Inference Regions (ROI)</span>
            <span className="text-[11px] font-mono tabular-nums text-text-muted">
              {sceneRois.filter((r) => r.visible).length}/{sceneRois.length}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={isDrawingRoi ? cancelDrawingRoi : startDrawingRoi}
              disabled={!scene}
              className={`h-8 px-2.5 rounded border text-[12px] font-medium flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-40 cursor-pointer ${
                isDrawingRoi
                  ? 'bg-accent-focus/15 border-accent-focus text-accent-focus-text'
                  : 'bg-bg-elevated border-border-subtle text-text-primary hover:border-border-strong hover:bg-bg-elevated-hover'
              }`}
            >
              <PenTool className="w-3.5 h-3.5 shrink-0" />
              <span>{isDrawingRoi ? 'Drawing...' : 'Draw Polygon'}</span>
            </button>
            <button
              onClick={() => void handleClearRois()}
              disabled={!scene || sceneRois.length === 0}
              className="h-8 px-2.5 rounded border border-border-subtle bg-bg-elevated text-[12px] font-medium text-text-muted hover:text-rose-500 hover:border-rose-500/40 hover:bg-rose-500/10 disabled:opacity-40 flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              <span>Clear</span>
            </button>
          </div>

          {isDrawingRoi && (
            <div className="p-2.5 rounded bg-bg-elevated border border-accent-focus/45 space-y-2">
              <p className="text-[11px] text-text-primary leading-snug">
                Click on the map to add vertices ({draftRoiVertices.length} placed). Close with 3+ points.
              </p>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => void handleFinishRoi()}
                  disabled={draftRoiVertices.length < 3}
                  className="flex-1 h-7 rounded bg-accent-primary hover:bg-accent-primary-hover text-accent-primary-fg text-[11px] font-semibold flex items-center justify-center gap-1 disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <Check className="w-3 h-3" />
                  Finish ROI
                </button>
                <button
                  onClick={cancelDrawingRoi}
                  className="h-7 px-2 rounded border border-border-subtle bg-bg-surface text-text-muted hover:text-text-primary text-[11px] flex items-center justify-center cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            {sceneRois.map((roi) => {
              const isSelected = activeRoiId === roi.id;
              return (
                <div
                  key={roi.id}
                  onClick={() => handleFocusRoi(roi.id)}
                  className={`group flex items-center gap-2 px-2.5 py-2 rounded border cursor-pointer transition-colors ${
                    isSelected && roi.visible
                      ? 'bg-bg-elevated border-accent-focus/70 text-text-primary'
                      : 'bg-bg-elevated border-border-subtle text-text-primary hover:border-border-strong'
                  }`}
                >
                  <span
                    className={`w-2.5 h-2.5 rounded-full border shrink-0 flex items-center justify-center ${
                      roi.visible ? 'border-accent-focus bg-accent-focus/20' : 'border-border-strong'
                    }`}
                  >
                    {roi.visible && <span className="w-1.5 h-1.5 rounded-full bg-accent-focus" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[12px] font-medium truncate text-text-primary">{roi.name}</div>
                    <div className="text-[10px] font-mono tabular-nums text-text-muted">
                      {formatAreaLabel(roi.areaSqm)}
                    </div>
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleRoiVisibility(roi.id);
                    }}
                    title={roi.visible ? 'Hide ROI' : 'Show ROI'}
                    className="p-1 text-text-muted hover:text-text-primary transition-colors cursor-pointer"
                  >
                    {roi.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 opacity-60" />}
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void deleteRoi(roi.id);
                    }}
                    title="Delete ROI"
                    className="p-1 text-text-muted hover:text-rose-500 transition-colors cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              );
            })}

            {scene && sceneRois.length === 0 && (
              <p className="text-[11px] text-text-muted leading-snug">
                No ROIs defined on this scene. Draw a polygon to enable spatial clipping &amp; detection.
              </p>
            )}
          </div>
        </section>

        {/* Section 2: Raster & Spectral Layers Stack */}
        <section className={`p-3.5 space-y-2.5 ${focusSection === 'layers' ? 'bg-accent-focus/[0.04]' : ''}`}>
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-text-muted">Raster &amp; Spectral Layers</span>
            <span className="text-[10px] text-text-muted">Drag to reorder</span>
          </div>

          <div className="space-y-2">
            {layers.map((layer, idx) => {
              const isDragging = dragIdx === idx;
              const isOver = overIdx === idx && dragIdx !== idx;
              return (
                <div
                  key={layer.id}
                  draggable
                  onDragStart={() => setDragIdx(idx)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (overIdx !== idx) setOverIdx(idx);
                  }}
                  onDragLeave={() => {
                    if (overIdx === idx) setOverIdx(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragIdx !== null && dragIdx !== idx) {
                      reorderLayer(dragIdx, idx);
                    }
                    setDragIdx(null);
                    setOverIdx(null);
                  }}
                  onDragEnd={() => {
                    setDragIdx(null);
                    setOverIdx(null);
                  }}
                  className={`p-2.5 rounded border bg-bg-elevated space-y-2 transition-colors ${
                    isOver
                      ? 'border-accent-focus'
                      : isDragging
                        ? 'opacity-50 border-border-strong'
                        : 'border-border-subtle hover:border-border-strong'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <GripVertical className="w-3.5 h-3.5 text-text-muted cursor-grab shrink-0" />
                    <button
                      onClick={() => toggleLayerVisibility(layer.id)}
                      title={layer.visible ? 'Hide layer' : 'Show layer'}
                      className="text-text-muted hover:text-text-primary shrink-0 cursor-pointer"
                    >
                      {layer.visible ? (
                        <Eye className="w-3.5 h-3.5 text-text-primary" />
                      ) : (
                        <EyeOff className="w-3.5 h-3.5 opacity-55" />
                      )}
                    </button>

                    {layer.type === 'vector-detections' && (
                      <span className="w-3 h-3 rounded-[2px] bg-blue-500/25 border border-emerald-500 shrink-0" />
                    )}
                    {layer.type === 'raster-rgb' && (
                      <span className="w-3 h-3 rounded-[2px] bg-gradient-to-br from-emerald-500 via-sky-500 to-rose-500 shrink-0" />
                    )}
                    {layer.type === 'raster-ndvi' && (
                      <span className="w-3 h-3 rounded-[2px] bg-gradient-to-r from-rose-600 via-amber-400 to-emerald-500 shrink-0" />
                    )}
                    {layer.type === 'raster-sam2' && (
                      <span className="w-3 h-3 rounded-[2px] bg-white border border-border-strong shrink-0" />
                    )}

                    <span
                      className={`text-[12px] font-medium truncate flex-1 ${
                        layer.visible ? 'text-text-primary' : 'text-text-muted'
                      }`}
                    >
                      {layer.name}
                    </span>

                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        onClick={() => reorderLayer(idx, idx - 1)}
                        disabled={idx === 0}
                        title="Move layer up"
                        className="p-0.5 text-text-muted hover:text-text-primary disabled:opacity-25 cursor-pointer"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        onClick={() => reorderLayer(idx, idx + 1)}
                        disabled={idx === layers.length - 1}
                        title="Move layer down"
                        className="p-0.5 text-text-muted hover:text-text-primary disabled:opacity-25 cursor-pointer"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                    </div>
                  </div>

                  {/* Opacity Slider */}
                  <div className="flex items-center gap-2.5 pl-1">
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={layer.opacity}
                      onChange={(e) => setLayerOpacity(layer.id, Number(e.target.value))}
                      aria-label={`${layer.name} opacity`}
                      style={{ '--slider-progress': `${layer.opacity}%` } as React.CSSProperties}
                      className="gis-slider flex-1"
                    />
                    <span className="w-8 text-right text-[11px] font-mono tabular-nums text-text-primary">
                      {layer.opacity}%
                    </span>
                  </div>

                  {layer.type === 'vector-detections' && (
                    <div className="flex items-center justify-between pt-0.5 pl-1 text-[10px] text-text-muted">
                      {(['Building', 'Vehicle', 'Anomaly', 'Vessel'] as const).map((cls) => (
                        <span key={cls} className="flex items-center gap-1">
                          <span
                            className="w-1.5 h-1.5 rounded-[1px]"
                            style={{ backgroundColor: CLASS_COLORS[cls].hex }}
                          />
                          {cls.slice(0, 3)}
                        </span>
                      ))}
                    </div>
                  )}

                  {layer.type === 'raster-ndvi' && (
                    <div className="space-y-1 pl-1">
                      <div className="h-1.5 rounded-[2px] bg-gradient-to-r from-[#0C2B54] via-[#C24A2B] via-50% via-[#EBB838] to-[#0A7A40]" />
                      <div className="flex items-center justify-between text-[10px] font-mono text-text-muted">
                        <span>-1.0</span>
                        <span className="truncate max-w-[120px]">{spectralFormula}</span>
                        <span>+1.0</span>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Section 3: Scene Metadata */}
        <section className="p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-text-muted">Scene Metadata</span>
            {scene && (
              <span className="text-[10px] font-mono text-accent-focus-text uppercase">{scene.sourceProvider}</span>
            )}
          </div>

          {scene ? (
            <div className="p-2.5 rounded bg-bg-elevated border border-border-subtle space-y-2">
              <select
                value={scene.id}
                onChange={(e) => setActiveSceneId(e.target.value)}
                aria-label="Active Scene"
                className="w-full h-8 px-2 rounded border border-border-subtle bg-bg-surface text-[11.5px] font-mono text-text-primary focus:outline-none focus:border-accent-focus truncate"
              >
                {scenes.map((sc) => (
                  <option key={sc.id} value={sc.id}>
                    {sc.name}
                  </option>
                ))}
              </select>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11.5px] pt-0.5">
                <dt className="text-text-muted">Sensor</dt>
                <dd className="text-text-primary text-right truncate">{scene.sensorType}</dd>
                <dt className="text-text-muted">GSD</dt>
                <dd className="text-text-primary font-mono tabular-nums text-right">{formatGsd(scene.gsdCm)}</dd>
                <dt className="text-text-muted">CRS</dt>
                <dd className="text-text-primary font-mono tabular-nums text-right">{scene.epsgCode}</dd>
                <dt className="text-text-muted">Acquired</dt>
                <dd className="text-text-primary font-mono tabular-nums text-right">{scene.acquisitionDate}</dd>
              </dl>
            </div>
          ) : (
            <div className="p-3 rounded border border-dashed border-border-subtle bg-bg-elevated/60 space-y-2">
              <p className="text-[11px] text-text-muted leading-snug">
                No raster scenes in workspace. Import real Sentinel-2 / OpenAerialMap imagery or upload a GeoTIFF.
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  onClick={() => setGisHubOpen(true)}
                  className="h-7 px-2 rounded bg-accent-primary hover:bg-accent-primary-hover text-accent-primary-fg text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Globe2 className="w-3 h-3" />
                  <span>GIS Hub</span>
                </button>
                <button
                  onClick={() => setActiveRoute('resources')}
                  className="h-7 px-2 rounded bg-bg-surface border border-border-subtle hover:bg-bg-elevated-hover text-text-primary text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
                >
                  <FolderUp className="w-3 h-3 text-accent-focus" />
                  <span>Upload</span>
                </button>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Section 4: Active Workflow Pipeline Runner & OSM Vector Fetcher */}
      <div className="p-3.5 border-t border-border-subtle bg-bg-surface space-y-2 shrink-0">
        <label className="block text-[12px] font-medium text-text-muted" htmlFor="map-pipeline-select">
          Active Workflow Pipeline
        </label>
        <select
          id="map-pipeline-select"
          value={selectedPipelineId}
          onChange={(e) => setSelectedPipelineId(e.target.value)}
          className="w-full h-8 px-2.5 rounded border border-border-subtle bg-bg-elevated text-[12px] text-text-primary focus:outline-none focus:border-accent-focus"
        >
          {pipelines.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>

        {isRunningMapPipeline && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10.5px] font-mono tabular-nums text-accent-focus-text">
              <span className="truncate pr-2">{mapPipelineStage}</span>
              <span>{mapPipelineProgress}%</span>
            </div>
            <div className="h-1.5 rounded-full bg-bg-elevated overflow-hidden">
              <div
                className="h-full bg-accent-focus transition-all duration-150"
                style={{ width: `${mapPipelineProgress}%` }}
              />
            </div>
          </div>
        )}

        <button
          onClick={() => void runPipelineOnActiveRoi(selectedPipelineId)}
          disabled={isRunningMapPipeline || !scene}
          className="w-full h-9 px-3 rounded bg-accent-primary hover:bg-accent-primary-hover disabled:opacity-45 text-accent-primary-fg text-[12.5px] font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
        >
          {isRunningMapPipeline ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Analyzing Pixels...</span>
            </>
          ) : (
            <>
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Run Pipeline on ROI</span>
            </>
          )}
        </button>

        <button
          onClick={onFetchOsmVectors}
          disabled={fetchingOsm || !scene}
          className="w-full h-8 px-3 rounded border border-border-subtle bg-bg-elevated hover:bg-bg-elevated-hover disabled:opacity-45 text-text-primary text-[11.5px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
        >
          {fetchingOsm ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin text-accent-focus" />
              <span>Querying Overpass OSM...</span>
            </>
          ) : (
            <>
              <MapPinned className="w-3.5 h-3.5 text-accent-focus" />
              <span>Fetch OSM Vectors (Live)</span>
            </>
          )}
        </button>
      </div>
    </aside>
  );
};
