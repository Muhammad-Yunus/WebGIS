import React, { useMemo, useState } from 'react';
import { ArrowUpDown, Check, Crosshair, Search, X } from 'lucide-react';
import { useMapStore } from '../../stores/useMapStore';
import { CLASS_COLORS, type DetectionFeature } from '../../types/geospatial';

interface AttributeTableDrawerProps {
  features: DetectionFeature[];
}

type SortKey = 'displayCode' | 'classLabel' | 'confidence' | 'areaSqm' | 'verifiedStatus';

export const AttributeTableDrawer: React.FC<AttributeTableDrawerProps> = ({ features }) => {
  const {
    attributeTableOpen,
    setAttributeTableOpen,
    selectedFeatureId,
    setSelectedFeatureId,
    setFeatureVerification,
    requestFlyTo,
  } = useMapStore();

  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('confidence');
  const [sortAsc, setSortAsc] = useState(false);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? features.filter(
          (f) =>
            f.displayCode.toLowerCase().includes(q) ||
            f.classLabel.toLowerCase().includes(q) ||
            f.verifiedStatus.toLowerCase().includes(q)
        )
      : features;
    return [...list].sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      if (typeof av === 'number' && typeof bv === 'number') {
        return sortAsc ? av - bv : bv - av;
      }
      return sortAsc ? String(av).localeCompare(String(bv)) : String(bv).localeCompare(String(av));
    });
  }, [features, query, sortKey, sortAsc]);

  if (!attributeTableOpen) return null;

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortAsc((v) => !v);
    else {
      setSortKey(key);
      setSortAsc(key === 'displayCode' || key === 'classLabel');
    }
  };

  return (
    <div className="h-[224px] shrink-0 bg-bg-surface border-t border-border-subtle flex flex-col z-20">
      {/* Toolbar */}
      <div className="h-9 px-3 border-b border-border-subtle flex items-center justify-between gap-3 shrink-0 bg-bg-base">
        <div className="flex items-center gap-2.5">
          <span className="text-[12px] font-semibold text-text-primary">Attribute Table</span>
          <span className="text-[11px] font-mono tabular-nums text-text-muted">
            {rows.length} of {features.length} features inside ROI
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-text-muted absolute left-2 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter ID, class, status..."
              className="h-6 w-48 pl-7 pr-2 rounded bg-bg-elevated border border-border-subtle text-[11px] text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-focus"
            />
          </div>
          <button
            onClick={() => setAttributeTableOpen(false)}
            title="Close attribute table"
            className="w-6 h-6 rounded flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-bg-elevated cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Table body */}
      <div className="flex-1 overflow-auto">
        <table className="w-full text-left border-collapse text-[11.5px]">
          <thead className="sticky top-0 bg-bg-base text-text-muted border-b border-border-subtle z-10">
            <tr>
              <th className="py-1.5 px-3 font-medium">
                <button onClick={() => toggleSort('displayCode')} className="inline-flex items-center gap-1 hover:text-text-primary cursor-pointer">
                  Object ID <ArrowUpDown className="w-3 h-3 opacity-60" />
                </button>
              </th>
              <th className="py-1.5 px-3 font-medium">
                <button onClick={() => toggleSort('classLabel')} className="inline-flex items-center gap-1 hover:text-text-primary cursor-pointer">
                  Class <ArrowUpDown className="w-3 h-3 opacity-60" />
                </button>
              </th>
              <th className="py-1.5 px-3 font-medium text-right">
                <button onClick={() => toggleSort('confidence')} className="inline-flex items-center gap-1 hover:text-text-primary ml-auto cursor-pointer">
                  Confidence <ArrowUpDown className="w-3 h-3 opacity-60" />
                </button>
              </th>
              <th className="py-1.5 px-3 font-medium text-right">
                <button onClick={() => toggleSort('areaSqm')} className="inline-flex items-center gap-1 hover:text-text-primary ml-auto cursor-pointer">
                  Area (sqm) <ArrowUpDown className="w-3 h-3 opacity-60" />
                </button>
              </th>
              <th className="py-1.5 px-3 font-medium text-right">Heading</th>
              <th className="py-1.5 px-3 font-medium">
                <button onClick={() => toggleSort('verifiedStatus')} className="inline-flex items-center gap-1 hover:text-text-primary cursor-pointer">
                  HITL Status <ArrowUpDown className="w-3 h-3 opacity-60" />
                </button>
              </th>
              <th className="py-1.5 px-3 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle">
            {rows.map((f) => {
              const selected = selectedFeatureId === f.id;
              return (
                <tr
                  key={f.id}
                  onClick={() => {
                    setSelectedFeatureId(f.id);
                    requestFlyTo(f.centroid, 17.3);
                  }}
                  className={`h-8 cursor-pointer transition-colors ${
                    selected ? 'bg-accent-focus/12 text-text-primary' : 'hover:bg-bg-elevated text-text-primary'
                  }`}
                >
                  <td className="px-3 font-mono text-[11px] font-medium text-text-primary">{f.displayCode}</td>
                  <td className="px-3">
                    <span className="font-medium" style={{ color: CLASS_COLORS[f.classLabel].hex }}>
                      {f.classLabel}
                    </span>
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums">{(f.confidence * 100).toFixed(1)}%</td>
                  <td className="px-3 text-right font-mono tabular-nums">{f.areaSqm.toLocaleString()}</td>
                  <td className="px-3 text-right font-mono tabular-nums text-text-muted">{f.orientationDeg}°</td>
                  <td className="px-3 capitalize text-[11px]">
                    <span
                      className={
                        f.verifiedStatus === 'approved'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : f.verifiedStatus === 'rejected'
                            ? 'text-rose-500'
                            : 'text-text-muted'
                      }
                    >
                      {f.verifiedStatus}
                    </span>
                  </td>
                  <td className="px-3 text-right">
                    <div className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                      <button
                        onClick={() => {
                          setSelectedFeatureId(f.id);
                          requestFlyTo(f.centroid, 17.5);
                        }}
                        title="Fly to object"
                        className="p-1 rounded text-text-muted hover:text-accent-focus-text hover:bg-bg-elevated-hover cursor-pointer"
                      >
                        <Crosshair className="w-3 h-3" />
                      </button>
                      <button
                        onClick={() => setFeatureVerification(f.id, 'approved')}
                        title="Approve"
                        className="p-1 rounded text-text-muted hover:text-emerald-500 hover:bg-emerald-500/15 cursor-pointer"
                      >
                        <Check className="w-3 h-3" />
                      </button>
                      <button
                        onClick={() => setFeatureVerification(f.id, 'rejected')}
                        title="Reject"
                        className="p-1 rounded text-text-muted hover:text-rose-500 hover:bg-rose-500/15 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={7} className="py-8 text-center text-text-muted">
                  No features match the current search or ROI filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
