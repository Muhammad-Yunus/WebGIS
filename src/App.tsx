import React, { useEffect } from 'react';
import { Loader2 } from 'lucide-react';
import { AuthScreen } from './components/auth/AuthScreen';
import { InteractiveMapPage } from './components/map/InteractiveMapPage';
import { GisDataHubModal } from './components/resources/GisDataHubModal';
import { ResourceManagerPage } from './components/resources/ResourceManagerPage';
import { GlobalOverlays } from './components/shell/GlobalOverlays';
import { LeftIconRail } from './components/shell/LeftIconRail';
import { TopHeader } from './components/shell/TopHeader';
import { WorkflowStudioPage } from './components/studio/WorkflowStudioPage';
import { clearCachedRasters, loadWorkspaceFromServer } from './services/hybridAdapter';
import { useConnectionStore } from './stores/useConnectionStore';
import { useMapStore } from './stores/useMapStore';
import { useResourceStore } from './stores/useResourceStore';
import type { WorkspaceRoute } from './types/geospatial';

function routeFromHashOrPath(): WorkspaceRoute {
  const raw = (window.location.hash || window.location.pathname).toLowerCase();
  if (raw.includes('studio')) return 'studio';
  if (raw.includes('resource')) return 'resources';
  return 'map';
}

export function App() {
  const activeRoute = useConnectionStore((s) => s.activeRoute);
  const setActiveRoute = useConnectionStore((s) => s.setActiveRoute);
  const authLoading = useConnectionStore((s) => s.authLoading);
  const user = useConnectionStore((s) => s.user);
  const telemetry = useConnectionStore((s) => s.telemetry);
  const theme = useConnectionStore((s) => s.theme);
  const initAuthAndSystem = useConnectionStore((s) => s.initAuthAndSystem);
  const refreshSystemTelemetry = useConnectionStore((s) => s.refreshSystemTelemetry);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    root.dataset.theme = theme;
  }, [theme]);

  // Check authentication status and backend DB/RustFS readiness on mount
  useEffect(() => {
    void initAuthAndSystem();
  }, [initAuthAndSystem]);

  // Hydrate real workspace from PostgreSQL/RustFS once signed in; poll live server telemetry
  useEffect(() => {
    if (!user) {
      useMapStore.getState().resetAll();
      useResourceStore.getState().resetResources();
      clearCachedRasters();
      return;
    }

    void loadWorkspaceFromServer().catch((err) => {
      useConnectionStore
        .getState()
        .showToast(err instanceof Error ? err.message : 'Failed to load workspace state.', 'error');
    });
    void refreshSystemTelemetry();
    const id = window.setInterval(() => {
      void refreshSystemTelemetry();
    }, 4000);
    return () => window.clearInterval(id);
  }, [user, refreshSystemTelemetry]);

  // Append genuine OS CPU & RAM samples to Resource Manager sparklines whenever telemetry updates
  useEffect(() => {
    if (!telemetry?.server) return;
    const memPct =
      telemetry.server.totalMemMb > 0
        ? Math.round((telemetry.server.usedMemMb / telemetry.server.totalMemMb) * 100)
        : 0;
    useResourceStore.getState().pushHostSample(telemetry.server.cpuLoadPct, memPct);
  }, [telemetry]);

  // Sync route on mount & hash changes
  useEffect(() => {
    const initial = routeFromHashOrPath();
    if (initial !== useConnectionStore.getState().activeRoute) {
      setActiveRoute(initial);
    }
    const onHash = () => setActiveRoute(routeFromHashOrPath());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [setActiveRoute]);

  useEffect(() => {
    const targetHash = `#/${activeRoute}`;
    if (window.location.hash !== targetHash) {
      window.history.replaceState(null, '', targetHash);
    }
  }, [activeRoute]);

  // Global keyboard shortcuts (1/2/3 view switching, Esc to cancel draw/measure/overlays)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;

      if (e.key === 'Escape') {
        const map = useMapStore.getState();
        if (map.isDrawingRoi) map.cancelDrawingRoi();
        if (map.measurePoints.length > 0) map.clearMeasurePoints();
        const conn = useConnectionStore.getState();
        if (conn.gisHubOpen) conn.setGisHubOpen(false);
        if (conn.settingsOpen) conn.setSettingsOpen(false);
        if (conn.notificationsOpen) conn.setNotificationsOpen(false);
        if (conn.logsDrawerOpen) conn.setLogsDrawerOpen(false);
        if (conn.helpModalOpen) conn.setHelpModalOpen(false);
        return;
      }

      if (!useConnectionStore.getState().user) return;
      if (inInput || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '1') setActiveRoute('map');
      else if (e.key === '2') setActiveRoute('studio');
      else if (e.key === '3') setActiveRoute('resources');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setActiveRoute]);

  if (authLoading) {
    return (
      <div className="h-screen w-screen bg-bg-base text-text-primary flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-[13px] font-mono">
          <Loader2 className="w-4 h-4 animate-spin text-accent-focus" />
          <span>Connecting to Web GIS backend...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <AuthScreen />
        <GlobalOverlays />
      </>
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-bg-base text-text-primary">
      <TopHeader />
      <div className="flex-1 min-h-0 flex overflow-hidden relative">
        <LeftIconRail />
        <main className="flex-1 min-w-0 h-full flex overflow-hidden">
          {activeRoute === 'map' && <InteractiveMapPage />}
          {activeRoute === 'studio' && <WorkflowStudioPage />}
          {activeRoute === 'resources' && <ResourceManagerPage />}
        </main>
      </div>
      <GlobalOverlays />
      <GisDataHubModal />
    </div>
  );
}

export default App;
