import React, { useCallback, useMemo, useRef } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
} from '@xyflow/react';
import {
  Download,
  GitBranch,
  Loader2,
  Play,
  Save,
  Upload,
} from 'lucide-react';
import { executeWorkflowDag } from '../../services/hybridAdapter';
import { useConnectionStore } from '../../stores/useConnectionStore';
import { useWorkflowStore } from '../../stores/useWorkflowStore';
import type { WorkflowNodeKind } from '../../types/geospatial';
import { GisCustomNode } from './GisCustomNode';
import { NodeLibrarySidebar } from './NodeLibrarySidebar';
import { NodeMapPreviewWidget } from './NodeMapPreviewWidget';

const StudioCanvasInner: React.FC = () => {
  const {
    pipelines,
    activePipelineId,
    nodes,
    edges,
    onNodesChange,
    onEdgesChange,
    connectNodes,
    isValidPortConnection,
    addNodeFromTemplate,
    setSelectedNodeId,
    autoLayoutDagre,
    loadPipeline,
    saveCurrentPipeline,
    exportDagJson,
    importDagJson,
    isExecuting,
    executionStatusText,
  } = useWorkflowStore();

  const showToast = useConnectionStore((s) => s.showToast);
  const theme = useConnectionStore((s) => s.theme);
  const { screenToFlowPosition, fitView } = useReactFlow();
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const nodeTypes = useMemo(() => ({ gisNode: GisCustomNode }), []);

  const handleConnect = useCallback(
    (connection: Connection) => {
      const res = connectNodes(connection);
      if (!res.ok && res.reason) {
        showToast(res.reason, 'warn');
      }
    },
    [connectNodes, showToast]
  );

  const handleDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();
      const kind = event.dataTransfer.getData('application/webgis-node') as WorkflowNodeKind;
      if (!kind) return;
      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      const created = addNodeFromTemplate(kind, { x: Math.round(position.x - 100), y: Math.round(position.y - 40) });
      showToast(`Added "${created.data.label}" node.`, 'info');
    },
    [screenToFlowPosition, addNodeFromTemplate, showToast]
  );

  const handleQuickAdd = useCallback(
    (kind: WorkflowNodeKind) => {
      const offset = (nodes.length % 5) * 34;
      const created = addNodeFromTemplate(kind, { x: 420 + offset, y: 180 + offset });
      showToast(`Added "${created.data.label}" to canvas.`, 'info');
    },
    [nodes.length, addNodeFromTemplate, showToast]
  );

  const handleAutoLayout = () => {
    autoLayoutDagre();
    setTimeout(() => fitView({ padding: 0.14, duration: 350 }), 30);
    showToast('Applied Dagre left-to-right auto-layout.', 'info');
  };

  const handleSaveExport = () => {
    const json = exportDagJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activePipelineId}.dag.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1200);
    showToast('Saved pipeline and downloaded DAG JSON.', 'success');
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const res = importDagJson(text);
    if (res.ok) {
      showToast(`Imported DAG from ${file.name}.`, 'success');
      setTimeout(() => fitView({ padding: 0.14, duration: 300 }), 40);
    } else {
      showToast(res.error ?? 'Import failed.', 'error');
    }
    e.target.value = '';
  };

  return (
    <div className="flex flex-1 min-w-0 h-full overflow-hidden bg-bg-base">
      {/* Main DAG Canvas Area */}
      <div className="relative flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        {/* Canvas Execution Top Bar */}
        <div className="h-11 px-3.5 border-b border-border-subtle bg-bg-surface flex items-center justify-between gap-3 shrink-0 z-20">
          <div className="flex items-center gap-2.5 min-w-0">
            <select
              value={activePipelineId}
              onChange={(e) => {
                loadPipeline(e.target.value);
                setTimeout(() => fitView({ padding: 0.14, duration: 300 }), 40);
              }}
              aria-label="Saved pipeline"
              className="h-7 px-2.5 rounded bg-bg-elevated border border-border-subtle text-[12px] font-medium text-text-primary focus:outline-none focus:border-accent-focus max-w-[240px] truncate"
            >
              {pipelines.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <span className="hidden lg:inline text-[11px] font-mono tabular-nums text-text-muted whitespace-nowrap">
              {nodes.length} nodes · {edges.length} edges
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => executeWorkflowDag()}
              disabled={isExecuting}
              className="h-8 px-3.5 rounded bg-accent-primary hover:bg-accent-primary-hover disabled:opacity-60 text-accent-primary-fg text-[12px] font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              {isExecuting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Executing...</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Run Pipeline</span>
                </>
              )}
            </button>

            <button
              onClick={handleAutoLayout}
              className="h-8 px-2.5 rounded border border-border-subtle bg-bg-elevated hover:bg-bg-elevated-hover text-text-primary text-[12px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <GitBranch className="w-3.5 h-3.5 text-accent-focus" />
              <span>Auto-Layout (Dagre)</span>
            </button>

            <button
              onClick={() => {
                void saveCurrentPipeline().then(() => {
                  showToast('Pipeline saved to PostgreSQL library.', 'success');
                });
              }}
              title="Save pipeline"
              className="h-8 px-2.5 rounded border border-border-subtle bg-bg-elevated hover:bg-bg-elevated-hover text-text-primary text-[12px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Save className="w-3.5 h-3.5 text-text-muted" />
              <span className="hidden xl:inline">Save</span>
            </button>

            <button
              onClick={handleSaveExport}
              title="Save & Export DAG JSON"
              className="h-8 px-2.5 rounded border border-border-subtle bg-bg-elevated hover:bg-bg-elevated-hover text-text-primary text-[12px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-text-muted" />
              <span className="hidden lg:inline">Export DAG JSON</span>
            </button>

            <button
              onClick={() => importInputRef.current?.click()}
              title="Import DAG JSON"
              className="h-8 w-8 rounded border border-border-subtle bg-bg-elevated hover:bg-bg-elevated-hover text-text-primary flex items-center justify-center transition-colors cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
            </button>
            <input
              ref={importInputRef}
              type="file"
              accept=".json"
              onChange={handleImportFile}
              className="hidden"
            />

            {/* Live Execution Telemetry Readout */}
            <div className="hidden md:flex items-center gap-2 h-8 px-2.5 rounded bg-bg-elevated border border-border-subtle text-[11px] font-mono tabular-nums text-text-primary max-w-[230px]">
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  isExecuting ? 'bg-emerald-500 animate-pulse' : 'bg-accent-focus'
                }`}
              />
              <span className="truncate">{executionStatusText}</span>
            </div>
          </div>
        </div>

        {/* React Flow Interactive Canvas */}
        <div
          className="relative flex-1 min-h-0 w-full"
          onDragOver={(e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
          }}
          onDrop={handleDrop}
        >
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={handleConnect}
            isValidConnection={isValidPortConnection}
            onNodeClick={(_, node) => setSelectedNodeId(node.id)}
            fitView
            fitViewOptions={{ padding: 0.14 }}
            minZoom={0.35}
            maxZoom={1.7}
            proOptions={{ hideAttribution: true }}
            deleteKeyCode={['Backspace', 'Delete']}
            className="bg-bg-base"
          >
            <Background
              variant={BackgroundVariant.Lines}
              gap={24}
              lineWidth={1}
              color={theme === 'dark' ? '#1C1C21' : '#E4E4E7'}
            />
            <Controls position="bottom-right" showInteractive={false} />
          </ReactFlow>

          {/* Bottom-Left Collapsible Map Preview Widget */}
          <NodeMapPreviewWidget />
        </div>
      </div>

      {/* Right Sidebar — Node Library (260px) */}
      <NodeLibrarySidebar onQuickAddNode={handleQuickAdd} />
    </div>
  );
};

export const WorkflowStudioPage: React.FC = () => (
  <ReactFlowProvider>
    <StudioCanvasInner />
  </ReactFlowProvider>
);
