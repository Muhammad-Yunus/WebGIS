import dagre from 'dagre';
import {
  addEdge,
  type Connection,
  type Edge,
  type EdgeChangeset,
  type Node,
  type NodeChangeset,
} from '@xyflow/react';
import { create } from 'zustand';
import { apiJson } from '../api/client';
import {
  PORT_COLORS,
  type PortDataType,
  type SavedPipeline,
  type WorkflowNodeData,
  type WorkflowNodeKind,
} from '../types/geospatial';

export type GisFlowNode = Node<WorkflowNodeData>;
export type GisFlowEdge = Edge<{ portType: PortDataType }>;

export interface NodeTemplate {
  kind: WorkflowNodeKind;
  label: string;
  subtitle?: string;
  category: WorkflowNodeData['category'];
  executor: WorkflowNodeData['executor'];
  inputType?: PortDataType;
  outputType?: PortDataType;
  defaultParams: Record<string, number | string | boolean>;
}

export const NODE_LIBRARY_TEMPLATES: NodeTemplate[] = [
  {
    kind: 'scene_ingest',
    label: 'Scene Ingest (GeoTIFF)',
    subtitle: 'RustFS COG / GeoTIFF Loader',
    category: 'input',
    executor: 'CPU Worker',
    outputType: 'raster_cog',
    defaultParams: { sceneId: '' },
  },
  {
    kind: 'aoi_clip',
    label: 'AOI Clip',
    subtitle: 'Crop to active ROI polygon',
    category: 'input',
    executor: 'WebGL',
    inputType: 'raster_cog',
    outputType: 'image_tensor',
    defaultParams: { epsg: 'EPSG:4326', roiId: '' },
  },
  {
    kind: 'band_split',
    label: 'Band Splitting',
    subtitle: 'Isolate R / G / B / NIR',
    category: 'preprocess',
    executor: 'WebGL',
    inputType: 'image_tensor',
    outputType: 'image_tensor',
    defaultParams: { band: 'B8 (NIR)' },
  },
  {
    kind: 'ndvi_calc',
    label: 'NDVI Calculator',
    subtitle: 'Custom spectral band math',
    category: 'preprocess',
    executor: 'WebGL',
    inputType: 'image_tensor',
    outputType: 'image_tensor',
    defaultParams: { formula: '(B8-B4)/(B8+B4)' },
  },
  {
    kind: 'clahe_enhance',
    label: 'CLAHE Enhancement',
    subtitle: 'Adaptive local contrast',
    category: 'preprocess',
    executor: 'WebGL',
    inputType: 'image_tensor',
    outputType: 'image_tensor',
    defaultParams: { clipLimit: 2.0, tileGrid: 8 },
  },
  {
    kind: 'yolov11_obb',
    label: 'Spectral & OBB Detector',
    subtitle: 'Pixel anomaly + GPU worker dispatch',
    category: 'ai',
    executor: 'WebGL',
    inputType: 'image_tensor',
    outputType: 'vector_geojson',
    defaultParams: { model: 'spectral-contrast-v1', tileSize: 640, overlap: 20 },
  },
  {
    kind: 'sam2_seg',
    label: 'Spectral Land-Water Mask',
    subtitle: 'NDVI / NDWI binary segmentation',
    category: 'ai',
    executor: 'WebGL',
    inputType: 'image_tensor',
    outputType: 'vector_geojson',
    defaultParams: { model: 'ndwi-ndvi-mask', maskThreshold: 0.24 },
  },
  {
    kind: 'nms_post',
    label: 'Non-Maximum Suppression (NMS)',
    subtitle: 'Turf IoU overlap deduplication',
    category: 'gis',
    executor: 'CPU Worker',
    inputType: 'vector_geojson',
    outputType: 'vector_geojson',
    defaultParams: { iou: 0.45 },
  },
  {
    kind: 'affine_proj',
    label: 'Affine Geo-Projection',
    subtitle: 'Reproject features to CRS',
    category: 'gis',
    executor: 'CPU Worker',
    inputType: 'vector_geojson',
    outputType: 'vector_geojson',
    defaultParams: { outputCrs: 'EPSG:4326' },
  },
  {
    kind: 'conf_area_filter',
    label: 'Confidence & Area Filter',
    subtitle: 'Threshold score & footprint',
    category: 'gis',
    executor: 'WebGL',
    inputType: 'vector_geojson',
    outputType: 'vector_geojson',
    defaultParams: { minConf: 0.65, minArea: 10 },
  },
  {
    kind: 'visual_render',
    label: 'Visual Layer Render',
    subtitle: 'Push layer to Interactive Map',
    category: 'output',
    executor: 'WebGL',
    inputType: 'vector_geojson',
    defaultParams: { layerName: 'Vector & Detection Overlay', autoPush: true },
  },
  {
    kind: 'postgis_sink',
    label: 'PostgreSQL & GeoJSON Sink',
    subtitle: 'Persist detections to DB',
    category: 'output',
    executor: 'CPU Worker',
    inputType: 'vector_geojson',
    defaultParams: { table: 'public.detections' },
  },
];

// Default structural template (references active user scene dynamically, no dummy data!)
const DEFAULT_TEMPLATE_PIPELINE: SavedPipeline = {
  id: 'tpl-spectral-osm-v1',
  name: 'Spectral & Vector Analysis',
  description: 'WebGL2 CLAHE + NDVI band math + real spectral anomaly detection persisted to PostgreSQL.',
  updatedAt: '',
  nodes: [
    {
      id: 'n-ingest',
      type: 'gisNode',
      position: { x: 40, y: 195 },
      data: {
        kind: 'scene_ingest',
        label: 'Scene Ingest (GeoTIFF)',
        category: 'input',
        executor: 'CPU Worker',
        outputType: 'raster_cog',
        params: { sceneId: '' },
        status: 'idle',
      },
    },
    {
      id: 'n-clip',
      type: 'gisNode',
      position: { x: 280, y: 210 },
      data: {
        kind: 'aoi_clip',
        label: 'AOI Clip',
        category: 'input',
        executor: 'WebGL',
        inputType: 'raster_cog',
        outputType: 'image_tensor',
        params: { epsg: 'EPSG:4326', roiId: '' },
        status: 'idle',
      },
    },
    {
      id: 'n-clahe',
      type: 'gisNode',
      position: { x: 520, y: 110 },
      data: {
        kind: 'clahe_enhance',
        label: 'CLAHE Enhancement',
        category: 'preprocess',
        executor: 'WebGL',
        inputType: 'image_tensor',
        outputType: 'image_tensor',
        params: { clipLimit: 1.8, tileGrid: 8 },
        status: 'idle',
      },
    },
    {
      id: 'n-ndvi',
      type: 'gisNode',
      position: { x: 520, y: 310 },
      data: {
        kind: 'ndvi_calc',
        label: 'NDVI Calculator',
        category: 'preprocess',
        executor: 'WebGL',
        inputType: 'image_tensor',
        outputType: 'image_tensor',
        params: { formula: '(B8-B4)/(B8+B4)' },
        status: 'idle',
      },
    },
    {
      id: 'n-yolo',
      type: 'gisNode',
      position: { x: 780, y: 120 },
      data: {
        kind: 'yolov11_obb',
        label: 'Spectral & OBB Detector',
        category: 'ai',
        executor: 'WebGL',
        inputType: 'image_tensor',
        outputType: 'vector_geojson',
        params: { model: 'spectral-contrast-v1', tileSize: 640, overlap: 20 },
        status: 'idle',
      },
    },
    {
      id: 'n-filter',
      type: 'gisNode',
      position: { x: 1050, y: 165 },
      data: {
        kind: 'conf_area_filter',
        label: 'Confidence & Area Filter',
        category: 'gis',
        executor: 'WebGL',
        inputType: 'vector_geojson',
        outputType: 'vector_geojson',
        params: { minConf: 0.65, minArea: 10 },
        status: 'idle',
      },
    },
    {
      id: 'n-render',
      type: 'gisNode',
      position: { x: 1310, y: 115 },
      data: {
        kind: 'visual_render',
        label: 'Visual Layer Render',
        category: 'output',
        executor: 'WebGL',
        inputType: 'vector_geojson',
        params: { layerName: 'Vector & Detection Overlay', autoPush: true },
        status: 'idle',
      },
    },
    {
      id: 'n-postgis',
      type: 'gisNode',
      position: { x: 1310, y: 265 },
      data: {
        kind: 'postgis_sink',
        label: 'PostgreSQL & GeoJSON Sink',
        category: 'output',
        executor: 'CPU Worker',
        inputType: 'vector_geojson',
        params: { table: 'public.detections' },
        status: 'idle',
      },
    },
  ],
  edges: [
    { id: 'e-1', source: 'n-ingest', target: 'n-clip', data: { portType: 'raster_cog' } },
    { id: 'e-2', source: 'n-clip', target: 'n-clahe', data: { portType: 'image_tensor' } },
    { id: 'e-3', source: 'n-clip', target: 'n-ndvi', data: { portType: 'image_tensor' } },
    { id: 'e-4', source: 'n-clahe', target: 'n-yolo', data: { portType: 'image_tensor' } },
    { id: 'e-5', source: 'n-yolo', target: 'n-filter', data: { portType: 'vector_geojson' } },
    { id: 'e-6', source: 'n-filter', target: 'n-render', data: { portType: 'vector_geojson' } },
    { id: 'e-7', source: 'n-filter', target: 'n-postgis', data: { portType: 'vector_geojson' } },
  ],
};

function hydrateEdges(raw: SavedPipeline['edges'] | undefined, animated = false): GisFlowEdge[] {
  const list = Array.isArray(raw) ? raw : [];
  return list.map((e) => {
    const portType: PortDataType = e.data?.portType ?? 'image_tensor';
    return {
      ...e,
      type: 'default',
      animated,
      data: { portType },
      style: {
        stroke: PORT_COLORS[portType],
        strokeWidth: 2,
      },
    };
  });
}

function hydrateNodes(raw: SavedPipeline['nodes'] | undefined): GisFlowNode[] {
  const list = Array.isArray(raw) ? raw : [];
  return list.map((n) => ({
    ...n,
    type: 'gisNode',
    data: { ...(n.data ?? {}), params: { ...(n.data?.params ?? {}) } },
  }));
}

interface WorkflowState {
  pipelines: SavedPipeline[];
  activePipelineId: string;
  pipelineName: string;
  nodes: GisFlowNode[];
  edges: GisFlowEdge[];
  selectedNodeId: string | null;
  previewOpen: boolean;
  previewOverlayOn: boolean;
  previewExpanded: boolean;
  isExecuting: boolean;
  executionStatusText: string;
  lastExecutionMs: number | null;
  nodeSearchQuery: string;

  hydratePipelines: (saved: SavedPipeline[]) => void;
  onNodesChange: (changes: NodeChangeset<GisFlowNode>) => void;
  onEdgesChange: (changes: EdgeChangeset<GisFlowEdge>) => void;
  connectNodes: (connection: Connection) => { ok: boolean; reason?: string };
  isValidPortConnection: (connection: Connection | Edge) => boolean;
  addNodeFromTemplate: (kind: WorkflowNodeKind, position: { x: number; y: number }) => GisFlowNode;
  removeNode: (nodeId: string) => void;
  updateNodeParam: (nodeId: string, key: string, value: number | string | boolean) => void;
  setNodeStatus: (nodeId: string, status: WorkflowNodeData['status'], executionMs?: number) => void;
  resetAllNodeStatuses: () => void;
  setEdgesAnimated: (animated: boolean, activeSourceId?: string) => void;

  setSelectedNodeId: (id: string | null) => void;
  setPreviewOpen: (open: boolean) => void;
  setPreviewOverlayOn: (on: boolean) => void;
  setPreviewExpanded: (expanded: boolean) => void;
  setNodeSearchQuery: (q: string) => void;
  setExecutionState: (running: boolean, text: string, lastMs?: number | null) => void;

  loadPipeline: (pipelineId: string) => void;
  saveCurrentPipeline: (customName?: string) => Promise<SavedPipeline>;
  autoLayoutDagre: () => void;
  setIngestSceneId: (sceneId: string) => void;
  exportDagJson: () => string;
  importDagJson: (jsonStr: string) => { ok: boolean; error?: string };
}

export const useWorkflowStore = create<WorkflowState>((set, get) => ({
  pipelines: [DEFAULT_TEMPLATE_PIPELINE],
  activePipelineId: DEFAULT_TEMPLATE_PIPELINE.id,
  pipelineName: DEFAULT_TEMPLATE_PIPELINE.name,
  nodes: hydrateNodes(DEFAULT_TEMPLATE_PIPELINE.nodes),
  edges: hydrateEdges(DEFAULT_TEMPLATE_PIPELINE.edges),
  selectedNodeId: 'n-ndvi',
  previewOpen: true,
  previewOverlayOn: true,
  previewExpanded: false,
  isExecuting: false,
  executionStatusText: 'Ready',
  lastExecutionMs: null,
  nodeSearchQuery: '',

  hydratePipelines: (saved) => {
    const merged = saved.length > 0 ? saved : [DEFAULT_TEMPLATE_PIPELINE];
    const first = merged[0];
    set({
      pipelines: merged,
      activePipelineId: first.id,
      pipelineName: first.name,
      nodes: hydrateNodes(first.nodes),
      edges: hydrateEdges(first.edges),
      selectedNodeId: first.nodes[0]?.id ?? null,
    });
  },

  onNodesChange: (changes) => set((s) => ({ nodes: changes.applyTo(s.nodes) })),
  onEdgesChange: (changes) => set((s) => ({ edges: changes.applyTo(s.edges) })),

  isValidPortConnection: (connection) => {
    const { nodes, edges } = get();
    if (!connection.source || !connection.target || connection.source === connection.target) return false;
    const srcNode = nodes.find((n) => n.id === connection.source);
    const tgtNode = nodes.find((n) => n.id === connection.target);
    if (!srcNode || !tgtNode) return false;
    if (!srcNode.data.outputType || !tgtNode.data.inputType) return false;
    if (srcNode.data.outputType !== tgtNode.data.inputType) return false;
    if (edges.some((e) => e.source === connection.source && e.target === connection.target)) return false;

    const visited = new Set<string>();
    const stack = [connection.target];
    while (stack.length > 0) {
      const curr = stack.pop()!;
      if (curr === connection.source) return false;
      if (visited.has(curr)) continue;
      visited.add(curr);
      for (const e of edges) {
        if (e.source === curr) stack.push(e.target);
      }
    }
    return true;
  },

  connectNodes: (connection) => {
    const { nodes, edges, isValidPortConnection } = get();
    const srcNode = nodes.find((n) => n.id === connection.source);
    const tgtNode = nodes.find((n) => n.id === connection.target);
    if (!srcNode || !tgtNode) return { ok: false, reason: 'Missing source or target node.' };
    if (srcNode.data.outputType !== tgtNode.data.inputType) {
      return {
        ok: false,
        reason: `Port type mismatch: cannot connect ${srcNode.data.outputType ?? 'none'} → ${tgtNode.data.inputType ?? 'none'}.`,
      };
    }
    if (!isValidPortConnection(connection)) {
      return { ok: false, reason: 'Connection rejected: duplicate link or cycle detected.' };
    }
    const portType = srcNode.data.outputType!;
    const newEdge: GisFlowEdge = {
      id: `e-${srcNode.id}-${tgtNode.id}-${Date.now()}`,
      source: srcNode.id,
      target: tgtNode.id,
      sourceHandle: connection.sourceHandle ?? undefined,
      targetHandle: connection.targetHandle ?? undefined,
      type: 'default',
      data: { portType },
      style: { stroke: PORT_COLORS[portType], strokeWidth: 2 },
    };
    set({ edges: addEdge(newEdge, edges) });
    return { ok: true };
  },

  addNodeFromTemplate: (kind, position) => {
    const tpl = NODE_LIBRARY_TEMPLATES.find((t) => t.kind === kind)!;
    const id = `n-${kind}-${Date.now().toString(36)}`;
    const node: GisFlowNode = {
      id,
      type: 'gisNode',
      position,
      data: {
        kind: tpl.kind,
        label: tpl.label,
        category: tpl.category,
        executor: tpl.executor,
        inputType: tpl.inputType,
        outputType: tpl.outputType,
        params: { ...tpl.defaultParams },
        status: 'idle',
      },
    };
    set((s) => ({ nodes: [...s.nodes, node], selectedNodeId: id }));
    return node;
  },

  removeNode: (nodeId) =>
    set((s) => ({
      nodes: s.nodes.filter((n) => n.id !== nodeId),
      edges: s.edges.filter((e) => e.source !== nodeId && e.target !== nodeId),
      selectedNodeId: s.selectedNodeId === nodeId ? null : s.selectedNodeId,
    })),

  updateNodeParam: (nodeId, key, value) =>
    set((s) => ({
      nodes: s.nodes.map((n) =>
        n.id === nodeId
          ? { ...n, data: { ...n.data, params: { ...n.data.params, [key]: value } } }
          : n
      ),
    })),

  setNodeStatus: (nodeId, status, executionMs) =>
    set((s) => ({
      nodes: s.nodes.map((n) =>
        n.id === nodeId
          ? {
              ...n,
              data: {
                ...n.data,
                status,
                executionMs: executionMs !== undefined ? executionMs : n.data.executionMs,
              },
            }
          : n
      ),
    })),

  resetAllNodeStatuses: () =>
    set((s) => ({
      nodes: s.nodes.map((n) => ({
        ...n,
        data: { ...n.data, status: 'idle', executionMs: undefined },
      })),
      edges: s.edges.map((e) => ({ ...e, animated: false })),
    })),

  setEdgesAnimated: (animated, activeSourceId) =>
    set((s) => ({
      edges: s.edges.map((e) => ({
        ...e,
        animated: activeSourceId ? e.source === activeSourceId && animated : animated,
      })),
    })),

  setSelectedNodeId: (id) => set({ selectedNodeId: id }),
  setPreviewOpen: (open) => set({ previewOpen: open }),
  setPreviewOverlayOn: (on) => set({ previewOverlayOn: on }),
  setPreviewExpanded: (expanded) => set({ previewExpanded: expanded }),
  setNodeSearchQuery: (q) => set({ nodeSearchQuery: q }),
  setExecutionState: (running, text, lastMs) =>
    set((s) => ({
      isExecuting: running,
      executionStatusText: text,
      lastExecutionMs: lastMs !== undefined ? lastMs : s.lastExecutionMs,
    })),

  loadPipeline: (pipelineId) => {
    const found = get().pipelines.find((p) => p.id === pipelineId);
    if (!found) return;
    set({
      activePipelineId: found.id,
      pipelineName: found.name,
      nodes: hydrateNodes(found.nodes),
      edges: hydrateEdges(found.edges),
      selectedNodeId: found.nodes[0]?.id ?? null,
      executionStatusText: 'Ready',
      isExecuting: false,
    });
  },

  saveCurrentPipeline: async (customName) => {
    const { pipelines, activePipelineId, pipelineName, nodes, edges } = get();
    const name = (customName ?? pipelineName).trim() || 'Pipeline';
    const serialized: SavedPipeline = {
      id: activePipelineId,
      name,
      description: `${nodes.length} nodes · ${edges.length} edges`,
      updatedAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
      nodes: nodes.map((n) => ({
        id: n.id,
        type: 'gisNode',
        position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
        data: { ...n.data, status: 'idle', params: { ...n.data.params } },
      })),
      edges: edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle ?? null,
        targetHandle: e.targetHandle ?? null,
        data: { portType: e.data?.portType ?? 'image_tensor' },
      })),
    };

    try {
      await apiJson('/api/pipelines', {
        method: 'POST',
        body: JSON.stringify({
          id: serialized.id,
          name: serialized.name,
          description: serialized.description,
          nodes: serialized.nodes,
          edges: serialized.edges,
        }),
      });
    } catch {
      // keep local state if unauthenticated
    }

    const exists = pipelines.some((p) => p.id === activePipelineId);
    set({
      pipelineName: name,
      pipelines: exists
        ? pipelines.map((p) => (p.id === activePipelineId ? serialized : p))
        : [serialized, ...pipelines],
    });
    return serialized;
  },

  autoLayoutDagre: () => {
    const { nodes, edges } = get();
    const g = new dagre.graphlib.Graph();
    g.setDefaultEdgeLabel(() => ({}));
    g.setGraph({ rankdir: 'LR', ranksep: 72, nodesep: 42, marginx: 40, marginy: 40 });

    const getSize = (kind: WorkflowNodeKind): { w: number; h: number } => {
      if (kind === 'yolov11_obb' || kind === 'sam2_seg' || kind === 'scene_ingest') return { w: 236, h: 170 };
      if (kind === 'conf_area_filter') return { w: 224, h: 146 };
      return { w: 214, h: 112 };
    };

    nodes.forEach((n) => {
      const sz = getSize(n.data.kind);
      g.setNode(n.id, { width: sz.w, height: sz.h });
    });
    edges.forEach((e) => g.setEdge(e.source, e.target));
    dagre.layout(g);

    const laidOut = nodes.map((n) => {
      const pos = g.node(n.id);
      const sz = getSize(n.data.kind);
      return {
        ...n,
        position: { x: Math.round(pos.x - sz.w / 2), y: Math.round(pos.y - sz.h / 2) },
      };
    });
    set({ nodes: laidOut });
  },

  setIngestSceneId: (sceneId) =>
    set((s) => ({
      nodes: s.nodes.map((n) =>
        n.data.kind === 'scene_ingest'
          ? { ...n, data: { ...n.data, params: { ...n.data.params, sceneId } } }
          : n
      ),
    })),

  exportDagJson: () => {
    const { activePipelineId, pipelineName, nodes, edges } = get();
    return JSON.stringify(
      {
        schema: 'webgis.dag.v2',
        exportedAt: new Date().toISOString(),
        pipeline: { id: activePipelineId, name: pipelineName, nodes, edges },
      },
      null,
      2
    );
  },

  importDagJson: (jsonStr) => {
    try {
      const parsed = JSON.parse(jsonStr);
      const pipe: SavedPipeline = parsed.pipeline ?? parsed;
      if (!Array.isArray(pipe.nodes) || !Array.isArray(pipe.edges)) {
        return { ok: false, error: 'Invalid DAG JSON: missing nodes or edges array.' };
      }
      const newId = `pipe_${Date.now().toString(36)}`;
      const imported: SavedPipeline = {
        ...pipe,
        id: newId,
        name: pipe.name || 'Imported Pipeline',
        updatedAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
      };
      set((s) => ({
        pipelines: [imported, ...s.pipelines],
        activePipelineId: newId,
        pipelineName: imported.name,
        nodes: hydrateNodes(imported.nodes),
        edges: hydrateEdges(imported.edges),
        selectedNodeId: imported.nodes[0]?.id ?? null,
      }));
      return { ok: true };
    } catch {
      return { ok: false, error: 'Failed to parse JSON file.' };
    }
  },
}));
