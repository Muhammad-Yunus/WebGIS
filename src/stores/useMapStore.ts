import * as turf from '@turf/turf';
import { create } from 'zustand';
import { apiJson } from '../api/client';
import type {
  DetectionClass,
  DetectionFeature,
  MapLayerConfig,
  MapToolMode,
  RoiPolygon,
  VerificationStatus,
  WorkspaceProject,
} from '../types/geospatial';

export interface FlyToRequest {
  center: [number, number];
  zoom?: number;
  bounds?: [number, number, number, number];
  nonce: number;
}

interface MapState {
  projects: WorkspaceProject[];
  activeProjectId: string | null;
  activeSceneId: string | null;

  // UI pane visibility
  leftSidebarOpen: boolean;
  rightSidebarOpen: boolean;
  attributeTableOpen: boolean;
  focusSection: 'layers' | 'roi' | null;

  // Reorderable layer stack (top-most first)
  layers: MapLayerConfig[];
  spectralFormula: string;
  claheClipLimit: number;

  // ROIs & real detections loaded from PostgreSQL / OSM / Spectral analysis
  rois: RoiPolygon[];
  detections: DetectionFeature[];
  activeRoiId: string | null;
  isDrawingRoi: boolean;
  draftRoiVertices: Array<[number, number]>;

  // Interactive tools
  toolMode: MapToolMode;
  swipePercent: number;
  measurePoints: Array<[number, number]>;
  cursorCoords: { lng: number; lat: number } | null;

  // Instant client-side filters
  confidenceThreshold: number;
  areaMinSqm: number;
  areaMaxSqm: number;
  hiddenClasses: DetectionClass[];
  anomalyQueueFilter: 'all' | VerificationStatus;

  // Selection
  hoveredFeatureId: string | null;
  selectedFeatureId: string | null;

  // Pipeline runner on map
  selectedPipelineId: string;
  isRunningMapPipeline: boolean;
  mapPipelineProgress: number;
  mapPipelineStage: string;

  flyToRequest: FlyToRequest | null;

  // Hydrate from server
  hydrateFromServer: (data: {
    projects: WorkspaceProject[];
    rois: RoiPolygon[];
    detections: DetectionFeature[];
    firstSceneId: string | null;
  }) => void;
  resetAll: () => void;

  createProjectOnServer: (name: string, region: string) => Promise<WorkspaceProject>;
  selectProject: (projectId: string) => void;
  setActiveSceneId: (sceneId: string | null) => void;
  setLeftSidebarOpen: (open: boolean) => void;
  setRightSidebarOpen: (open: boolean) => void;
  setAttributeTableOpen: (open: boolean) => void;
  setFocusSection: (sec: 'layers' | 'roi' | null) => void;

  toggleLayerVisibility: (layerId: string) => void;
  setLayerOpacity: (layerId: string, opacity: number) => void;
  reorderLayer: (fromIndex: number, toIndex: number) => void;
  upsertPipelineLayer: (layer: MapLayerConfig) => void;
  setSpectralFormula: (formula: string) => void;
  setClaheClipLimit: (clipLimit: number) => void;

  addRoi: (roi: RoiPolygon) => void;
  toggleRoiVisibility: (roiId: string) => void;
  setActiveRoiId: (roiId: string | null) => void;
  startDrawingRoi: () => void;
  addDraftRoiVertex: (pt: [number, number]) => void;
  finishDrawingRoi: (customName?: string) => Promise<RoiPolygon | null>;
  cancelDrawingRoi: () => void;
  deleteRoi: (roiId: string) => Promise<void>;
  clearRoisForScene: (sceneId: string) => Promise<void>;

  mergeDetectionsForScene: (sceneId: string, source: string, items: DetectionFeature[]) => void;

  setToolMode: (mode: MapToolMode) => void;
  setSwipePercent: (pct: number) => void;
  addMeasurePoint: (pt: [number, number]) => void;
  clearMeasurePoints: () => void;
  setCursorCoords: (coords: { lng: number; lat: number } | null) => void;

  setConfidenceThreshold: (v: number) => void;
  setAreaRange: (minSqm: number, maxSqm: number) => void;
  toggleClassFilter: (cls: DetectionClass) => void;
  setAnomalyQueueFilter: (filter: 'all' | VerificationStatus) => void;

  setHoveredFeatureId: (id: string | null) => void;
  setSelectedFeatureId: (id: string | null) => void;
  setFeatureVerification: (id: string, status: VerificationStatus) => Promise<void>;

  setSelectedPipelineId: (id: string) => void;
  setMapPipelineState: (running: boolean, progress: number, stage: string) => void;

  requestFlyTo: (center: [number, number], zoom?: number) => void;
  requestFitBounds: (bounds: [number, number, number, number]) => void;
}

const DEFAULT_LAYERS: MapLayerConfig[] = [
  {
    id: 'layer-ai-detections',
    name: 'Vector & Detection Overlay',
    type: 'vector-detections',
    visible: true,
    opacity: 85,
    description: 'OSM / Spectral detections clipped to ROI',
  },
  {
    id: 'layer-rgb-ortho',
    name: 'RGB Raster Orthomosaic',
    type: 'raster-rgb',
    visible: true,
    opacity: 100,
    description: 'GeoTIFF / COG natural color bands',
  },
  {
    id: 'layer-ndvi-webgl',
    name: 'NDVI Spectral (WebGL2)',
    type: 'raster-ndvi',
    visible: true,
    opacity: 0,
    description: 'Real-time shader (NIR - Red) / (NIR + Red)',
  },
];

export const useMapStore = create<MapState>((set, get) => ({
  projects: [],
  activeProjectId: null,
  activeSceneId: null,

  leftSidebarOpen: true,
  rightSidebarOpen: true,
  attributeTableOpen: false,
  focusSection: null,

  layers: DEFAULT_LAYERS,
  spectralFormula: '(B8-B4)/(B8+B4)',
  claheClipLimit: 1.0,

  rois: [],
  detections: [],
  activeRoiId: null,
  isDrawingRoi: false,
  draftRoiVertices: [],

  toolMode: 'select',
  swipePercent: 50,
  measurePoints: [],
  cursorCoords: null,

  confidenceThreshold: 0.65,
  areaMinSqm: 10,
  areaMaxSqm: 1000,
  hiddenClasses: [],
  anomalyQueueFilter: 'all',

  hoveredFeatureId: null,
  selectedFeatureId: null,

  selectedPipelineId: 'tpl-spectral-osm-v1',
  isRunningMapPipeline: false,
  mapPipelineProgress: 0,
  mapPipelineStage: '',

  flyToRequest: null,

  hydrateFromServer: ({ projects, rois, detections, firstSceneId }) => {
    const currScene = get().activeSceneId ?? firstSceneId;
    const matchRoi = rois.find((r) => r.sceneId === currScene && r.visible) ?? rois.find((r) => r.sceneId === currScene) ?? null;
    set({
      projects,
      activeProjectId: projects[0]?.id ?? null,
      activeSceneId: currScene,
      rois,
      detections,
      activeRoiId: matchRoi?.id ?? null,
      selectedFeatureId: null,
      hoveredFeatureId: null,
    });
  },

  resetAll: () =>
    set({
      projects: [],
      activeProjectId: null,
      activeSceneId: null,
      rois: [],
      detections: [],
      activeRoiId: null,
      selectedFeatureId: null,
      hoveredFeatureId: null,
      isDrawingRoi: false,
      draftRoiVertices: [],
    }),

  createProjectOnServer: async (name, region) => {
    const res = await apiJson<{
      project: { id: string; name: string; region: string; crs: string; default_scene_id: string | null };
    }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ name, region, crs: 'EPSG:4326' }),
    });
    const proj: WorkspaceProject = {
      id: res.project.id,
      name: res.project.name,
      region: res.project.region,
      crs: res.project.crs,
      defaultSceneId: res.project.default_scene_id,
    };
    set((s) => ({
      projects: [proj, ...s.projects],
      activeProjectId: proj.id,
    }));
    return proj;
  },

  selectProject: (projectId) => {
    const proj = get().projects.find((p) => p.id === projectId);
    if (!proj) return;
    const nextSceneId = proj.defaultSceneId ?? get().activeSceneId;
    const matchRoi =
      get().rois.find((r) => r.sceneId === nextSceneId && r.visible) ??
      get().rois.find((r) => r.sceneId === nextSceneId) ??
      null;
    set({
      activeProjectId: projectId,
      activeSceneId: nextSceneId,
      activeRoiId: matchRoi?.id ?? null,
      selectedFeatureId: null,
      hoveredFeatureId: null,
    });
  },

  setActiveSceneId: (sceneId) => {
    const matchRoi =
      get().rois.find((r) => r.sceneId === sceneId && r.visible) ??
      get().rois.find((r) => r.sceneId === sceneId) ??
      null;
    set({
      activeSceneId: sceneId,
      activeRoiId: matchRoi?.id ?? null,
      selectedFeatureId: null,
      hoveredFeatureId: null,
      isDrawingRoi: false,
      draftRoiVertices: [],
      measurePoints: [],
    });
  },

  setLeftSidebarOpen: (open) => set({ leftSidebarOpen: open }),
  setRightSidebarOpen: (open) => set({ rightSidebarOpen: open }),
  setAttributeTableOpen: (open) => set({ attributeTableOpen: open }),
  setFocusSection: (sec) => set({ focusSection: sec }),

  toggleLayerVisibility: (layerId) =>
    set((s) => ({
      layers: s.layers.map((l) => (l.id === layerId ? { ...l, visible: !l.visible } : l)),
    })),

  setLayerOpacity: (layerId, opacity) =>
    set((s) => ({
      layers: s.layers.map((l) =>
        l.id === layerId
          ? { ...l, opacity: Math.max(0, Math.min(100, opacity)), visible: opacity > 0 ? true : l.visible }
          : l
      ),
    })),

  reorderLayer: (fromIndex, toIndex) =>
    set((s) => {
      if (toIndex < 0 || toIndex >= s.layers.length || fromIndex === toIndex) return s;
      const next = [...s.layers];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return { layers: next };
    }),

  upsertPipelineLayer: (layer) =>
    set((s) => {
      const exists = s.layers.some((l) => l.id === layer.id);
      if (exists) {
        return { layers: s.layers.map((l) => (l.id === layer.id ? { ...l, ...layer } : l)) };
      }
      return { layers: [layer, ...s.layers] };
    }),

  setSpectralFormula: (formula) => set({ spectralFormula: formula }),
  setClaheClipLimit: (clipLimit) => set({ claheClipLimit: clipLimit }),

  addRoi: (roi) =>
    set((s) => ({
      rois: [...s.rois, roi],
      activeRoiId: roi.id,
    })),

  toggleRoiVisibility: (roiId) => {
    const target = get().rois.find((r) => r.id === roiId);
    if (!target) return;
    const nextVis = !target.visible;
    set((s) => ({
      rois: s.rois.map((r) => (r.id === roiId ? { ...r, visible: nextVis } : r)),
    }));
    void apiJson('/api/rois', {
      method: 'POST',
      body: JSON.stringify({ ...target, visible: nextVis }),
    }).catch(() => undefined);
  },

  setActiveRoiId: (roiId) =>
    set((s) => ({
      activeRoiId: roiId,
      rois: roiId ? s.rois.map((r) => (r.id === roiId ? { ...r, visible: true } : r)) : s.rois,
    })),

  startDrawingRoi: () =>
    set({ isDrawingRoi: true, draftRoiVertices: [], toolMode: 'select', measurePoints: [] }),

  addDraftRoiVertex: (pt) =>
    set((s) => ({ draftRoiVertices: [...s.draftRoiVertices, pt] })),

  finishDrawingRoi: async (customName) => {
    const { draftRoiVertices, activeSceneId, rois } = get();
    if (!activeSceneId || draftRoiVertices.length < 3) {
      set({ isDrawingRoi: false, draftRoiVertices: [] });
      return null;
    }
    const ring = [...draftRoiVertices, draftRoiVertices[0]];
    const poly: GeoJSON.Polygon = { type: 'Polygon', coordinates: [ring] };
    const areaSqm = Math.round(turf.area(turf.polygon(poly.coordinates)));
    const sceneCount = rois.filter((r) => r.sceneId === activeSceneId).length + 1;
    const name = customName || `ROI #${sceneCount}`;

    const res = await apiJson<{
      roi: { id: string; scene_id: string; name: string; visible: boolean; geometry_json: GeoJSON.Polygon; area_sqm: number };
    }>('/api/rois', {
      method: 'POST',
      body: JSON.stringify({ sceneId: activeSceneId, name, visible: true, geometry: poly, areaSqm }),
    });

    const newRoi: RoiPolygon = {
      id: res.roi.id,
      name: res.roi.name,
      sceneId: res.roi.scene_id,
      visible: res.roi.visible,
      geometry: res.roi.geometry_json,
      areaSqm: res.roi.area_sqm,
    };
    set((s) => ({
      rois: [...s.rois, newRoi],
      activeRoiId: newRoi.id,
      isDrawingRoi: false,
      draftRoiVertices: [],
    }));
    return newRoi;
  },

  cancelDrawingRoi: () => set({ isDrawingRoi: false, draftRoiVertices: [] }),

  deleteRoi: async (roiId) => {
    await apiJson(`/api/rois/${roiId}`, { method: 'DELETE' });
    set((s) => {
      const next = s.rois.filter((r) => r.id !== roiId);
      const nextActive =
        s.activeRoiId === roiId
          ? next.find((r) => r.sceneId === s.activeSceneId)?.id ?? null
          : s.activeRoiId;
      return { rois: next, activeRoiId: nextActive };
    });
  },

  clearRoisForScene: async (sceneId) => {
    const targets = get().rois.filter((r) => r.sceneId === sceneId);
    await Promise.all(
      targets.map((r) =>
        apiJson('/api/rois', {
          method: 'POST',
          body: JSON.stringify({ ...r, visible: false }),
        }).catch(() => undefined)
      )
    );
    set((s) => ({
      rois: s.rois.map((r) => (r.sceneId === sceneId ? { ...r, visible: false } : r)),
      isDrawingRoi: false,
      draftRoiVertices: [],
    }));
  },

  mergeDetectionsForScene: (sceneId, source, items) =>
    set((s) => ({
      detections: [
        ...s.detections.filter((d) => !(d.sceneId === sceneId && d.source === source)),
        ...items,
      ],
    })),

  setToolMode: (mode) =>
    set((s) => ({
      toolMode: mode,
      isDrawingRoi: false,
      draftRoiVertices: [],
      measurePoints: mode === 'measure-distance' || mode === 'measure-area' ? s.measurePoints : [],
    })),

  setSwipePercent: (pct) => set({ swipePercent: Math.max(8, Math.min(92, pct)) }),
  addMeasurePoint: (pt) => set((s) => ({ measurePoints: [...s.measurePoints, pt] })),
  clearMeasurePoints: () => set({ measurePoints: [] }),
  setCursorCoords: (coords) => set({ cursorCoords: coords }),

  setConfidenceThreshold: (v) => set({ confidenceThreshold: Math.max(0, Math.min(1, +v.toFixed(2))) }),
  setAreaRange: (minSqm, maxSqm) =>
    set({
      areaMinSqm: Math.max(0, Math.min(minSqm, maxSqm)),
      areaMaxSqm: Math.min(1000, Math.max(minSqm, maxSqm)),
    }),

  toggleClassFilter: (cls) =>
    set((s) => ({
      hiddenClasses: s.hiddenClasses.includes(cls)
        ? s.hiddenClasses.filter((c) => c !== cls)
        : [...s.hiddenClasses, cls],
    })),

  setAnomalyQueueFilter: (filter) => set({ anomalyQueueFilter: filter }),
  setHoveredFeatureId: (id) => set({ hoveredFeatureId: id }),
  setSelectedFeatureId: (id) => set({ selectedFeatureId: id }),

  setFeatureVerification: async (id, status) => {
    set((s) => ({
      detections: s.detections.map((d) => (d.id === id ? { ...d, verifiedStatus: status } : d)),
    }));
    await apiJson('/api/detections/verify', {
      method: 'PATCH',
      body: JSON.stringify({ ids: [id], status }),
    }).catch(() => undefined);
  },

  setSelectedPipelineId: (id) => set({ selectedPipelineId: id }),
  setMapPipelineState: (running, progress, stage) =>
    set({ isRunningMapPipeline: running, mapPipelineProgress: progress, mapPipelineStage: stage }),

  requestFlyTo: (center, zoom) =>
    set({ flyToRequest: { center, zoom, nonce: Date.now() + Math.random() } }),
  requestFitBounds: (bounds) =>
    set({
      flyToRequest: {
        center: [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2],
        bounds,
        nonce: Date.now() + Math.random(),
      },
    }),
}));
