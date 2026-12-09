import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Crop,
  Download,
  Globe2,
  HardDriveDownload,
  Loader2,
  MapPin,
  Search,
  X,
} from 'lucide-react';
import { apiFetch } from '../../api/client';
import {
  downloadGisCroppedGeoTiff,
  downloadGisItemFile,
  importGisCatalogItem,
  searchRealGisCatalog,
  type GisImportProgress,
} from '../../services/hybridAdapter';
import { useConnectionStore } from '../../stores/useConnectionStore';
import { useMapStore } from '../../stores/useMapStore';
import { useResourceStore } from '../../stores/useResourceStore';
import { formatBytes, formatGsd, type GisSearchResult } from '../../types/geospatial';

const REGION_PRESETS: Array<{
  label: string;
  bbox: [number, number, number, number];
}> = [
  { label: 'San Francisco Bay, US', bbox: [-122.52, 37.70, -122.35, 37.83] },
  { label: 'Jakarta North Harbor, ID', bbox: [106.76, -6.14, 106.94, -6.05] },
  { label: 'Rotterdam Europort, NL', bbox: [4.01, 51.88, 4.24, 51.98] },
  { label: 'Singapore Strait, SG', bbox: [103.72, 1.21, 103.92, 1.32] },
  { label: 'Amazon Delta (Manaus), BR', bbox: [-60.10, -3.20, -59.90, -3.02] },
];

function polygonToBbox(coords: number[][][]): [number, number, number, number] | null {
  const ring = coords?.[0];
  if (!Array.isArray(ring) || ring.length < 3) return null;
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const pt of ring) {
    if (!Array.isArray(pt) || pt.length < 2) continue;
    const [lng, lat] = pt;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  if (!Number.isFinite(minLng) || maxLng <= minLng || maxLat <= minLat) return null;
  return [+minLng.toFixed(6), +minLat.toFixed(6), +maxLng.toFixed(6), +maxLat.toFixed(6)];
}

const ThumbnailPreview: React.FC<{ url: string | null; title: string }> = ({ url, title }) => {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    if (!url) return;
    setFailed(false);
    apiFetch(`/api/gis/thumbnail?url=${encodeURIComponent(url)}`)
      .then((res) => (res.ok ? res.blob() : Promise.reject(new Error('No thumb'))))
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url]);

  if (!url || failed || !src) {
    return (
      <div className="w-full h-full bg-bg-base flex items-center justify-center text-[10px] font-mono text-text-muted">
        {failed ? 'No Quicklook' : url ? 'Loading...' : 'COG Raster'}
      </div>
    );
  }
  return <img src={src} alt={title} className="w-full h-full object-cover" />;
};

export const GisDataHubModal: React.FC = () => {
  const gisHubOpen = useConnectionStore((s) => s.gisHubOpen);
  const setGisHubOpen = useConnectionStore((s) => s.setGisHubOpen);
  const setActiveRoute = useConnectionStore((s) => s.setActiveRoute);
  const showToast = useConnectionStore((s) => s.showToast);

  const activeSceneId = useMapStore((s) => s.activeSceneId);
  const activeRoiId = useMapStore((s) => s.activeRoiId);
  const rois = useMapStore((s) => s.rois);
  const scenes = useResourceStore((s) => s.scenes);
  const activeScene = scenes.find((s) => s.id === activeSceneId);

  const activeRoi = useMemo(() => {
    const visibleForScene = rois.filter((r) => (!activeScene || r.sceneId === activeScene.id) && r.visible);
    return (
      visibleForScene.find((r) => r.id === activeRoiId) ??
      visibleForScene[0] ??
      rois.find((r) => r.id === activeRoiId) ??
      rois[0] ??
      null
    );
  }, [rois, activeScene, activeRoiId]);

  const activeRoiBbox = useMemo(
    () => (activeRoi?.geometry?.coordinates ? polygonToBbox(activeRoi.geometry.coordinates) : null),
    [activeRoi]
  );

  const [source, setSource] = useState<'sentinel-2-l2a' | 'openaerialmap'>('sentinel-2-l2a');
  const [presetIdx, setPresetIdx] = useState(0);
  const [bboxText, setBboxText] = useState(REGION_PRESETS[0].bbox.join(', '));
  const [maxCloud, setMaxCloud] = useState(25);
  const [importMode, setImportMode] = useState<'roi-crop' | 'cog-overview' | 'full-stream'>('roi-crop');
  const [cropTarget, setCropTarget] = useState<'active-roi' | 'search-bbox' | 'full-scene'>(
    activeRoiBbox ? 'active-roi' : 'search-bbox'
  );

  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<GisSearchResult[]>([]);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [importProgress, setImportProgress] = useState<GisImportProgress | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const importAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!activeRoiBbox && cropTarget === 'active-roi') {
      setCropTarget('search-bbox');
    }
  }, [activeRoiBbox, cropTarget]);

  if (!gisHubOpen) return null;

  const parseBbox = (): [number, number, number, number] | null => {
    const parts = bboxText
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n));
    if (parts.length !== 4) return null;
    if (parts[2] <= parts[0] || parts[3] <= parts[1]) return null;
    return [parts[0], parts[1], parts[2], parts[3]];
  };

  const resolveSelectedCropBbox = (): [number, number, number, number] | null => {
    if (cropTarget === 'active-roi' && activeRoiBbox) return activeRoiBbox;
    if (cropTarget === 'search-bbox') return parseBbox();
    return null;
  };

  const handleSearch = async (overrideBbox?: [number, number, number, number]) => {
    const bbox = overrideBbox ?? parseBbox();
    if (!bbox) {
      setSearchError('Enter bbox as 4 comma-separated coordinates: minLng, minLat, maxLng, maxLat');
      return;
    }
    setSearchError(null);
    setSearching(true);
    try {
      const items = await searchRealGisCatalog({ source, bbox, maxCloud });
      setResults(items);
      if (items.length === 0) {
        setSearchError('No scenes found in this bounding box. Try expanding bounds or increasing max cloud cover.');
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Catalog query failed.');
    } finally {
      setSearching(false);
    }
  };

  const handlePresetChange = (idx: number) => {
    setPresetIdx(idx);
    const next = REGION_PRESETS[idx].bbox;
    setBboxText(next.join(', '));
    void handleSearch(next);
  };

  const handleUseSceneBounds = () => {
    if (!activeScene) return;
    setBboxText(activeScene.bounds.map((v) => v.toFixed(4)).join(', '));
  };

  const handleUseActiveRoi = () => {
    if (!activeRoiBbox) return;
    setBboxText(activeRoiBbox.map((v) => v.toFixed(5)).join(', '));
    setCropTarget('active-roi');
  };

  const handleCancelImport = () => {
    importAbortRef.current?.abort();
  };

  const handleImport = async (item: GisSearchResult) => {
    setSearchError(null);
    setBusyId(item.id);
    setImportProgress({
      stage: 'init',
      pct: 2,
      message: importMode === 'full-stream' ? 'Connecting to upstream GIS stream...' : 'Preparing import...',
    });

    const ctrl = new AbortController();
    importAbortRef.current = ctrl;

    const effectiveCropBbox =
      importMode === 'roi-crop'
        ? resolveSelectedCropBbox() ?? parseBbox() ?? item.bounds
        : undefined;

    try {
      const imported = await importGisCatalogItem(item, importMode, {
        cropBbox: effectiveCropBbox,
        signal: ctrl.signal,
        onProgress: (p) => setImportProgress(p),
      });
      showToast(`Imported ${imported.name} (${imported.epsgCode}) into workspace & RustFS.`, 'success');
      setGisHubOpen(false);
      setActiveRoute('map');
    } catch (err) {
      const msg =
        ctrl.signal.aborted
          ? 'Import cancelled.'
          : err instanceof Error
            ? err.message
            : 'Failed to import dataset.';
      setSearchError(msg);
      showToast(msg, ctrl.signal.aborted ? 'info' : 'error');
    } finally {
      importAbortRef.current = null;
      setBusyId(null);
      setImportProgress(null);
    }
  };

  const handleDownload = async (item: GisSearchResult) => {
    setSearchError(null);
    setDownloadingId(item.id);
    const baseName = item.title.replace(/[^a-zA-Z0-9._-]/g, '_');
    const selectedCrop = resolveSelectedCropBbox();

    try {
      if (selectedCrop && cropTarget !== 'full-scene') {
        const filename = `${baseName}_roi.tif`;
        const info = await downloadGisCroppedGeoTiff(item, selectedCrop, filename);
        showToast(
          `Downloaded ROI crop ${filename} (${info.dimensions}, ${formatBytes(info.sizeBytes)}).`,
          'success'
        );
      } else {
        const filename = `${baseName}.tif`;
        await downloadGisItemFile(item.downloadUrl, filename);
        showToast(`Streaming full ${filename} to your device.`, 'success');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Download failed.';
      setSearchError(msg);
      showToast(msg, 'error');
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => {
        if (!busyId) setGisHubOpen(false);
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl max-h-[88vh] rounded-md bg-bg-surface border border-border-subtle shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Modal Header */}
        <div className="px-4 py-3 border-b border-border-subtle bg-bg-base flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <Globe2 className="w-4 h-4 text-accent-focus" />
            <div>
              <h3 className="text-[14px] font-semibold text-text-primary">
                Public GIS Data Sources (STAC &amp; OpenAerialMap)
              </h3>
              <p className="text-[11px] text-text-muted">
                Search live Sentinel-2 L2A &amp; OpenAerialMap COGs — import/download strictly cropped to your ROI or full scene.
              </p>
            </div>
          </div>
          <button
            onClick={() => {
              if (!busyId) setGisHubOpen(false);
            }}
            disabled={Boolean(busyId)}
            className="text-text-muted hover:text-text-primary disabled:opacity-40 p-1 cursor-pointer"
            aria-label="Close GIS Data Hub"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search Toolbar */}
        <div className="p-4 border-b border-border-subtle bg-bg-surface space-y-2.5 text-[12px] shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-0.5 rounded bg-bg-base border border-border-subtle">
              <button
                type="button"
                onClick={() => setSource('sentinel-2-l2a')}
                className={`px-3 py-1 rounded-[3px] text-[11.5px] font-medium cursor-pointer transition-colors ${
                  source === 'sentinel-2-l2a'
                    ? 'bg-accent-focus text-accent-primary-fg font-semibold'
                    : 'text-text-muted hover:text-text-primary'
                }`}
              >
                Sentinel-2 L2A (STAC)
              </button>
              <button
                type="button"
                onClick={() => setSource('openaerialmap')}
                className={`px-3 py-1 rounded-[3px] text-[11.5px] font-medium cursor-pointer transition-colors ${
                  source === 'openaerialmap'
                    ? 'bg-accent-focus text-accent-primary-fg font-semibold'
                    : 'text-text-muted hover:text-text-primary'
                }`}
              >
                OpenAerialMap (UAV)
              </button>
            </div>

            <select
              value={presetIdx}
              onChange={(e) => handlePresetChange(Number(e.target.value))}
              aria-label="Region preset"
              className="h-8 px-2.5 rounded bg-bg-elevated border border-border-subtle text-text-primary focus:outline-none focus:border-accent-focus"
            >
              {REGION_PRESETS.map((p, idx) => (
                <option key={p.label} value={idx}>
                  {p.label}
                </option>
              ))}
            </select>

            {activeScene && (
              <button
                type="button"
                onClick={handleUseSceneBounds}
                className="h-8 px-2.5 rounded border border-border-subtle bg-bg-elevated hover:bg-bg-elevated-hover text-[11.5px] text-text-primary flex items-center gap-1.5 cursor-pointer"
              >
                <MapPin className="w-3.5 h-3.5 text-accent-focus" />
                <span>Scene BBox</span>
              </button>
            )}

            {activeRoiBbox && (
              <button
                type="button"
                onClick={handleUseActiveRoi}
                className="h-8 px-2.5 rounded border border-accent-focus/40 bg-accent-focus/10 hover:bg-accent-focus/18 text-[11.5px] text-accent-focus-text font-medium flex items-center gap-1.5 cursor-pointer"
              >
                <Crop className="w-3.5 h-3.5" />
                <span>Use Active ROI</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-text-muted">Target Area:</span>
              <select
                value={cropTarget}
                onChange={(e) =>
                  setCropTarget(e.target.value as 'active-roi' | 'search-bbox' | 'full-scene')
                }
                aria-label="Target crop region"
                className="h-8 px-2 rounded bg-bg-elevated border border-border-subtle text-[11.5px] text-text-primary focus:outline-none focus:border-accent-focus"
              >
                {activeRoiBbox && (
                  <option value="active-roi">
                    Active ROI ({activeRoi?.name.replace(/\s*\(.+\)$/, '')})
                  </option>
                )}
                <option value="search-bbox">Search BBox Crop</option>
                <option value="full-scene">Full Original Scene</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-text-muted">Import Mode:</span>
              <select
                value={importMode}
                onChange={(e) =>
                  setImportMode(e.target.value as 'roi-crop' | 'cog-overview' | 'full-stream')
                }
                aria-label="Import mode"
                className="h-8 px-2 rounded bg-bg-elevated border border-border-subtle text-[11.5px] text-text-primary focus:outline-none focus:border-accent-focus"
              >
                <option value="roi-crop">ROI / BBox GeoTIFF Crop &rarr; RustFS (Fast)</option>
                <option value="cog-overview">COG Range Stream + Manifest (Instant)</option>
                <option value="full-stream">Stream Full GeoTIFF &rarr; RustFS (&le;512 MB)</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex-1 min-w-[240px]">
              <input
                type="text"
                value={bboxText}
                onChange={(e) => setBboxText(e.target.value)}
                aria-label="Bounding box coordinates"
                placeholder="minLng, minLat, maxLng, maxLat"
                className="w-full h-8 px-2.5 rounded bg-bg-elevated border border-border-subtle font-mono text-[11.5px] text-text-primary focus:outline-none focus:border-accent-focus"
              />
            </div>

            {source === 'sentinel-2-l2a' && (
              <div className="flex items-center gap-2 px-2.5 h-8 rounded bg-bg-elevated border border-border-subtle">
                <Cloud className="w-3.5 h-3.5 text-accent-focus" />
                <span className="text-[11px] text-text-muted">Max Cloud:</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={maxCloud}
                  onChange={(e) => setMaxCloud(Number(e.target.value))}
                  className="w-12 bg-transparent font-mono text-[11.5px] text-text-primary font-semibold focus:outline-none"
                />
                <span className="text-[11px] text-text-muted">%</span>
              </div>
            )}

            <button
              type="button"
              onClick={() => void handleSearch()}
              disabled={searching}
              className="h-8 px-4 rounded bg-accent-primary hover:bg-accent-primary-hover disabled:opacity-60 text-accent-primary-fg text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              {searching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
              <span>Search Live Catalog</span>
            </button>
          </div>
        </div>

        {/* Results Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {searchError && (
            <div className="p-3 rounded bg-accent-primary/12 border border-accent-primary/40 text-[12px] text-accent-focus-text">
              {searchError}
            </div>
          )}

          {results.length === 0 && !searching && !searchError && (
            <div className="py-14 text-center space-y-2 text-text-muted text-[12.5px]">
              <p>Select a geographic region or enter a WGS84 bounding box and click <strong>Search Live Catalog</strong>.</p>
              <p className="text-[11px] text-text-muted font-mono">
                Queries Element84 Earth Search STAC v1 &amp; OpenAerialMap API directly from the backend.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {results.map((item) => {
              const isImporting = busyId === item.id;
              const isDownloading = downloadingId === item.id;
              const downloadIsCropped = cropTarget !== 'full-scene';
              return (
                <div
                  key={item.id}
                  className="rounded border border-border-subtle bg-bg-elevated p-3 flex flex-col gap-2.5 hover:border-border-strong transition-colors"
                >
                  <div className="flex gap-3">
                    <div className="w-28 h-24 rounded overflow-hidden border border-border-subtle shrink-0 bg-bg-base">
                      <ThumbnailPreview url={item.thumbnailUrl} title={item.title} />
                    </div>

                    <div className="min-w-0 flex-1 flex flex-col justify-between gap-2">
                      <div>
                        <div className="text-[12px] font-semibold font-mono text-text-primary truncate" title={item.title}>
                          {item.title}
                        </div>
                        <div className="text-[11px] text-text-muted flex flex-wrap items-center gap-2 mt-0.5">
                          <span>{item.sensorType}</span>
                          <span>·</span>
                          <span className="font-mono">{item.acquisitionDate}</span>
                          {item.cloudCoverPct !== null && (
                            <>
                              <span>·</span>
                              <span className="font-mono text-accent-focus-text">{item.cloudCoverPct}% cloud</span>
                            </>
                          )}
                        </div>
                        <div className="text-[10.5px] font-mono text-text-muted mt-1 flex flex-wrap items-center gap-2">
                          <span>{item.epsgCode}</span>
                          <span>·</span>
                          <span>{formatGsd(item.gsdCm)}</span>
                          {item.sizeBytes && (
                            <>
                              <span>·</span>
                              <span>{formatBytes(item.sizeBytes)}</span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={Boolean(busyId)}
                          onClick={() => void handleImport(item)}
                          className="flex-1 h-7 px-2.5 rounded bg-accent-primary hover:bg-accent-primary-hover disabled:opacity-60 text-accent-primary-fg text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                        >
                          {isImporting ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <CheckCircle2 className="w-3 h-3" />
                          )}
                          <span>{isImporting ? `${importProgress?.pct ?? 0}%` : 'Import'}</span>
                        </button>

                        {isImporting ? (
                          <button
                            type="button"
                            onClick={handleCancelImport}
                            title="Cancel active import"
                            className="h-7 px-2 rounded border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-rose-500 text-[11px] font-medium cursor-pointer"
                          >
                            Cancel
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={Boolean(downloadingId)}
                            onClick={() => void handleDownload(item)}
                            title={
                              downloadIsCropped
                                ? 'Download GeoTIFF cropped strictly to target ROI / BBox'
                                : 'Download full GeoTIFF file'
                            }
                            className="h-7 px-2.5 rounded border border-border-subtle bg-bg-surface hover:bg-bg-elevated-hover disabled:opacity-50 text-text-primary text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                          >
                            {isDownloading ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : downloadIsCropped ? (
                              <Crop className="w-3 h-3 text-accent-focus" />
                            ) : item.sizeBytes ? (
                              <Download className="w-3 h-3 text-accent-focus" />
                            ) : (
                              <HardDriveDownload className="w-3 h-3 text-accent-focus" />
                            )}
                            <span>
                              {isDownloading
                                ? 'Cropping...'
                                : downloadIsCropped
                                  ? 'ROI .tif'
                                  : 'Full .tif'}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {isImporting && importProgress && (
                    <div className="pt-2 border-t border-border-subtle space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono">
                        <span className="text-text-primary truncate">{importProgress.message}</span>
                        <span className="text-accent-focus-text shrink-0 tabular-nums">
                          {importProgress.pct}%
                          {importProgress.speedMbps ? ` · ${importProgress.speedMbps} MB/s` : ''}
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-bg-base overflow-hidden border border-border-subtle">
                        <div
                          className="h-full bg-accent-primary transition-all duration-200"
                          style={{ width: `${Math.max(4, Math.min(100, importProgress.pct))}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
