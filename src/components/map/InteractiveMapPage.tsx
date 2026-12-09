import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  getCachedSceneRaster,
  getLoadedSpectralUrl,
  loadSceneRaster,
  type LoadedSceneRaster,
} from '../../engine/realRasterEngine';
import { parseFormulaToMode } from '../../engine/webglSpectral';
import {
  fetchRealOsmVectorsForScene,
  filterFeaturesInRois,
} from '../../services/hybridAdapter';
import { useConnectionStore } from '../../stores/useConnectionStore';
import { useMapStore } from '../../stores/useMapStore';
import { useResourceStore } from '../../stores/useResourceStore';
import { AttributeTableDrawer } from './AttributeTableDrawer';
import { LeftLayersSidebar } from './LeftLayersSidebar';
import { MapViewport } from './MapViewport';
import { RightAnalyticsSidebar } from './RightAnalyticsSidebar';

export const InteractiveMapPage: React.FC = () => {
  const scenes = useResourceStore((s) => s.scenes);
  const showToast = useConnectionStore((s) => s.showToast);
  const {
    activeSceneId,
    rois,
    detections,
    confidenceThreshold,
    areaMinSqm,
    areaMaxSqm,
    hiddenClasses,
    spectralFormula,
    claheClipLimit,
  } = useMapStore();

  const activeScene = useMemo(
    () => scenes.find((s) => s.id === activeSceneId) ?? scenes[0] ?? null,
    [scenes, activeSceneId]
  );

  const [raster, setRaster] = useState<LoadedSceneRaster | null>(() =>
    activeScene ? getCachedSceneRaster(activeScene.id) : null
  );
  const [rasterLoading, setRasterLoading] = useState(false);
  const [fetchingOsm, setFetchingOsm] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!activeScene) {
      setRaster(null);
      setRasterLoading(false);
      return;
    }

    const cached = getCachedSceneRaster(activeScene.id);
    if (cached) {
      setRaster(cached);
      setRasterLoading(false);
      return;
    }

    setRaster(null);
    setRasterLoading(true);
    loadSceneRaster(activeScene)
      .then((loaded) => {
        if (!cancelled) {
          setRaster(loaded);
          setRasterLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setRasterLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeScene]);

  const rgbDisplayUrl = useMemo(() => {
    if (!raster) return '';
    if (claheClipLimit <= 1.05) return raster.rgbUrl;
    return getLoadedSpectralUrl(raster, 'clahe', claheClipLimit).dataUrl;
  }, [raster, claheClipLimit]);

  const ndviDisplayUrl = useMemo(() => {
    if (!raster) return '';
    const mode = parseFormulaToMode(spectralFormula);
    return getLoadedSpectralUrl(raster, mode, 2.0).dataUrl;
  }, [raster, spectralFormula]);

  const visibleRois = useMemo(
    () => (activeScene ? rois.filter((r) => r.sceneId === activeScene.id && r.visible) : []),
    [rois, activeScene]
  );

  const sceneDetections = useMemo(
    () => (activeScene ? detections.filter((d) => d.sceneId === activeScene.id) : []),
    [detections, activeScene]
  );

  const filteredFeatures = useMemo(
    () =>
      filterFeaturesInRois(
        sceneDetections,
        visibleRois,
        confidenceThreshold,
        areaMinSqm,
        areaMaxSqm,
        hiddenClasses
      ),
    [sceneDetections, visibleRois, confidenceThreshold, areaMinSqm, areaMaxSqm, hiddenClasses]
  );

  const allRoiAnomalies = useMemo(
    () =>
      filterFeaturesInRois(
        sceneDetections.filter((f) => f.classLabel === 'Anomaly' || f.source === 'webgl-spectral'),
        visibleRois,
        Math.min(confidenceThreshold, 0.55),
        0,
        1000,
        []
      ),
    [sceneDetections, visibleRois, confidenceThreshold]
  );

  const handleFetchOsmVectors = useCallback(async () => {
    if (!activeScene) {
      showToast('Import or upload a real GIS scene first.', 'warn');
      return;
    }
    setFetchingOsm(true);
    try {
      const items = await fetchRealOsmVectorsForScene(activeScene);
      showToast(
        items.length > 0
          ? `Fetched ${items.length} real OpenStreetMap features for ${activeScene.name}.`
          : 'No mapped OSM structures found in this bounding box.',
        items.length > 0 ? 'success' : 'info'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to fetch OSM vectors.', 'error');
    } finally {
      setFetchingOsm(false);
    }
  }, [activeScene, showToast]);

  return (
    <div className="flex flex-1 min-w-0 h-full overflow-hidden bg-bg-base">
      <LeftLayersSidebar
        scene={activeScene}
        fetchingOsm={fetchingOsm}
        onFetchOsmVectors={handleFetchOsmVectors}
      />
      <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        <MapViewport
          scene={activeScene}
          raster={raster}
          rasterLoading={rasterLoading}
          rgbDisplayUrl={rgbDisplayUrl}
          ndviDisplayUrl={ndviDisplayUrl}
          filteredFeatures={filteredFeatures}
          visibleRois={visibleRois}
        />
        <AttributeTableDrawer features={filteredFeatures} />
      </div>
      <RightAnalyticsSidebar
        scene={activeScene}
        filteredFeatures={filteredFeatures}
        allRoiAnomalies={allRoiAnomalies}
        visibleRois={visibleRois}
        fetchingOsm={fetchingOsm}
        onFetchOsmVectors={handleFetchOsmVectors}
      />
    </div>
  );
};
