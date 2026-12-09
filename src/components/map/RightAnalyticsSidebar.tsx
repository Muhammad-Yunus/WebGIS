import React, { useMemo, useState } from 'react';
import { Check, ChevronDown, Download, Loader2, MapPinned, RotateCcw, X } from 'lucide-react';
import { exportFeaturesAsGeoJSON, exportFeaturesAsWktCsv } from '../../services/hybridAdapter';
import { useConnectionStore } from '../../stores/useConnectionStore';
import { useMapStore } from '../../stores/useMapStore';
import {
  CLASS_COLORS,
  type DetectionClass,
  type DetectionFeature,
  type RoiPolygon,
  type SceneAsset,
} from '../../types/geospatial';

interface RightAnalyticsSidebarProps {
  scene: SceneAsset | null;
  filteredFeatures: DetectionFeature[];
  allRoiAnomalies: DetectionFeature[];
  visibleRois: RoiPolygon[];
  fetchingOsm: boolean;
  onFetchOsmVectors: () => void;
}

export const RightAnalyticsSidebar: React.FC<RightAnalyticsSidebarProps> = ({
  scene,
  filteredFeatures,
  allRoiAnomalies,
  visibleRois,
  fetchingOsm,
  onFetchOsmVectors,
}) => {
  const {
    confidenceThreshold,
    setConfidenceThreshold,
    areaMinSqm,
    areaMaxSqm,
    setAreaRange,
    hiddenClasses,
    toggleClassFilter,
    anomalyQueueFilter,
    setAnomalyQueueFilter,
    selectedFeatureId,
    setSelectedFeatureId,
    setFeatureVerification,
    requestFlyTo,
  } = useMapStore();

  const showToast = useConnectionStore((s) => s.showToast);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);

  const counts = useMemo(() => {
    const map: Record<DetectionClass, number> = {
      Building: 0,
      Vehicle: 0,
      Anomaly: 0,
      Vessel: 0,
    };
    for (const f of filteredFeatures) {
      map[f.classLabel]++;
    }
    return map;
  }, [filteredFeatures]);

  const queueItems = useMemo(() => {
    return allRoiAnomalies
      .filter((a) => {
        if (anomalyQueueFilter === 'all') return true;
        return a.verifiedStatus === anomalyQueueFilter;
      })
      .sort((a, b) => b.confidence - a.confidence);
  }, [allRoiAnomalies, anomalyQueueFilter]);

  const selectedFeature = useMemo(
    () =>
      filteredFeatures.find((f) => f.id === selectedFeatureId) ??
      allRoiAnomalies.find((a) => a.id === selectedFeatureId) ??
      null,
    [filteredFeatures, allRoiAnomalies, selectedFeatureId]
  );

  const handleVerifySelected = async () => {
    if (selectedFeature) {
      await setFeatureVerification(selectedFeature.id, 'approved');
      showToast(`Approved ${selectedFeature.displayCode} (${(selectedFeature.confidence * 100).toFixed(1)}%).`, 'success');
      return;
    }
    const nextPending = allRoiAnomalies.find((a) => a.verifiedStatus === 'unverified');
    if (nextPending) {
      setSelectedFeatureId(nextPending.id);
      await setFeatureVerification(nextPending.id, 'approved');
      requestFlyTo(nextPending.centroid, 17.4);
      showToast(`Verified ${nextPending.displayCode}.`, 'success');
    } else {
      showToast('No unverified detections inside active ROI.', 'info');
    }
  };

  const handleCardClick = (item: DetectionFeature) => {
    setSelectedFeatureId(item.id);
    requestFlyTo(item.centroid, 17.5);
  };

  const minPct = (areaMinSqm / 1000) * 100;
  const maxPct = (areaMaxSqm / 1000) * 100;

  return (
    <aside className="w-[300px] shrink-0 h-full bg-bg-surface border-l border-border-subtle flex flex-col select-none z-20">
      {/* Header */}
      <div className="h-10 px-3.5 border-b border-border-subtle flex items-center justify-between shrink-0">
        <h2 className="text-[13px] font-semibold text-text-primary tracking-tight">AI Analytics &amp; Inspector</h2>
        <span className="text-[11px] font-mono tabular-nums text-text-muted">
          {filteredFeatures.length} obj
        </span>
      </div>

      {/* Scrollable content */}
      <div className="flex-1 overflow-y-auto divide-y divide-border-subtle">
        {/* Section 1: Detected Objects Summary */}
        <section className="p-3.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-text-muted">Detected Objects (Inside ROI)</span>
            {hiddenClasses.length > 0 && (
              <button
                onClick={() => hiddenClasses.forEach((c) => toggleClassFilter(c))}
                className="text-[10.5px] text-accent-focus-text hover:underline flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-2.5 h-2.5" />
                Reset
              </button>
            )}
          </div>

          <div className="space-y-1">
            {(['Building', 'Vehicle', 'Anomaly', 'Vessel'] as DetectionClass[]).map((cls) => {
              const hidden = hiddenClasses.includes(cls);
              const meta = CLASS_COLORS[cls];
              return (
                <button
                  key={cls}
                  onClick={() => toggleClassFilter(cls)}
                  title={hidden ? `Show ${meta.label}` : `Hide ${meta.label}`}
                  className={`w-full px-2.5 py-1.5 rounded flex items-center justify-between text-[12.5px] transition-colors cursor-pointer ${
                    hidden
                      ? 'bg-bg-elevated/45 text-text-muted/60 line-through'
                      : 'bg-bg-elevated hover:bg-bg-elevated-hover text-text-primary'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <span
                      className="w-2.5 h-2.5 rounded-[2px] shrink-0 transition-opacity"
                      style={{ backgroundColor: meta.hex, opacity: hidden ? 0.25 : 1 }}
                    />
                    <span>{meta.label}</span>
                  </span>
                  <span className="font-mono tabular-nums font-medium text-text-primary">
                    {counts[cls]}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Section 2: Client-Side Instant Filters */}
        <section className="p-3.5 space-y-4">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12px]">
              <label htmlFor="conf-slider" className="font-medium text-text-muted">
                Confidence Threshold
              </label>
              <span className="font-mono tabular-nums text-text-primary font-semibold">
                {confidenceThreshold.toFixed(2)}
              </span>
            </div>
            <input
              id="conf-slider"
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={confidenceThreshold}
              onChange={(e) => setConfidenceThreshold(Number(e.target.value))}
              style={{ '--slider-progress': `${Math.round(confidenceThreshold * 100)}%` } as React.CSSProperties}
              className="gis-slider w-full"
            />
            <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-text-muted">
              <span>0.00</span>
              <span>0.50</span>
              <span>1.00</span>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-[12px]">
              <span className="font-medium text-text-muted">Area Size Filter</span>
              <span className="font-mono tabular-nums text-text-primary text-[11px]">
                {areaMinSqm} – {areaMaxSqm >= 1000 ? '1,000+' : areaMaxSqm} sqm
              </span>
            </div>

            <div className="relative h-5 flex items-center">
              <div className="absolute top-1/2 -translate-y-1/2 left-0 right-0 h-1 rounded-full bg-border-strong" />
              <div
                className="absolute top-1/2 -translate-y-1/2 h-1 rounded bg-accent-focus"
                style={{ left: `${minPct}%`, right: `${100 - maxPct}%` }}
              />
              <input
                type="range"
                min={0}
                max={1000}
                step={5}
                value={areaMinSqm}
                aria-label="Minimum area size in square meters"
                onChange={(e) => setAreaRange(Math.min(Number(e.target.value), areaMaxSqm - 10), areaMaxSqm)}
                className="gis-dual-thumb absolute top-1/2 -translate-y-1/2 left-0 w-full z-10"
              />
              <input
                type="range"
                min={0}
                max={1000}
                step={5}
                value={areaMaxSqm}
                aria-label="Maximum area size in square meters"
                onChange={(e) => setAreaRange(areaMinSqm, Math.max(Number(e.target.value), areaMinSqm + 10))}
                className="gis-dual-thumb absolute top-1/2 -translate-y-1/2 left-0 w-full z-20"
              />
            </div>

            <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-text-muted">
              <span>{areaMinSqm} sqm</span>
              <span>{areaMaxSqm >= 1000 ? '1,000+ sqm' : `${areaMaxSqm} sqm`}</span>
            </div>
          </div>
        </section>

        {/* Section 3: Anomaly Queue (HITL Verification) */}
        <section className="p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-text-muted">Anomaly Queue (HITL)</span>
            <span className="text-[11px] font-mono tabular-nums text-text-muted">
              {allRoiAnomalies.filter((a) => a.verifiedStatus === 'approved').length}/{allRoiAnomalies.length} ok
            </span>
          </div>

          <div className="grid grid-cols-4 gap-0.5 p-0.5 rounded bg-bg-base border border-border-subtle">
            {(
              [
                ['all', 'All'],
                ['unverified', 'Pending'],
                ['approved', 'Valid'],
                ['rejected', 'Reject'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setAnomalyQueueFilter(key)}
                className={`py-1 rounded-[3px] text-[10.5px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  anomalyQueueFilter === key
                    ? 'bg-bg-surface text-accent-focus-text shadow-xs'
                    : 'text-text-muted hover:text-text-primary'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {queueItems.length === 0 ? (
            <div className="py-5 px-3 rounded border border-dashed border-border-subtle text-center space-y-2.5">
              <p className="text-[11.5px] text-text-muted">
                {scene
                  ? 'Run the spectral pipeline or fetch live OpenStreetMap vectors to populate detections.'
                  : 'Import or upload a scene to begin geospatial inspection.'}
              </p>
              {scene && (
                <button
                  onClick={onFetchOsmVectors}
                  disabled={fetchingOsm}
                  className="h-7 px-2.5 mx-auto rounded border border-border-subtle bg-bg-elevated hover:bg-bg-elevated-hover text-[11px] font-medium text-text-primary flex items-center gap-1.5 cursor-pointer"
                >
                  {fetchingOsm ? (
                    <Loader2 className="w-3 h-3 animate-spin text-accent-focus" />
                  ) : (
                    <MapPinned className="w-3 h-3 text-accent-focus" />
                  )}
                  <span>Fetch OSM Vectors</span>
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {queueItems.map((item) => {
                const isSelected = selectedFeatureId === item.id;
                const isApproved = item.verifiedStatus === 'approved';
                const isRejected = item.verifiedStatus === 'rejected';
                return (
                  <div
                    key={item.id}
                    onClick={() => handleCardClick(item)}
                    className={`rounded border overflow-hidden cursor-pointer transition-colors bg-bg-elevated ${
                      isSelected
                        ? 'border-accent-focus ring-1 ring-accent-focus/40'
                        : isApproved
                          ? 'border-emerald-500/50'
                          : isRejected
                            ? 'border-border-subtle opacity-55'
                            : 'border-border-subtle hover:border-border-strong'
                    }`}
                  >
                    <div className="relative aspect-[4/3] bg-bg-base overflow-hidden">
                      {item.anomalyThumbUrl ? (
                        <img
                          src={item.anomalyThumbUrl}
                          alt={`Cropped raster patch for ${item.displayCode}`}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full bg-bg-elevated flex flex-col items-center justify-center text-[10px] font-mono text-text-muted px-1 text-center">
                          <span>{item.classLabel}</span>
                          <span className="text-[9px] text-text-muted">{item.areaSqm} sqm</span>
                        </div>
                      )}
                      <div className="absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-black/75 via-black/30 to-transparent" />
                      <div className="absolute bottom-1 right-1 flex items-center gap-1">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            void setFeatureVerification(item.id, isApproved ? 'unverified' : 'approved');
                          }}
                          title="Approve"
                          className={`w-5 h-5 rounded-[3px] flex items-center justify-center border transition-colors cursor-pointer ${
                            isApproved
                              ? 'bg-emerald-500 border-emerald-400 text-[#111113]'
                              : 'bg-bg-surface/90 border-border-strong text-emerald-500 hover:bg-emerald-500/20'
                          }`}
                        >
                          <Check className="w-3 h-3 stroke-[2.5]" />
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            void setFeatureVerification(item.id, isRejected ? 'unverified' : 'rejected');
                          }}
                          title="Reject"
                          className={`w-5 h-5 rounded-[3px] flex items-center justify-center border transition-colors cursor-pointer ${
                            isRejected
                              ? 'bg-rose-500 border-rose-400 text-white'
                              : 'bg-bg-surface/90 border-border-strong text-rose-500 hover:bg-rose-500/20'
                          }`}
                        >
                          <X className="w-3 h-3 stroke-[2.5]" />
                        </button>
                      </div>
                    </div>
                    <div className="px-2 py-1.5 flex items-center justify-between text-[11px] font-mono tabular-nums">
                      <span className="font-medium text-text-primary truncate">{item.displayCode}</span>
                      <span
                        className={
                          isApproved
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : isRejected
                              ? 'text-rose-500 line-through'
                              : 'text-accent-focus-text'
                        }
                      >
                        {Math.round(item.confidence * 100)}%
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Selected Feature Quick Readout */}
        {selectedFeature && (
          <section className="px-3.5 py-2.5 bg-bg-elevated/70 text-[11px] space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-text-primary">{selectedFeature.displayCode}</span>
              <span
                className="font-mono text-[10.5px]"
                style={{ color: CLASS_COLORS[selectedFeature.classLabel].hex }}
              >
                {selectedFeature.classLabel}
              </span>
            </div>
            <div className="flex items-center gap-2 font-mono tabular-nums text-text-muted">
              <span>Conf {(selectedFeature.confidence * 100).toFixed(1)}%</span>
              <span aria-hidden="true">·</span>
              <span>{selectedFeature.areaSqm} sqm</span>
              <span aria-hidden="true">·</span>
              <span className="capitalize text-text-primary">{selectedFeature.verifiedStatus}</span>
            </div>
          </section>
        )}
      </div>

      {/* Bottom Export Bar */}
      <div className="p-3.5 border-t border-border-subtle bg-bg-surface space-y-2 shrink-0 relative">
        <button
          onClick={() => void handleVerifySelected()}
          disabled={!scene || allRoiAnomalies.length === 0}
          className="w-full h-8 px-3 rounded border border-border-subtle bg-bg-elevated hover:bg-bg-elevated-hover disabled:opacity-40 text-text-primary text-[12px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
        >
          <Check className="w-3.5 h-3.5 text-accent-focus" />
          <span>{selectedFeature ? `Verify ${selectedFeature.displayCode}` : 'Verify Selected'}</span>
        </button>

        <div className="flex items-stretch gap-0.5 relative">
          <button
            disabled={!scene || filteredFeatures.length === 0}
            onClick={() =>
              scene && exportFeaturesAsGeoJSON(filteredFeatures, scene.name, visibleRois)
            }
            className="flex-1 h-9 px-3 rounded-l bg-accent-primary hover:bg-accent-primary-hover disabled:opacity-40 text-accent-primary-fg text-[12px] font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export GeoJSON / WKT</span>
          </button>
          <button
            disabled={!scene || filteredFeatures.length === 0}
            onClick={() => setExportMenuOpen((v) => !v)}
            aria-label="More export formats"
            className="w-8 h-9 rounded-r bg-accent-primary hover:bg-accent-primary-hover disabled:opacity-40 text-accent-primary-fg flex items-center justify-center transition-colors cursor-pointer"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>

          {exportMenuOpen && scene && (
            <div className="absolute bottom-11 right-0 w-56 rounded border border-border-subtle bg-bg-surface shadow-xl py-1 z-40">
              <button
                onClick={() => {
                  exportFeaturesAsGeoJSON(filteredFeatures, scene.name, visibleRois);
                  setExportMenuOpen(false);
                }}
                className="w-full px-3 py-2 text-left text-[12px] text-text-primary hover:bg-bg-elevated flex flex-col cursor-pointer"
              >
                <span className="font-medium">RFC 7946 GeoJSON (.geojson)</span>
                <span className="text-[10.5px] text-text-muted">EPSG:4326 clipped via Turf.js</span>
              </button>
              <button
                onClick={() => {
                  exportFeaturesAsGeoJSON(
                    filteredFeatures.filter((f) => f.verifiedStatus === 'approved'),
                    `${scene.name}_approved`,
                    visibleRois
                  );
                  setExportMenuOpen(false);
                }}
                className="w-full px-3 py-2 text-left text-[12px] text-text-primary hover:bg-bg-elevated flex flex-col cursor-pointer"
              >
                <span className="font-medium">Approved Only (.geojson)</span>
                <span className="text-[10.5px] text-text-muted">
                  {filteredFeatures.filter((f) => f.verifiedStatus === 'approved').length} verified objects
                </span>
              </button>
              <button
                onClick={() => {
                  exportFeaturesAsWktCsv(filteredFeatures, scene.name);
                  setExportMenuOpen(false);
                }}
                className="w-full px-3 py-2 text-left text-[12px] text-text-primary hover:bg-bg-elevated flex flex-col cursor-pointer"
              >
                <span className="font-medium">SHP / QGIS WKT Table (.csv)</span>
                <span className="text-[10.5px] text-text-muted">POLYGON WKT + attributes</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};
