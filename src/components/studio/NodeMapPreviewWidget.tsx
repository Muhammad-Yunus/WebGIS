import React, { useEffect, useMemo, useState } from 'react';
import {
  Eye,
  EyeOff,
  Loader2,
  Map as MapIcon,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  buildSpectralMaskLayer,
  getCachedSceneRaster,
  getLoadedSpectralUrl,
  loadSceneRaster,
  type LoadedSceneRaster,
} from '../../engine/realRasterEngine';
import { parseFormulaToMode, type SpectralMode } from '../../engine/webglSpectral';
import { useMapStore } from '../../stores/useMapStore';
import { useResourceStore } from '../../stores/useResourceStore';
import { useWorkflowStore } from '../../stores/useWorkflowStore';
import { CLASS_COLORS } from '../../types/geospatial';

export const NodeMapPreviewWidget: React.FC = () => {
  const {
    nodes,
    selectedNodeId,
    previewOpen,
    setPreviewOpen,
    previewOverlayOn,
    setPreviewOverlayOn,
    previewExpanded,
    setPreviewExpanded,
  } = useWorkflowStore();
  const scenes = useResourceStore((s) => s.scenes);
  const rois = useMapStore((s) => s.rois);
  const detections = useMapStore((s) => s.detections);
  const [zoom, setZoom] = useState(1);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? nodes[0] ?? null,
    [nodes, selectedNodeId]
  );

  const ingestNode = nodes.find((n) => n.data.kind === 'scene_ingest');
  const activeSceneId = String(ingestNode?.data.params.sceneId || scenes[0]?.id || '');
  const scene = useMemo(
    () => scenes.find((s) => s.id === activeSceneId) ?? scenes[0] ?? null,
    [scenes, activeSceneId]
  );

  const [raster, setRaster] = useState<LoadedSceneRaster | null>(() =>
    scene ? getCachedSceneRaster(scene.id) : null
  );
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!scene) {
      setRaster(null);
      setLoading(false);
      return;
    }
    const cached = getCachedSceneRaster(scene.id);
    if (cached) {
      setRaster(cached);
      setLoading(false);
      return;
    }
    setLoading(true);
    loadSceneRaster(scene)
      .then((loaded) => {
        if (!cancelled) {
          setRaster(loaded);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scene]);

  const previewInfo = useMemo(() => {
    if (!scene || !raster) {
      return {
        imgUrl: '',
        showVectors: false,
        showRoi: false,
        caption: scene ? `Decoding ${scene.name}...` : 'No active scene',
      };
    }
    if (!selectedNode) return { imgUrl: raster.rgbUrl, showVectors: true, showRoi: true, caption: scene.name };

    const k = selectedNode.data.kind;
    if (k === 'scene_ingest') {
      return { imgUrl: raster.rgbUrl, showVectors: false, showRoi: false, caption: `Raster · ${scene.name}` };
    }
    if (k === 'aoi_clip') {
      return {
        imgUrl: raster.rgbUrl,
        showVectors: false,
        showRoi: true,
        caption: `Clipped AOI · ${String(selectedNode.data.params.epsg ?? 'EPSG:4326')}`,
      };
    }
    if (k === 'clahe_enhance') {
      const clip = Number(selectedNode.data.params.clipLimit ?? 2.0);
      const url = getLoadedSpectralUrl(raster, 'clahe', clip).dataUrl;
      return { imgUrl: url, showVectors: false, showRoi: true, caption: `WebGL2 CLAHE · Clip ${clip.toFixed(1)}` };
    }
    if (k === 'ndvi_calc') {
      const formula = String(selectedNode.data.params.formula ?? '(B8-B4)/(B8+B4)');
      const mode = parseFormulaToMode(formula);
      const url = getLoadedSpectralUrl(raster, mode, 2.0).dataUrl;
      return { imgUrl: url, showVectors: false, showRoi: true, caption: `WebGL2 Shader · ${formula}` };
    }
    if (k === 'band_split') {
      const band = String(selectedNode.data.params.band ?? 'B8 (NIR)');
      const mode: SpectralMode = band.includes('B4')
        ? 'band_r'
        : band.includes('B3')
          ? 'band_g'
          : band.includes('B2')
            ? 'band_b'
            : 'band_nir';
      const url = getLoadedSpectralUrl(raster, mode, 2.0).dataUrl;
      return { imgUrl: url, showVectors: false, showRoi: false, caption: `Band Isolate · ${band}` };
    }
    if (k === 'sam2_seg') {
      const thresh = Number(selectedNode.data.params.maskThreshold ?? 0.24);
      const maskDataUrl = previewOverlayOn
        ? buildSpectralMaskLayer(raster.rgbCanvas, raster.nirCanvas, thresh).dataUrl
        : raster.rgbUrl;
      return {
        imgUrl: maskDataUrl,
        showVectors: false,
        showRoi: true,
        caption: `Spectral Land/Water Mask (t=${thresh.toFixed(2)})`,
      };
    }
    return {
      imgUrl: raster.rgbUrl,
      showVectors: true,
      showRoi: true,
      caption: `${selectedNode.data.label} · Output Preview`,
    };
  }, [scene, raster, selectedNode, previewOverlayOn]);

  const visibleFeatures = useMemo(() => {
    if (!scene || !previewInfo.showVectors || !previewOverlayOn) return [];
    const sceneDet = detections.filter((d) => d.sceneId === scene.id);
    const filterNode = nodes.find((n) => n.data.kind === 'conf_area_filter');
    const minConf =
      selectedNode?.data.kind === 'conf_area_filter' ||
      selectedNode?.data.kind === 'visual_render' ||
      selectedNode?.data.kind === 'postgis_sink'
        ? Number(filterNode?.data.params.minConf ?? 0.65)
        : 0.45;
    const minArea =
      selectedNode?.data.kind === 'conf_area_filter' ||
      selectedNode?.data.kind === 'visual_render' ||
      selectedNode?.data.kind === 'postgis_sink'
        ? Number(filterNode?.data.params.minArea ?? 10)
        : 0;
    return sceneDet.filter((f) => f.confidence >= minConf && f.areaSqm >= minArea);
  }, [scene, detections, previewInfo.showVectors, previewOverlayOn, selectedNode, nodes]);

  const activeRoi = useMemo(() => {
    const clipNode = nodes.find((n) => n.data.kind === 'aoi_clip');
    const clipRoiId = String(clipNode?.data.params.roiId || '');
    if (clipRoiId) {
      const byId = rois.find((r) => r.sceneId === scene?.id && r.id === clipRoiId);
      if (byId) return byId;
    }
    return rois.find((r) => r.sceneId === scene?.id && r.visible) ?? rois.find((r) => r.sceneId === scene?.id);
  }, [rois, scene, nodes]);

  if (!previewOpen) {
    return (
      <button
        onClick={() => setPreviewOpen(true)}
        className="absolute bottom-3 left-3 z-20 h-8 px-3 rounded bg-bg-surface/95 border border-border-subtle text-[12px] font-medium text-text-primary hover:border-accent-focus hover:text-accent-focus-text flex items-center gap-1.5 shadow-lg cursor-pointer"
      >
        <MapIcon className="w-3.5 h-3.5 text-accent-focus" />
        <span>Map Preview</span>
      </button>
    );
  }

  const [minLng, minLat, maxLng, maxLat] = scene?.bounds ?? [-122.45, 37.75, -122.4, 37.79];
  const toSvg = (lng: number, lat: number) =>
    `${(((lng - minLng) / (maxLng - minLng)) * 400).toFixed(1)},${(((maxLat - lat) / (maxLat - minLat)) * 280).toFixed(1)}`;

  return (
    <div
      className={`absolute bottom-3 left-3 z-20 rounded-md bg-bg-surface border border-border-subtle shadow-2xl overflow-hidden flex flex-col transition-all ${
        previewExpanded ? 'w-[460px] h-[340px]' : 'w-[300px] h-[232px]'
      }`}
    >
      <div className="h-8 px-2.5 border-b border-border-subtle bg-bg-base flex items-center justify-between shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <MapIcon className="w-3.5 h-3.5 text-accent-focus shrink-0" />
          <span className="text-[11.5px] font-semibold text-text-primary truncate">Map Preview</span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => setPreviewExpanded(!previewExpanded)}
            title={previewExpanded ? 'Compact preview' : 'Expand preview'}
            className="w-5 h-5 rounded flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-bg-elevated cursor-pointer"
          >
            {previewExpanded ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
          </button>
          <button
            onClick={() => setPreviewOpen(false)}
            title="Collapse preview"
            className="w-5 h-5 rounded flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-bg-elevated cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      </div>

      <div className="relative flex-1 bg-[#111113] overflow-hidden">
        {!scene ? (
          <div className="w-full h-full bg-bg-elevated flex items-center justify-center p-4 text-center text-[11px] text-text-muted">
            Import or upload a real GIS scene to inspect node outputs.
          </div>
        ) : loading || !raster ? (
          <div className="w-full h-full bg-bg-elevated flex items-center justify-center gap-2 text-[11px] font-mono text-accent-focus-text">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Decoding raster...</span>
          </div>
        ) : (
          <div
            className="w-full h-full relative transition-transform duration-150"
            style={{ transform: `scale(${zoom})`, transformOrigin: 'center center' }}
          >
            <img
              src={previewOverlayOn ? previewInfo.imgUrl : raster.rgbUrl}
              alt={previewInfo.caption}
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />

            <svg
              viewBox="0 0 400 280"
              preserveAspectRatio="none"
              className="absolute inset-0 w-full h-full pointer-events-none"
            >
              {previewOverlayOn &&
                visibleFeatures.map((f) => (
                  <polygon
                    key={f.id}
                    points={f.geometry.coordinates[0].map(([lng, lat]) => toSvg(lng, lat)).join(' ')}
                    fill={CLASS_COLORS[f.classLabel].hex}
                    fillOpacity={0.34}
                    stroke={CLASS_COLORS[f.classLabel].hex}
                    strokeWidth={0.9}
                  />
                ))}
              {previewInfo.showRoi && activeRoi && (
                <polygon
                  points={activeRoi.geometry.coordinates[0].map(([lng, lat]) => toSvg(lng, lat)).join(' ')}
                  fill="none"
                  stroke="#F8FAFC"
                  strokeWidth={1.6}
                  strokeDasharray="6 4"
                />
              )}
            </svg>
          </div>
        )}

        <button
          onClick={() => setPreviewOverlayOn(!previewOverlayOn)}
          className="absolute top-2 left-2 h-6 px-2 rounded bg-bg-surface/92 border border-border-subtle text-[10.5px] font-mono flex items-center gap-1.5 text-text-primary hover:border-border-strong cursor-pointer shadow-sm"
        >
          {previewOverlayOn ? (
            <Eye className="w-3 h-3 text-accent-focus" />
          ) : (
            <EyeOff className="w-3 h-3 text-text-muted" />
          )}
          <span>
            Overlay:{' '}
            <strong className={previewOverlayOn ? 'text-accent-focus-text' : 'text-text-muted'}>
              {previewOverlayOn ? 'ON' : 'OFF'}
            </strong>
          </span>
        </button>

        <div className="absolute bottom-2 right-2 flex items-center gap-1">
          <button
            onClick={() => setZoom((z) => Math.max(1, +(z - 0.35).toFixed(2)))}
            title="Zoom out preview"
            className="w-6 h-6 rounded-full bg-bg-surface/92 border border-border-subtle text-text-primary hover:bg-bg-elevated flex items-center justify-center cursor-pointer shadow-sm"
          >
            <Minus className="w-3 h-3" />
          </button>
          <button
            onClick={() => setZoom((z) => Math.min(2.6, +(z + 0.35).toFixed(2)))}
            title="Zoom in preview"
            className="w-6 h-6 rounded-full bg-bg-surface/92 border border-border-subtle text-text-primary hover:bg-bg-elevated flex items-center justify-center cursor-pointer shadow-sm"
          >
            <Plus className="w-3 h-3" />
          </button>
          {zoom > 1 && (
            <button
              onClick={() => setZoom(1)}
              title="Reset zoom"
              className="w-6 h-6 rounded-full bg-bg-surface/92 border border-border-subtle text-text-primary hover:bg-bg-elevated flex items-center justify-center cursor-pointer shadow-sm"
            >
              <RotateCcw className="w-2.5 h-2.5" />
            </button>
          )}
        </div>
      </div>

      <div className="h-6 px-2.5 bg-bg-base border-t border-border-subtle flex items-center justify-between text-[10px] font-mono text-text-muted shrink-0">
        <span className="truncate">{previewInfo.caption}</span>
        {previewInfo.showVectors && previewOverlayOn && (
          <span className="text-accent-focus-text tabular-nums shrink-0 ml-2">{visibleFeatures.length} vec</span>
        )}
      </div>
    </div>
  );
};
