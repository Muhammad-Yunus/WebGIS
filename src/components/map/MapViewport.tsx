import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MapboxOverlay } from '@deck.gl/mapbox';
import { PathLayer, PolygonLayer, ScatterplotLayer } from '@deck.gl/layers';
import * as turf from '@turf/turf';
import {
  ChevronRight,
  Columns2,
  Crosshair,
  FolderUp,
  Globe2,
  Hand,
  Loader2,
  Minus,
  MousePointer2,
  Pentagon,
  Plus,
  Ruler,
  Search,
  Table2,
  X,
} from 'lucide-react';
import * as maplibregl from 'maplibre-gl';
import type { StyleSpecification } from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import type { LoadedSceneRaster } from '../../engine/realRasterEngine';
import { useConnectionStore } from '../../stores/useConnectionStore';
import { useMapStore } from '../../stores/useMapStore';
import {
  CLASS_COLORS,
  type DetectionFeature,
  type MapToolMode,
  type RoiPolygon,
  type SceneAsset,
} from '../../types/geospatial';

if (typeof window !== 'undefined') {
  maplibregl.setWorkerUrl(new URL(maplibreWorkerUrl, window.location.origin).href);
}

interface MapViewportProps {
  scene: SceneAsset | null;
  raster: LoadedSceneRaster | null;
  rasterLoading: boolean;
  rgbDisplayUrl: string;
  ndviDisplayUrl: string;
  filteredFeatures: DetectionFeature[];
  visibleRois: RoiPolygon[];
}

function createDashSegments(ring: number[][], stepMeters = 22): Array<[number, number][]> {
  const segs: Array<[number, number][]> = [];
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i] as [number, number];
    const b = ring[i + 1] as [number, number];
    const dist = turf.distance(turf.point(a), turf.point(b), { units: 'meters' });
    const count = Math.max(2, Math.floor(dist / stepMeters));
    for (let k = 0; k < count; k += 2) {
      const t0 = k / count;
      const t1 = Math.min(1, (k + 1.05) / count);
      segs.push([
        [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0],
        [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1],
      ]);
    }
  }
  return segs;
}

const TRANSPARENT_1X1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function buildBaseStyle(
  scene: SceneAsset | null,
  rgbUrl: string,
  ndviUrl: string,
  samUrl: string
): StyleSpecification {
  const bounds: [number, number, number, number] = scene?.bounds ?? [-122.45, 37.75, -122.4, 37.79];
  const [minLng, minLat, maxLng, maxLat] = bounds;
  const coords: [[number, number], [number, number], [number, number], [number, number]] = [
    [minLng, maxLat],
    [maxLng, maxLat],
    [maxLng, minLat],
    [minLng, minLat],
  ];

  return {
    version: 8,
    sources: {
      'esri-world': {
        type: 'raster',
        tiles: [
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        ],
        tileSize: 256,
        maxzoom: 19,
      },
      'scene-rgb': {
        type: 'image',
        url: scene && rgbUrl ? rgbUrl : TRANSPARENT_1X1,
        coordinates: coords,
      },
      'scene-ndvi': {
        type: 'image',
        url: scene && ndviUrl ? ndviUrl : TRANSPARENT_1X1,
        coordinates: coords,
      },
      'scene-sam2': {
        type: 'image',
        url: scene && samUrl ? samUrl : TRANSPARENT_1X1,
        coordinates: coords,
      },
    },
    layers: [
      {
        id: 'bg-slate',
        type: 'background',
        paint: { 'background-color': '#131316' },
      },
      {
        id: 'esri-world-layer',
        type: 'raster',
        source: 'esri-world',
        paint: { 'raster-opacity': scene ? 0.65 : 0.85, 'raster-saturation': -0.2 },
      },
      {
        id: 'layer-rgb-ortho',
        type: 'raster',
        source: 'scene-rgb',
        paint: { 'raster-opacity': scene && rgbUrl ? 1 : 0, 'raster-fade-duration': 0 },
      },
      {
        id: 'layer-ndvi-webgl',
        type: 'raster',
        source: 'scene-ndvi',
        paint: { 'raster-opacity': 0, 'raster-fade-duration': 0 },
      },
      {
        id: 'layer-sam2-mask',
        type: 'raster',
        source: 'scene-sam2',
        paint: { 'raster-opacity': 0, 'raster-fade-duration': 0 },
      },
    ],
  };
}

export const MapViewport: React.FC<MapViewportProps> = ({
  scene,
  raster,
  rasterLoading,
  rgbDisplayUrl,
  ndviDisplayUrl,
  filteredFeatures,
  visibleRois,
}) => {
  const {
    leftSidebarOpen,
    setLeftSidebarOpen,
    attributeTableOpen,
    setAttributeTableOpen,
    layers,
    toolMode,
    setToolMode,
    swipePercent,
    setSwipePercent,
    isDrawingRoi,
    draftRoiVertices,
    addDraftRoiVertex,
    finishDrawingRoi,
    measurePoints,
    addMeasurePoint,
    clearMeasurePoints,
    cursorCoords,
    setCursorCoords,
    hoveredFeatureId,
    setHoveredFeatureId,
    selectedFeatureId,
    setSelectedFeatureId,
    flyToRequest,
    requestFlyTo,
  } = useMapStore();

  const showToast = useConnectionStore((s) => s.showToast);
  const setGisHubOpen = useConnectionStore((s) => s.setGisHubOpen);
  const setActiveRoute = useConnectionStore((s) => s.setActiveRoute);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const overlayRef = useRef<MapboxOverlay | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [useCanvasFallback, setUseCanvasFallback] = useState(false);

  const [screenTick, setScreenTick] = useState(0);
  const [hoverScreenPos, setHoverScreenPos] = useState<{ x: number; y: number } | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [draggingSwipe, setDraggingSwipe] = useState(false);

  const fallbackCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [fbCam, setFbCam] = useState({ zoom: 1.08, panX: 0, panY: 0 });
  const fbDragRef = useRef<{ active: boolean; x: number; y: number; px: number; py: number }>({
    active: false,
    x: 0,
    y: 0,
    px: 0,
    py: 0,
  });

  const interactionRef = useRef({
    toolMode,
    isDrawingRoi,
    draftRoiVertices,
  });
  interactionRef.current = { toolMode, isDrawingRoi, draftRoiVertices };

  const measureReadout = useMemo(() => {
    if (measurePoints.length < 2) return null;
    if (toolMode === 'measure-distance') {
      const line = turf.lineString(measurePoints);
      const meters = turf.length(line, { units: 'meters' });
      return meters >= 1000 ? `${(meters / 1000).toFixed(3)} km` : `${meters.toFixed(1)} m`;
    }
    if (toolMode === 'measure-area' && measurePoints.length >= 3) {
      const poly = turf.polygon([[...measurePoints, measurePoints[0]]]);
      const sqm = turf.area(poly);
      return sqm >= 10_000
        ? `${(sqm / 10_000).toFixed(2)} ha (${Math.round(sqm).toLocaleString()} sqm)`
        : `${Math.round(sqm).toLocaleString()} sqm`;
    }
    return null;
  }, [measurePoints, toolMode]);

  const searchResults = useMemo(() => {
    const q = searchInput.trim().toLowerCase();
    if (!q) return [];
    return filteredFeatures
      .filter(
        (f) =>
          f.displayCode.toLowerCase().includes(q) ||
          f.classLabel.toLowerCase().includes(q)
      )
      .slice(0, 6);
  }, [filteredFeatures, searchInput]);

  useEffect(() => {
    const el = mapContainerRef.current;
    if (!el || useCanvasFallback) return;

    let map: maplibregl.Map | null = null;
    let overlay: MapboxOverlay | null = null;

    const probe = document.createElement('canvas');
    const hasWebGL = Boolean(probe.getContext('webgl2') || probe.getContext('webgl'));
    if (!hasWebGL) {
      setUseCanvasFallback(true);
      return;
    }

    try {
      map = new maplibregl.Map({
        container: el,
        style: buildBaseStyle(scene, rgbDisplayUrl, ndviDisplayUrl, raster?.samMaskUrl ?? ''),
        center: scene ? scene.center : [10, 20],
        zoom: scene ? scene.defaultZoom : 2.1,
        maxZoom: 20,
        minZoom: 1,
        attributionControl: false,
        dragRotate: false,
      });

      map.on('error', () => {
        // Silently ignore offline external tile errors
      });

      overlay = new MapboxOverlay({
        interleaved: false,
        layers: [],
      });
      map.addControl(overlay as unknown as maplibregl.IControl);

      let didReady = false;
      const onMapReady = () => {
        if (didReady || !map) return;
        didReady = true;
        setMapReady(true);
        if (scene) {
          const [minLng, minLat, maxLng, maxLat] = scene.bounds;
          map.fitBounds(
            [
              [minLng, minLat],
              [maxLng, maxLat],
            ],
            { padding: 14, duration: 0 }
          );
        }
        setScreenTick((t) => t + 1);
      };

      map.once('style.load', onMapReady);
      map.once('load', onMapReady);

      map.on('move', () => setScreenTick((t) => t + 1));
      map.on('resize', () => setScreenTick((t) => t + 1));

      map.on('mousemove', (e) => {
        setCursorCoords({ lng: +e.lngLat.lng.toFixed(6), lat: +e.lngLat.lat.toFixed(6) });
      });

      map.on('click', (e) => {
        const { isDrawingRoi: drawing, toolMode: mode } = interactionRef.current;
        const pt: [number, number] = [+e.lngLat.lng.toFixed(6), +e.lngLat.lat.toFixed(6)];
        if (drawing) {
          addDraftRoiVertex(pt);
          return;
        }
        if (mode === 'measure-distance' || mode === 'measure-area') {
          addMeasurePoint(pt);
        }
      });

      map.on('dblclick', (e) => {
        if (interactionRef.current.isDrawingRoi && interactionRef.current.draftRoiVertices.length >= 3) {
          e.preventDefault();
          void finishDrawingRoi().then((created) => {
            if (created) showToast(`Created ${created.name}.`, 'success');
          });
        }
      });

      mapRef.current = map;
      overlayRef.current = overlay;
    } catch {
      setUseCanvasFallback(true);
    }

    return () => {
      setMapReady(false);
      if (map) {
        try {
          map.remove();
        } catch {
          // ignore
        }
      }
      mapRef.current = null;
      overlayRef.current = null;
    };
    // Re-init cleanly when switching active scene
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene?.id, useCanvasFallback]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      mapRef.current?.resize();
      setScreenTick((t) => t + 1);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Update raster image sources once async GeoTIFF / STAC COG decoding finishes or WebGL sliders change
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !scene) return;
    const [minLng, minLat, maxLng, maxLat] = scene.bounds;
    const coords: [[number, number], [number, number], [number, number], [number, number]] = [
      [minLng, maxLat],
      [maxLng, maxLat],
      [maxLng, minLat],
      [minLng, minLat],
    ];
    if (rgbDisplayUrl) {
      const rgbSrc = map.getSource('scene-rgb') as maplibregl.ImageSource | undefined;
      rgbSrc?.updateImage({ url: rgbDisplayUrl, coordinates: coords });
    }
    if (ndviDisplayUrl) {
      const ndviSrc = map.getSource('scene-ndvi') as maplibregl.ImageSource | undefined;
      ndviSrc?.updateImage({ url: ndviDisplayUrl, coordinates: coords });
    }
    if (raster?.samMaskUrl) {
      const samSrc = map.getSource('scene-sam2') as maplibregl.ImageSource | undefined;
      samSrc?.updateImage({ url: raster.samMaskUrl, coordinates: coords });
    }
  }, [rgbDisplayUrl, ndviDisplayUrl, raster?.samMaskUrl, mapReady, scene]);

  // Sync raster visibility, opacity, and z-order
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const rasterLayers = layers.filter((l) => l.type !== 'vector-detections');
    const mapIdByType: Record<string, string> = {
      'raster-rgb': 'layer-rgb-ortho',
      'raster-ndvi': 'layer-ndvi-webgl',
      'raster-sam2': 'layer-sam2-mask',
    };

    ['layer-rgb-ortho', 'layer-ndvi-webgl', 'layer-sam2-mask'].forEach((id) => {
      if (!map.getLayer(id)) return;
      if (!scene || !rgbDisplayUrl) {
        map.setPaintProperty(id, 'raster-opacity', 0);
        return;
      }
      const cfg = layers.find((l) => mapIdByType[l.type] === id);
      const op = cfg && cfg.visible ? cfg.opacity / 100 : 0;
      map.setPaintProperty(id, 'raster-opacity', op);
    });

    const orderedBottomUp = [...rasterLayers].reverse();
    for (const cfg of orderedBottomUp) {
      const id = mapIdByType[cfg.type];
      if (id && map.getLayer(id)) {
        map.moveLayer(id);
      }
    }
  }, [layers, mapReady, scene, rgbDisplayUrl]);

  // Sync Deck.gl vector layers
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay || !mapReady) return;

    const detConfig = layers.find((l) => l.type === 'vector-detections');
    const detVisible = detConfig ? detConfig.visible && detConfig.opacity > 0 : true;
    const detAlphaScale = detConfig ? detConfig.opacity / 100 : 0.85;

    const deckLayers = [];

    if (detVisible && scene) {
      deckLayers.push(
        new PolygonLayer<DetectionFeature>({
          id: 'ai-detections-layer',
          data: filteredFeatures,
          pickable: !isDrawingRoi && toolMode !== 'measure-distance' && toolMode !== 'measure-area',
          stroked: true,
          filled: true,
          lineWidthMinPixels: 1.5,
          getPolygon: (d) => d.geometry.coordinates[0] as [number, number][],
          getFillColor: (d) => {
            const c = CLASS_COLORS[d.classLabel].rgba;
            if (d.verifiedStatus === 'rejected') return [100, 116, 139, Math.round(32 * detAlphaScale)];
            if (d.id === selectedFeatureId || d.id === hoveredFeatureId) {
              return [c[0], c[1], c[2], Math.round(155 * detAlphaScale)];
            }
            return [c[0], c[1], c[2], Math.round(c[3] * detAlphaScale)];
          },
          getLineColor: (d) => {
            if (d.id === selectedFeatureId) return [212, 252, 52, 255];
            if (d.id === hoveredFeatureId) return [255, 255, 255, 255];
            if (d.verifiedStatus === 'rejected') return [148, 163, 184, 120];
            if (d.verifiedStatus === 'approved') return [52, 211, 153, 255];
            const s = CLASS_COLORS[d.classLabel].stroke;
            return [s[0], s[1], s[2], Math.round(s[3] * detAlphaScale)];
          },
          getLineWidth: (d) => (d.id === selectedFeatureId || d.id === hoveredFeatureId ? 2.6 : 1.5),
          lineWidthUnits: 'pixels',
          onHover: (info) => {
            if (info.object) {
              setHoveredFeatureId(info.object.id);
              setHoverScreenPos({ x: info.x, y: info.y });
            } else {
              setHoveredFeatureId(null);
              setHoverScreenPos(null);
            }
          },
          onClick: (info) => {
            if (info.object && toolMode !== 'pan') {
              setSelectedFeatureId(info.object.id);
              return true;
            }
            return false;
          },
          updateTriggers: {
            getFillColor: [detAlphaScale, selectedFeatureId, hoveredFeatureId],
            getLineColor: [detAlphaScale, selectedFeatureId, hoveredFeatureId],
            getLineWidth: [selectedFeatureId, hoveredFeatureId],
          },
        })
      );
    }

    if (scene) {
      const dashData: Array<{ path: [number, number][] }> = [];
      for (const roi of visibleRois) {
        const segs = createDashSegments(roi.geometry.coordinates[0], scene.gsdCm >= 500 ? 65 : 18);
        for (const path of segs) dashData.push({ path });
      }
      if (dashData.length > 0) {
        deckLayers.push(
          new PathLayer<{ path: [number, number][] }>({
            id: 'roi-dashed-borders',
            data: dashData,
            getPath: (d) => d.path,
            getColor: [248, 250, 252, 235],
            getWidth: 2,
            widthUnits: 'pixels',
            capRounded: false,
          })
        );
      }
    }

    if (isDrawingRoi && draftRoiVertices.length > 0) {
      if (draftRoiVertices.length >= 3) {
        deckLayers.push(
          new PolygonLayer({
            id: 'draft-roi-fill',
            data: [{ poly: [...draftRoiVertices, draftRoiVertices[0]] }],
            getPolygon: (d: { poly: [number, number][] }) => d.poly,
            getFillColor: [212, 252, 52, 48],
            getLineColor: [212, 252, 52, 255],
            lineWidthUnits: 'pixels',
            getLineWidth: 2,
          })
        );
      } else if (draftRoiVertices.length === 2) {
        deckLayers.push(
          new PathLayer({
            id: 'draft-roi-line',
            data: [{ path: draftRoiVertices }],
            getPath: (d: { path: [number, number][] }) => d.path,
            getColor: [212, 252, 52, 255],
            widthUnits: 'pixels',
            getWidth: 2,
          })
        );
      }
      deckLayers.push(
        new ScatterplotLayer({
          id: 'draft-roi-pts',
          data: draftRoiVertices,
          getPosition: (d: [number, number]) => d,
          getFillColor: [212, 252, 52, 255],
          getLineColor: [255, 255, 255, 255],
          stroked: true,
          radiusUnits: 'pixels',
          getRadius: 5,
          lineWidthUnits: 'pixels',
          getLineWidth: 1.5,
        })
      );
    }

    if (measurePoints.length > 0) {
      if (toolMode === 'measure-area' && measurePoints.length >= 3) {
        deckLayers.push(
          new PolygonLayer({
            id: 'measure-poly',
            data: [{ poly: [...measurePoints, measurePoints[0]] }],
            getPolygon: (d: { poly: [number, number][] }) => d.poly,
            getFillColor: [212, 252, 52, 52],
            getLineColor: [212, 252, 52, 255],
            lineWidthUnits: 'pixels',
            getLineWidth: 2,
          })
        );
      } else if (measurePoints.length >= 2) {
        deckLayers.push(
          new PathLayer({
            id: 'measure-line',
            data: [{ path: measurePoints }],
            getPath: (d: { path: [number, number][] }) => d.path,
            getColor: [212, 252, 52, 255],
            widthUnits: 'pixels',
            getWidth: 2.5,
          })
        );
      }
      deckLayers.push(
        new ScatterplotLayer({
          id: 'measure-pts',
          data: measurePoints,
          getPosition: (d: [number, number]) => d,
          getFillColor: [11, 11, 12, 255],
          getLineColor: [212, 252, 52, 255],
          stroked: true,
          radiusUnits: 'pixels',
          getRadius: 4.5,
          lineWidthUnits: 'pixels',
          getLineWidth: 2,
        })
      );
    }

    overlay.setProps({ layers: deckLayers });
  }, [
    mapReady,
    scene,
    layers,
    filteredFeatures,
    visibleRois,
    selectedFeatureId,
    hoveredFeatureId,
    isDrawingRoi,
    draftRoiVertices,
    measurePoints,
    toolMode,
    setHoveredFeatureId,
    setSelectedFeatureId,
  ]);

  useEffect(() => {
    if (!flyToRequest) return;
    if (useCanvasFallback) {
      setFbCam({ zoom: flyToRequest.bounds ? 1.3 : 2.1, panX: 0, panY: 0 });
      return;
    }
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (flyToRequest.bounds) {
      const [minLng, minLat, maxLng, maxLat] = flyToRequest.bounds;
      map.fitBounds(
        [
          [minLng, minLat],
          [maxLng, maxLat],
        ],
        { padding: 64, duration: 650, maxZoom: 17.5 }
      );
    } else {
      map.flyTo({
        center: flyToRequest.center,
        zoom: flyToRequest.zoom ?? 17.2,
        duration: 650,
        essential: true,
      });
    }
  }, [flyToRequest, mapReady, useCanvasFallback]);

  useEffect(() => {
    if (!draggingSwipe) return;
    const onMove = (e: MouseEvent) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      setSwipePercent(pct);
    };
    const onUp = () => setDraggingSwipe(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draggingSwipe, setSwipePercent]);

  const projectedSceneRect = useMemo(() => {
    void screenTick;
    const map = mapRef.current;
    if (!map || !mapReady || toolMode !== 'swipe' || !scene) return null;
    const [minLng, minLat, maxLng, maxLat] = scene.bounds;
    const tl = map.project([minLng, maxLat]);
    const br = map.project([maxLng, minLat]);
    return { left: tl.x, top: tl.y, width: br.x - tl.x, height: br.y - tl.y };
  }, [mapReady, toolMode, scene, screenTick]);

  const roiLabels = useMemo(() => {
    void screenTick;
    const map = mapRef.current;
    if (!map || !mapReady || useCanvasFallback || !scene) return [];
    return visibleRois.map((roi) => {
      const [minLng, , , maxLat] = turf.bbox(turf.polygon(roi.geometry.coordinates));
      const p = map.project([minLng, maxLat]);
      return { id: roi.id, name: roi.name.replace(/\s*\(.+\)$/, ''), x: p.x, y: p.y };
    });
  }, [visibleRois, mapReady, useCanvasFallback, screenTick, scene]);

  const activeTooltip = useMemo(() => {
    void screenTick;
    if (!scene) return null;
    const targetId = hoveredFeatureId ?? selectedFeatureId;
    if (!targetId) return null;
    const feature = filteredFeatures.find((f) => f.id === targetId);
    if (!feature) return null;

    if (hoveredFeatureId && hoverScreenPos) {
      return { feature, x: hoverScreenPos.x, y: hoverScreenPos.y };
    }
    const map = mapRef.current;
    if (map && mapReady && !useCanvasFallback) {
      const p = map.project(feature.centroid);
      return { feature, x: p.x, y: p.y };
    }
    if (useCanvasFallback && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const [minLng, minLat, maxLng, maxLat] = scene.bounds;
      const nx = (feature.centroid[0] - minLng) / (maxLng - minLng);
      const ny = (maxLat - feature.centroid[1]) / (maxLat - minLat);
      return { feature, x: nx * rect.width, y: ny * rect.height };
    }
    return null;
  }, [hoveredFeatureId, selectedFeatureId, filteredFeatures, hoverScreenPos, mapReady, useCanvasFallback, scene, screenTick]);

  const handleFitRoi = useCallback(() => {
    if (!scene) return;
    if (visibleRois.length > 0) {
      const fc = turf.featureCollection(visibleRois.map((r) => turf.polygon(r.geometry.coordinates)));
      const bb = turf.bbox(fc) as [number, number, number, number];
      if (useCanvasFallback) {
        setFbCam({ zoom: 1.25, panX: 0, panY: 0 });
      } else {
        mapRef.current?.fitBounds(
          [
            [bb[0], bb[1]],
            [bb[2], bb[3]],
          ],
          { padding: 72, duration: 550 }
        );
      }
    } else {
      const [minLng, minLat, maxLng, maxLat] = scene.bounds;
      if (useCanvasFallback) {
        setFbCam({ zoom: 1.0, panX: 0, panY: 0 });
      } else {
        mapRef.current?.fitBounds(
          [
            [minLng, minLat],
            [maxLng, maxLat],
          ],
          { padding: 20, duration: 550 }
        );
      }
    }
  }, [visibleRois, scene, useCanvasFallback]);

  const handleZoom = (delta: number) => {
    if (useCanvasFallback) {
      setFbCam((c) => ({ ...c, zoom: Math.max(0.7, Math.min(4.5, +(c.zoom + delta * 0.35).toFixed(2))) }));
      return;
    }
    const map = mapRef.current;
    if (!map) return;
    map.zoomTo(map.getZoom() + delta, { duration: 220 });
  };

  // Fallback 2D canvas renderer if WebGL is unavailable
  useEffect(() => {
    if (!useCanvasFallback) return;
    const canvas = fallbackCanvasRef.current;
    const host = containerRef.current;
    if (!canvas || !host) return;
    const w = host.clientWidth || 800;
    const h = host.clientHeight || 600;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#111113';
    ctx.fillRect(0, 0, w, h);
    if (!scene) return;

    const drawW = w * fbCam.zoom;
    const drawH = h * fbCam.zoom;
    const ox = (w - drawW) / 2 + fbCam.panX;
    const oy = (h - drawH) / 2 + fbCam.panY;

    const rgbImg = new Image();
    const ndviImg = new Image();
    if (rgbDisplayUrl) rgbImg.src = rgbDisplayUrl;
    if (ndviDisplayUrl) ndviImg.src = ndviDisplayUrl;

    const paint = () => {
      ctx.fillStyle = '#111113';
      ctx.fillRect(0, 0, w, h);
      const bottomUp = [...layers].reverse();
      for (const l of bottomUp) {
        if (!l.visible || l.opacity <= 0) continue;
        ctx.save();
        ctx.globalAlpha = l.opacity / 100;
        if (l.type === 'raster-rgb' && rgbDisplayUrl && rgbImg.complete) {
          ctx.drawImage(rgbImg, ox, oy, drawW, drawH);
        }
        if (l.type === 'raster-ndvi' && ndviDisplayUrl && ndviImg.complete) {
          ctx.drawImage(ndviImg, ox, oy, drawW, drawH);
        }
        if (l.type === 'raster-sam2' && raster?.samMaskCanvas) {
          ctx.drawImage(raster.samMaskCanvas, ox, oy, drawW, drawH);
        }
        ctx.restore();
      }
      if (toolMode === 'swipe' && ndviDisplayUrl && ndviImg.complete) {
        const sx = (swipePercent / 100) * w;
        ctx.save();
        ctx.beginPath();
        ctx.rect(sx, 0, w - sx, h);
        ctx.clip();
        ctx.drawImage(ndviImg, ox, oy, drawW, drawH);
        ctx.restore();
      }

      const [minLng, minLat, maxLng, maxLat] = scene.bounds;
      const project = (lng: number, lat: number): [number, number] => [
        ox + ((lng - minLng) / (maxLng - minLng)) * drawW,
        oy + ((maxLat - lat) / (maxLat - minLat)) * drawH,
      ];

      const detCfg = layers.find((l) => l.type === 'vector-detections');
      if (detCfg?.visible && detCfg.opacity > 0) {
        for (const f of filteredFeatures) {
          const ring = f.geometry.coordinates[0];
          ctx.beginPath();
          ring.forEach(([lng, lat], i) => {
            const [x, y] = project(lng, lat);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          });
          ctx.closePath();
          const col = CLASS_COLORS[f.classLabel].hex;
          ctx.globalAlpha = (detCfg.opacity / 100) * (f.verifiedStatus === 'rejected' ? 0.16 : 0.34);
          ctx.fillStyle = col;
          ctx.fill();
          ctx.globalAlpha = detCfg.opacity / 100;
          ctx.strokeStyle = f.id === selectedFeatureId ? '#FFFFFF' : col;
          ctx.lineWidth = f.id === selectedFeatureId ? 2.2 : 1.3;
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }

      ctx.save();
      ctx.setLineDash([7, 5]);
      ctx.strokeStyle = '#F8FAFC';
      ctx.lineWidth = 2;
      for (const roi of visibleRois) {
        const ring = roi.geometry.coordinates[0];
        ctx.beginPath();
        ring.forEach(([lng, lat], i) => {
          const [x, y] = project(lng, lat);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.closePath();
        ctx.stroke();
      }
      ctx.restore();
    };

    rgbImg.onload = paint;
    ndviImg.onload = paint;
    paint();
  }, [
    useCanvasFallback,
    fbCam,
    layers,
    rgbDisplayUrl,
    ndviDisplayUrl,
    raster,
    filteredFeatures,
    visibleRois,
    selectedFeatureId,
    scene,
    toolMode,
    swipePercent,
    screenTick,
  ]);

  const tools: Array<{ mode: MapToolMode; label: string; icon: React.ReactNode }> = [
    { mode: 'pan', label: 'Pan', icon: <Hand className="w-3.5 h-3.5" /> },
    { mode: 'select', label: 'Select', icon: <MousePointer2 className="w-3.5 h-3.5" /> },
    { mode: 'measure-distance', label: 'Measure Distance', icon: <Ruler className="w-3.5 h-3.5" /> },
    { mode: 'measure-area', label: 'Measure Area', icon: <Pentagon className="w-3.5 h-3.5" /> },
    { mode: 'swipe', label: 'Split-Screen Swipe Compare', icon: <Columns2 className="w-3.5 h-3.5" /> },
  ];

  const cursorClass = isDrawingRoi
    ? 'cursor-crosshair'
    : toolMode === 'measure-distance' || toolMode === 'measure-area'
      ? 'cursor-crosshair'
      : toolMode === 'pan'
        ? 'cursor-grab active:cursor-grabbing'
        : 'cursor-default';

  const defaultCenter: [number, number] = scene ? scene.center : [0, 20];

  return (
    <div
      ref={containerRef}
      className={`relative flex-1 h-full bg-bg-base overflow-hidden select-none ${cursorClass}`}
    >
      {!useCanvasFallback && <div ref={mapContainerRef} className="absolute inset-0 w-full h-full" />}

      {useCanvasFallback && (
        <canvas
          ref={fallbackCanvasRef}
          onWheel={(e) => {
            e.preventDefault();
            handleZoom(e.deltaY < 0 ? 0.8 : -0.8);
          }}
          onMouseDown={(e) => {
            fbDragRef.current = { active: true, x: e.clientX, y: e.clientY, px: fbCam.panX, py: fbCam.panY };
          }}
          onMouseMove={(e) => {
            if (!scene) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const [minLng, minLat, maxLng, maxLat] = scene.bounds;
            const lng = minLng + ((e.clientX - rect.left) / rect.width) * (maxLng - minLng);
            const lat = maxLat - ((e.clientY - rect.top) / rect.height) * (maxLat - minLat);
            setCursorCoords({ lng: +lng.toFixed(6), lat: +lat.toFixed(6) });
            if (fbDragRef.current.active && toolMode === 'pan') {
              setFbCam((c) => ({
                ...c,
                panX: fbDragRef.current.px + (e.clientX - fbDragRef.current.x),
                panY: fbDragRef.current.py + (e.clientY - fbDragRef.current.y),
              }));
            }
          }}
          onMouseUp={() => {
            fbDragRef.current.active = false;
          }}
          className="absolute inset-0 w-full h-full"
        />
      )}

      {/* Non-blocking Workspace Onboarding Card when user has zero scenes */}
      {!scene && (
        <div className="absolute inset-0 z-20 pointer-events-none flex items-center justify-center p-4">
          <div className="pointer-events-auto max-w-md w-full rounded-md bg-bg-surface/95 backdrop-blur-md border border-border-subtle shadow-2xl p-5 space-y-3.5 text-center">
            <div className="w-10 h-10 mx-auto rounded-md bg-accent-focus/12 border border-accent-focus/35 flex items-center justify-center">
              <Globe2 className="w-5 h-5 text-accent-focus" />
            </div>
            <div>
              <h3 className="text-[14.5px] font-semibold text-text-primary">No Active Geospatial Scene</h3>
              <p className="text-[12px] text-text-muted mt-1 leading-relaxed">
                Browse live Sentinel-2 L2A &amp; OpenAerialMap catalogs or upload a GeoTIFF via chunked multipart transfer into RustFS.
              </p>
            </div>
            <div className="flex items-center justify-center gap-2.5 pt-1">
              <button
                onClick={() => setGisHubOpen(true)}
                className="h-9 px-3.5 rounded bg-accent-primary hover:bg-accent-primary-hover text-accent-primary-fg text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Globe2 className="w-3.5 h-3.5" />
                <span>Browse GIS Sources</span>
              </button>
              <button
                onClick={() => setActiveRoute('resources')}
                className="h-9 px-3.5 rounded border border-border-subtle bg-bg-elevated hover:bg-bg-elevated-hover text-text-primary text-[12px] font-medium flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <FolderUp className="w-3.5 h-3.5 text-accent-focus" />
                <span>Upload GeoTIFF</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* GeoTIFF / COG Decoding Indicator */}
      {scene && rasterLoading && (
        <div className="absolute top-14 right-3 z-20 px-3 py-1.5 rounded bg-bg-surface/95 border border-accent-focus/50 text-[11px] font-mono text-accent-focus-text flex items-center gap-2 shadow-md">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>Decoding GeoTIFF COG bands...</span>
        </div>
      )}

      {/* Synchronized Split-Screen Swipe Compare Overlay */}
      {toolMode === 'swipe' && scene && ndviDisplayUrl && (
        <>
          {!useCanvasFallback && projectedSceneRect && (
            <div
              className="absolute inset-0 pointer-events-none z-10 overflow-hidden"
              style={{ clipPath: `inset(0 0 0 ${swipePercent}%)` }}
            >
              <img
                src={ndviDisplayUrl}
                alt="NDVI spectral comparison pane"
                referrerPolicy="no-referrer"
                className="absolute max-w-none opacity-92"
                style={{
                  left: projectedSceneRect.left,
                  top: projectedSceneRect.top,
                  width: projectedSceneRect.width,
                  height: projectedSceneRect.height,
                }}
              />
            </div>
          )}

          <div className="absolute top-14 left-3 z-20 pointer-events-none px-2 py-1 rounded bg-bg-surface/92 border border-border-subtle text-[10.5px] font-mono text-text-primary shadow-sm">
            RGB Raster
          </div>
          <div className="absolute top-14 right-3 z-20 pointer-events-none px-2 py-1 rounded bg-bg-surface/92 border border-accent-focus/50 text-[10.5px] font-mono text-accent-focus-text shadow-sm">
            NDVI Spectral (WebGL2)
          </div>

          <div
            onMouseDown={(e) => {
              e.stopPropagation();
              setDraggingSwipe(true);
            }}
            style={{ left: `${swipePercent}%` }}
            className="absolute inset-y-0 w-0.5 bg-accent-focus z-20 cursor-ew-resize"
          >
            <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-7 h-7 rounded-full bg-bg-surface border-2 border-accent-focus text-accent-focus-text flex items-center justify-center shadow-lg">
              <Columns2 className="w-3.5 h-3.5" />
            </div>
          </div>
        </>
      )}

      {/* Projected ROI Corner Labels */}
      {roiLabels.map((lbl) => (
        <div
          key={lbl.id}
          style={{ left: lbl.x, top: Math.max(52, lbl.y - 24) }}
          className="absolute z-10 pointer-events-none text-[11.5px] font-medium text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)] whitespace-nowrap"
        >
          Inference Area: {lbl.name}
        </div>
      ))}

      {/* Clean Single Floating Tooltip on Hover / Selection */}
      {activeTooltip && (
        <div
          style={{
            left: Math.min(
              (containerRef.current?.clientWidth ?? 800) - 270,
              Math.max(12, activeTooltip.x + 14)
            ),
            top: Math.max(56, activeTooltip.y - 42),
          }}
          className="absolute z-20 pointer-events-none px-2.5 py-1.5 rounded bg-bg-surface/95 border border-border-subtle shadow-xl flex items-center gap-2 text-[11.5px] whitespace-nowrap"
        >
          <span
            className="w-2 h-2 rounded-[2px] shrink-0"
            style={{ backgroundColor: CLASS_COLORS[activeTooltip.feature.classLabel].hex }}
          />
          <span className="font-semibold text-text-primary">{activeTooltip.feature.displayCode}</span>
          <span className="text-border-strong">|</span>
          <span className="font-mono tabular-nums text-text-muted">
            Conf:{' '}
            <span className="text-accent-focus-text font-medium">
              {(activeTooltip.feature.confidence * 100).toFixed(1)}%
            </span>
          </span>
          <span className="text-border-strong">|</span>
          <span className="font-mono tabular-nums text-text-muted">
            Area: {activeTooltip.feature.areaSqm} sqm
          </span>
        </div>
      )}

      {!leftSidebarOpen && (
        <button
          onClick={() => setLeftSidebarOpen(true)}
          title="Open Layers & ROIs"
          className="absolute top-3 left-3 z-20 h-8 px-2.5 rounded bg-bg-surface/95 border border-border-subtle text-[11.5px] font-medium text-text-primary hover:border-border-strong flex items-center gap-1 shadow-sm cursor-pointer"
        >
          <ChevronRight className="w-3.5 h-3.5" />
          <span>Layers</span>
        </button>
      )}

      {/* Top-Left Feature Search */}
      <div className={`absolute top-3 z-20 ${leftSidebarOpen ? 'left-3' : 'left-24'}`}>
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchInput}
            onFocus={() => setSearchOpen(true)}
            onBlur={() => setTimeout(() => setSearchOpen(false), 180)}
            onChange={(e) => {
              setSearchInput(e.target.value);
              setSearchOpen(true);
            }}
            placeholder="Find object (#ANM-01, Building)..."
            className="h-8 w-52 pl-8 pr-7 rounded bg-bg-surface/95 backdrop-blur-sm border border-border-subtle text-[11.5px] text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-focus shadow-sm"
          />
          {searchInput && (
            <button
              onClick={() => setSearchInput('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
        {searchOpen && searchResults.length > 0 && (
          <div className="mt-1 w-60 rounded bg-bg-surface border border-border-subtle shadow-xl py-1">
            {searchResults.map((f) => (
              <button
                key={f.id}
                onMouseDown={() => {
                  setSelectedFeatureId(f.id);
                  requestFlyTo(f.centroid, 17.5);
                  setSearchInput(f.displayCode);
                  setSearchOpen(false);
                }}
                className="w-full px-2.5 py-1.5 text-left text-[11.5px] hover:bg-bg-elevated flex items-center justify-between cursor-pointer"
              >
                <span className="flex items-center gap-2 text-text-primary font-medium truncate">
                  <span
                    className="w-2 h-2 rounded-[1px] shrink-0"
                    style={{ backgroundColor: CLASS_COLORS[f.classLabel].hex }}
                  />
                  <span className="truncate">{f.displayCode}</span>
                </span>
                <span className="font-mono tabular-nums text-[10.5px] text-text-muted shrink-0 ml-2">
                  {(f.confidence * 100).toFixed(0)}%
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Single Top-Center Floating Toolbar */}
      <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-0.5 p-1 rounded bg-bg-surface/95 backdrop-blur-sm border border-border-subtle shadow-lg">
        {tools.map((t) => {
          const active = toolMode === t.mode && !isDrawingRoi;
          return (
            <button
              key={t.mode}
              onClick={() => setToolMode(t.mode)}
              title={t.label}
              aria-label={t.label}
              className={`h-7 px-2.5 rounded-[4px] flex items-center gap-1.5 text-[11.5px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                active
                  ? 'bg-accent-focus text-accent-primary-fg font-semibold'
                  : 'text-text-muted hover:text-text-primary hover:bg-bg-elevated'
              }`}
            >
              {t.icon}
              <span className="hidden xl:inline">
                {t.mode === 'measure-distance'
                  ? 'Distance'
                  : t.mode === 'measure-area'
                    ? 'Area'
                    : t.mode === 'swipe'
                      ? 'Swipe'
                      : t.label}
              </span>
            </button>
          );
        })}
      </div>

      {(toolMode === 'measure-distance' || toolMode === 'measure-area') && (
        <div className="absolute top-14 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2.5 px-3 py-1.5 rounded bg-bg-surface/95 border border-accent-focus/50 text-[11.5px] shadow-md">
          <span className="text-text-muted">
            {measureReadout
              ? `${toolMode === 'measure-distance' ? 'Distance' : 'Area'}: `
              : `Click canvas to ${toolMode === 'measure-distance' ? 'measure distance (2+ pts)' : 'measure area (3+ pts)'}`}
          </span>
          {measureReadout && (
            <span className="font-mono tabular-nums font-semibold text-accent-focus-text">{measureReadout}</span>
          )}
          {measurePoints.length > 0 && (
            <button
              onClick={clearMeasurePoints}
              className="text-text-muted hover:text-rose-500 text-[11px] flex items-center gap-0.5 pl-1 border-l border-border-subtle cursor-pointer"
            >
              <X className="w-3 h-3" /> Clear
            </button>
          )}
        </div>
      )}

      {/* Bottom-Left Attribute Table Toggle */}
      <button
        onClick={() => setAttributeTableOpen(!attributeTableOpen)}
        className={`absolute bottom-3 left-3 z-20 h-7 px-2.5 rounded border text-[11px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer shadow-sm ${
          attributeTableOpen
            ? 'bg-accent-focus/12 border-accent-focus/50 text-accent-focus-text'
            : 'bg-bg-surface/95 border-border-subtle text-text-primary hover:border-border-strong'
        }`}
      >
        <Table2 className="w-3.5 h-3.5" />
        <span>Attributes ({filteredFeatures.length})</span>
      </button>

      {/* Bottom-Right Compact Controls */}
      <div className="absolute bottom-3 right-3 z-20 flex flex-col items-end gap-2">
        <div className="flex flex-col rounded bg-bg-surface/95 border border-border-subtle overflow-hidden shadow-lg">
          <button
            onClick={() => handleZoom(1)}
            title="Zoom in"
            aria-label="Zoom in"
            className="w-8 h-8 flex items-center justify-center text-text-primary hover:bg-bg-elevated border-b border-border-subtle cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => handleZoom(-1)}
            title="Zoom out"
            aria-label="Zoom out"
            className="w-8 h-8 flex items-center justify-center text-text-primary hover:bg-bg-elevated border-b border-border-subtle cursor-pointer"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={handleFitRoi}
            disabled={!scene}
            title="Fit active ROI"
            aria-label="Fit ROI"
            className="w-8 h-8 flex items-center justify-center text-accent-focus-text hover:bg-bg-elevated disabled:opacity-40 cursor-pointer"
          >
            <Crosshair className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleFitRoi}
            disabled={!scene}
            className="h-6 px-2 rounded bg-bg-surface/95 border border-border-subtle text-[10.5px] font-medium text-text-primary hover:border-accent-focus hover:text-accent-focus-text disabled:opacity-40 flex items-center gap-1 cursor-pointer whitespace-nowrap shadow-sm"
          >
            <Crosshair className="w-3 h-3" />
            <span>Fit ROI</span>
          </button>
          <div className="h-6 px-2.5 rounded bg-bg-surface/95 border border-border-subtle flex items-center gap-2 text-[10.5px] font-mono tabular-nums text-text-primary whitespace-nowrap shadow-sm">
            <span>Lat: {(cursorCoords?.lat ?? defaultCenter[1]).toFixed(6)}</span>
            <span className="text-border-strong">|</span>
            <span>Lon: {(cursorCoords?.lng ?? defaultCenter[0]).toFixed(6)}</span>
            <span className="text-border-strong">|</span>
            <span className="text-accent-focus-text font-medium">{scene?.epsgCode ?? 'EPSG:4326'}</span>
          </div>
        </div>
      </div>
    </div>
  );
};
