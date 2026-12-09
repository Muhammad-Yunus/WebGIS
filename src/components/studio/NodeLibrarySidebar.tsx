import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Compass,
  Crop,
  Database,
  Filter,
  Grid2x2,
  Image as ImageIcon,
  Layers,
  Plus,
  ScanLine,
  Search,
  SlidersHorizontal,
  Sparkles,
  SplitSquareVertical,
} from 'lucide-react';
import { NODE_LIBRARY_TEMPLATES, useWorkflowStore } from '../../stores/useWorkflowStore';
import { PORT_COLORS, type WorkflowNodeData, type WorkflowNodeKind } from '../../types/geospatial';

interface NodeLibrarySidebarProps {
  onQuickAddNode: (kind: WorkflowNodeKind) => void;
}

const CATEGORIES: Array<{
  key: WorkflowNodeData['category'];
  title: string;
  headerBg: string;
}> = [
  { key: 'input', title: 'Inputs & Ingestion', headerBg: 'bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/20' },
  { key: 'preprocess', title: 'Image Pre-Processing', headerBg: 'bg-purple-500/12 text-purple-700 dark:text-purple-300 border-purple-500/20' },
  { key: 'ai', title: 'Deep Learning & CV', headerBg: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/20' },
  { key: 'gis', title: 'GIS Transformations', headerBg: 'bg-accent-primary/12 text-accent-focus-text border-accent-primary/25' },
  { key: 'output', title: 'Outputs & Integration', headerBg: 'bg-blue-500/12 text-blue-700 dark:text-blue-300 border-blue-500/20' },
];

function itemIcon(kind: WorkflowNodeKind): React.ReactNode {
  const cls = 'w-3.5 h-3.5 shrink-0';
  switch (kind) {
    case 'scene_ingest': return <ImageIcon className={`${cls} text-blue-500`} />;
    case 'aoi_clip': return <Crop className={`${cls} text-blue-500`} />;
    case 'band_split': return <SplitSquareVertical className={`${cls} text-purple-500`} />;
    case 'ndvi_calc': return <Sparkles className={`${cls} text-purple-500`} />;
    case 'clahe_enhance': return <SlidersHorizontal className={`${cls} text-purple-500`} />;
    case 'yolov11_obb': return <Grid2x2 className={`${cls} text-emerald-500`} />;
    case 'sam2_seg': return <ScanLine className={`${cls} text-emerald-500`} />;
    case 'nms_post': return <Compass className={`${cls} text-accent-focus-text`} />;
    case 'affine_proj': return <Compass className={`${cls} text-accent-focus-text`} />;
    case 'conf_area_filter': return <Filter className={`${cls} text-accent-focus-text`} />;
    case 'visual_render': return <Layers className={`${cls} text-accent-focus`} />;
    case 'postgis_sink': return <Database className={`${cls} text-accent-focus`} />;
  }
}

export const NodeLibrarySidebar: React.FC<NodeLibrarySidebarProps> = ({ onQuickAddNode }) => {
  const nodeSearchQuery = useWorkflowStore((s) => s.nodeSearchQuery);
  const setNodeSearchQuery = useWorkflowStore((s) => s.setNodeSearchQuery);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const grouped = useMemo(() => {
    const q = nodeSearchQuery.trim().toLowerCase();
    return CATEGORIES.map((cat) => ({
      ...cat,
      items: NODE_LIBRARY_TEMPLATES.filter(
        (t) =>
          t.category === cat.key &&
          (!q ||
            t.label.toLowerCase().includes(q) ||
            (t.subtitle?.toLowerCase().includes(q) ?? false) ||
            t.executor.toLowerCase().includes(q))
      ),
    })).filter((g) => g.items.length > 0);
  }, [nodeSearchQuery]);

  const onDragStart = (event: React.DragEvent, kind: WorkflowNodeKind) => {
    event.dataTransfer.setData('application/webgis-node', kind);
    event.dataTransfer.effectAllowed = 'move';
  };

  return (
    <aside className="w-[260px] shrink-0 h-full bg-bg-surface border-l border-border-subtle flex flex-col select-none z-20">
      <div className="h-10 px-3.5 border-b border-border-subtle flex items-center justify-between shrink-0">
        <h2 className="text-[13px] font-semibold text-text-primary tracking-tight">Node Library</h2>
        <span className="text-[10.5px] text-text-muted">Drag or click</span>
      </div>

      {/* Search */}
      <div className="p-2.5 border-b border-border-subtle shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={nodeSearchQuery}
            onChange={(e) => setNodeSearchQuery(e.target.value)}
            placeholder="Search nodes, executors..."
            className="w-full h-8 pl-8 pr-2.5 rounded bg-bg-elevated border border-border-subtle text-[12px] text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-focus"
          />
        </div>
      </div>

      {/* Categorized Draggable Palette */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
        {grouped.map((group) => {
          const isCollapsed = collapsed[group.key] && !nodeSearchQuery;
          return (
            <div key={group.key} className="rounded border border-border-subtle bg-bg-elevated overflow-hidden">
              <button
                onClick={() => setCollapsed((c) => ({ ...c, [group.key]: !c[group.key] }))}
                className={`w-full px-2.5 py-2 flex items-center justify-between text-[11.5px] font-semibold border-b border-transparent cursor-pointer ${group.headerBg} ${
                  !isCollapsed ? 'border-b-border-subtle' : ''
                }`}
              >
                <span className="truncate">{group.title}</span>
                {isCollapsed ? (
                  <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-75" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-75" />
                )}
              </button>

              {!isCollapsed && (
                <div className="divide-y divide-border-subtle bg-bg-surface">
                  {group.items.map((item) => (
                    <div
                      key={item.kind}
                      draggable
                      onDragStart={(e) => onDragStart(e, item.kind)}
                      onClick={() => onQuickAddNode(item.kind)}
                      title={`Drag onto canvas or click to add ${item.label}`}
                      className="group px-2.5 py-2 flex items-center justify-between gap-2 hover:bg-bg-elevated cursor-grab active:cursor-grabbing transition-colors"
                    >
                      <div className="flex items-start gap-2 min-w-0">
                        <span className="mt-0.5">{itemIcon(item.kind)}</span>
                        <div className="min-w-0">
                          <div className="text-[11.5px] font-medium text-text-primary truncate">
                            {item.label}
                          </div>
                          {item.subtitle && (
                            <div className="text-[10px] text-text-muted truncate">{item.subtitle}</div>
                          )}
                        </div>
                      </div>
                      <Plus className="w-3 h-3 text-text-muted group-hover:text-accent-focus-text shrink-0 transition-colors" />
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {grouped.length === 0 && (
          <div className="py-8 text-center text-[11.5px] text-text-muted">
            No nodes match "{nodeSearchQuery}".
          </div>
        )}
      </div>

      {/* Type-Safe Port Legend Footer */}
      <div className="px-3 py-2.5 border-t border-border-subtle bg-bg-base space-y-1.5 shrink-0">
        <div className="text-[10.5px] font-medium text-text-muted">Type-Safe Port Contracts</div>
        <div className="flex flex-col gap-1 text-[10.5px] font-mono">
          <div className="flex items-center gap-2 text-text-primary">
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: PORT_COLORS.raster_cog }} />
            <span>raster_cog</span>
            <span className="text-text-muted font-sans ml-auto">GeoTIFF</span>
          </div>
          <div className="flex items-center gap-2 text-text-primary">
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: PORT_COLORS.image_tensor }} />
            <span>image_tensor</span>
            <span className="text-text-muted font-sans ml-auto">Multi-band</span>
          </div>
          <div className="flex items-center gap-2 text-text-primary">
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: PORT_COLORS.vector_geojson }} />
            <span>vector_geojson</span>
            <span className="text-text-muted font-sans ml-auto">Polygons</span>
          </div>
        </div>
      </div>
    </aside>
  );
};
