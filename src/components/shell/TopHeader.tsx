import React, { useState } from 'react';
import {
  Bell,
  ChevronDown,
  Database,
  Globe,
  HardDrive,
  LogOut,
  Moon,
  Plus,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { clearCachedRasters } from '../../services/hybridAdapter';
import { useConnectionStore } from '../../stores/useConnectionStore';
import { useMapStore } from '../../stores/useMapStore';
import { useResourceStore } from '../../stores/useResourceStore';
import type { WorkspaceRoute } from '../../types/geospatial';

const NAV_TABS: Array<{ route: WorkspaceRoute; label: string; shortLabel: string }> = [
  { route: 'map', label: 'Interactive Map', shortLabel: 'Map' },
  { route: 'studio', label: 'Workflow Studio', shortLabel: 'Studio' },
  { route: 'resources', label: 'Resource Manager', shortLabel: 'Resources' },
];

export const TopHeader: React.FC = () => {
  const {
    activeRoute,
    setActiveRoute,
    executorStatus,
    theme,
    toggleTheme,
    user,
    systemStatus,
    logout,
    setSettingsOpen,
    notificationsOpen,
    setNotificationsOpen,
    notifications,
    setGisHubOpen,
    showToast,
  } = useConnectionStore();

  const projects = useMapStore((s) => s.projects);
  const activeProjectId = useMapStore((s) => s.activeProjectId);
  const selectProject = useMapStore((s) => s.selectProject);
  const createProjectOnServer = useMapStore((s) => s.createProjectOnServer);
  const runningJobs = useResourceStore(
    (s) => s.jobs.filter((j) => j.status === 'running').length
  );

  const [newProjOpen, setNewProjOpen] = useState(false);
  const [projName, setProjName] = useState('');
  const [projRegion, setProjRegion] = useState('Global EPSG:4326');
  const [creatingProj, setCreatingProj] = useState(false);

  const unreadCount = notifications.filter((n) => !n.read).length;

  const statusMeta =
    executorStatus === 'running'
      ? { label: 'Running', dot: 'bg-emerald-500 animate-pulse', text: 'text-emerald-600 dark:text-emerald-400' }
      : executorStatus === 'offline'
        ? { label: 'Offline', dot: 'bg-rose-500', text: 'text-rose-600 dark:text-rose-400' }
        : { label: 'Ready', dot: 'bg-accent-focus', text: 'text-accent-focus-text' };

  const dbOnline = Boolean(systemStatus?.db.connected);
  const rustfsOnline = Boolean(systemStatus?.rustfs.connected);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projName.trim() || creatingProj) return;
    setCreatingProj(true);
    try {
      const created = await createProjectOnServer(projName.trim(), projRegion.trim() || 'EPSG:4326');
      setProjName('');
      setNewProjOpen(false);
      showToast(`Project "${created.name}" created.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to create project', 'error');
    } finally {
      setCreatingProj(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    useMapStore.getState().resetAll();
    useResourceStore.getState().resetResources();
    clearCachedRasters();
  };

  return (
    <header className="h-12 shrink-0 bg-bg-surface border-b border-border-subtle px-3 flex items-center justify-between gap-3 select-none z-30 relative">
      {/* Zone 1: Brand Logo + Title + Workspace Project Selector */}
      <div className="flex items-center gap-2.5 shrink-0 min-w-0">
        <button
          onClick={() => setActiveRoute('map')}
          className="flex items-center gap-2 shrink-0 cursor-pointer group"
        >
          <svg
            width="24"
            height="24"
            viewBox="0 0 28 28"
            fill="none"
            aria-hidden="true"
            className="shrink-0"
          >
            <path
              d="M14 2L24.5 8V20L14 26L3.5 20V8L14 2Z"
              stroke="var(--contrast-white)"
              strokeWidth="2.1"
              fill="var(--bg-elevated)"
            />
            <path d="M14 2V14M14 14L24.5 8M14 14L3.5 8" stroke="var(--contrast-white)" strokeWidth="1.4" strokeOpacity="0.65" />
            <path d="M14 14V26" stroke="#D4FC34" strokeWidth="2.0" />
          </svg>
          <span className="text-[15px] font-bold tracking-tight text-text-primary whitespace-nowrap">
            Web GIS
          </span>
        </button>

        <span className="h-4 w-px bg-border-subtle hidden sm:block" aria-hidden="true" />

        <div className="hidden sm:flex items-center gap-1 relative">
          <div className="relative flex items-center">
            <select
              value={activeProjectId ?? ''}
              onChange={(e) => {
                if (e.target.value) selectProject(e.target.value);
              }}
              aria-label="Select workspace project"
              className="appearance-none h-7 pl-2 pr-6 rounded bg-bg-elevated border border-border-subtle hover:border-border-strong text-[12px] font-medium text-text-primary focus:outline-none focus:border-accent-focus cursor-pointer max-w-[165px] truncate"
            >
              {projects.length === 0 ? (
                <option value="">No projects yet</option>
              ) : (
                projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))
              )}
            </select>
            <ChevronDown className="w-3 h-3 text-text-muted absolute right-2 pointer-events-none" />
          </div>

          <button
            onClick={() => setNewProjOpen((v) => !v)}
            title="New workspace project"
            aria-label="Create new workspace project"
            className="w-7 h-7 rounded bg-bg-elevated border border-border-subtle hover:border-accent-focus text-text-muted hover:text-text-primary flex items-center justify-center cursor-pointer transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>

          {newProjOpen && (
            <form
              onSubmit={(e) => void handleCreateProject(e)}
              className="absolute top-9 left-0 w-72 rounded-md bg-bg-surface border border-border-subtle shadow-xl p-3 space-y-2.5 z-50"
            >
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold text-text-primary">Create Project</span>
                <button
                  type="button"
                  onClick={() => setNewProjOpen(false)}
                  className="text-text-muted hover:text-text-primary cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <input
                value={projName}
                onChange={(e) => setProjName(e.target.value)}
                placeholder="Project name (e.g. Harbor Survey)"
                required
                maxLength={120}
                className="w-full h-8 px-2.5 rounded bg-bg-elevated border border-border-subtle text-[12px] text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-focus"
              />
              <input
                value={projRegion}
                onChange={(e) => setProjRegion(e.target.value)}
                placeholder="Region / CRS"
                maxLength={120}
                className="w-full h-8 px-2.5 rounded bg-bg-elevated border border-border-subtle text-[12px] text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-focus"
              />
              <button
                type="submit"
                disabled={creatingProj || !projName.trim()}
                className="w-full h-7 rounded bg-accent-primary hover:bg-accent-primary-hover disabled:opacity-50 text-accent-primary-fg text-[11.5px] font-semibold cursor-pointer transition-colors"
              >
                {creatingProj ? 'Saving...' : 'Create in Database'}
              </button>
            </form>
          )}
        </div>
      </div>

      {/* Zone 2: Primary Workspace Navigation Tabs */}
      <nav aria-label="Workspace views" className="h-full flex items-stretch gap-1 sm:gap-2 overflow-x-auto">
        {NAV_TABS.map((tab) => {
          const active = activeRoute === tab.route;
          return (
            <button
              key={tab.route}
              onClick={() => setActiveRoute(tab.route)}
              className={`relative h-full px-3 flex items-center text-[12.5px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                active
                  ? 'text-accent-focus-text bg-accent-focus/10'
                  : 'text-text-muted hover:text-text-primary hover:bg-bg-elevated/60'
              }`}
            >
              <span className="hidden lg:inline">{tab.label}</span>
              <span className="lg:hidden">{tab.shortLabel}</span>
              {active && (
                <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-accent-focus" />
              )}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: GIS Sources + Infrastructure Status + Theme Toggle + Auth User */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          onClick={() => setGisHubOpen(true)}
          title="Download or import live Sentinel-2 / OpenAerialMap datasets"
          className="h-7 px-2.5 rounded bg-bg-elevated border border-border-subtle hover:border-accent-focus text-[11.5px] font-medium text-text-primary flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
        >
          <Globe className="w-3.5 h-3.5 text-accent-focus-text" />
          <span className="hidden md:inline">GIS Sources</span>
        </button>

        <button
          onClick={() => setSettingsOpen(true)}
          title="Inspect PostgreSQL, RustFS & Hybrid Engine status"
          className="hidden xl:flex items-center gap-2 h-7 px-2.5 rounded bg-bg-elevated border border-border-subtle hover:border-border-strong text-[11px] font-mono whitespace-nowrap cursor-pointer transition-colors"
        >
          <span className="inline-flex items-center gap-1 text-text-primary">
            <Database className={`w-3 h-3 ${dbOnline ? 'text-accent-focus' : 'text-rose-500'}`} />
            {dbOnline ? 'PostgreSQL' : 'Local Store'}
          </span>
          <span className="text-border-strong">|</span>
          <span className="inline-flex items-center gap-1 text-text-primary">
            <HardDrive className={`w-3 h-3 ${rustfsOnline ? 'text-accent-focus' : 'text-rose-500'}`} />
            {rustfsOnline ? 'RustFS' : 'Staging'}
          </span>
          <span className="text-border-strong">|</span>
          <span className={`inline-flex items-center gap-1.5 font-medium ${statusMeta.text}`}>
            <span className={`w-1.5 h-1.5 rounded-full ${statusMeta.dot}`} />
            {statusMeta.label}
          </span>
        </button>

        <button
          onClick={toggleTheme}
          title={theme === 'light' ? 'Switch to Dark Theme' : 'Switch to Light Theme'}
          aria-label={theme === 'light' ? 'Switch to Dark Theme' : 'Switch to Light Theme'}
          className="w-8 h-8 rounded flex items-center justify-center text-contrast-white/80 hover:text-contrast-white hover:bg-bg-elevated transition-colors cursor-pointer"
        >
          {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
        </button>

        <button
          onClick={() => setSettingsOpen(true)}
          title="Infrastructure & Storage Status"
          aria-label="Infrastructure and Storage Status"
          className="w-8 h-8 rounded flex items-center justify-center text-contrast-white/80 hover:text-contrast-white hover:bg-bg-elevated transition-colors cursor-pointer"
        >
          <Settings className="w-4 h-4" />
        </button>

        <button
          onClick={() => setNotificationsOpen(!notificationsOpen)}
          title="Notifications & Job Queue"
          aria-label="Notifications and Job Queue"
          className={`relative w-8 h-8 rounded flex items-center justify-center transition-colors cursor-pointer ${
            notificationsOpen
              ? 'bg-bg-elevated text-accent-focus-text'
              : 'text-contrast-white/80 hover:text-contrast-white hover:bg-bg-elevated'
          }`}
        >
          <Bell className="w-4 h-4" />
          {(unreadCount > 0 || runningJobs > 0) && (
            <span className="absolute top-1 right-1 min-w-[14px] h-[14px] px-0.5 rounded-full bg-accent-primary text-accent-primary-fg text-[9px] font-mono font-bold flex items-center justify-center tabular-nums">
              {unreadCount > 0 ? unreadCount : runningJobs}
            </span>
          )}
        </button>

        {user && (
          <div className="hidden md:flex items-center gap-1.5 pl-1.5 border-l border-border-subtle">
            <div className="text-right leading-tight max-w-[110px] truncate">
              <div className="text-[11px] font-medium text-text-primary truncate">{user.fullName}</div>
              <div className="text-[9.5px] font-mono uppercase text-accent-focus-text">{user.role}</div>
            </div>
            <button
              onClick={() => void handleLogout()}
              title="Sign out"
              aria-label="Sign out"
              className="w-7 h-7 rounded flex items-center justify-center text-text-muted hover:text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
};
