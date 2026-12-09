import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Database,
  HardDrive,
  Info,
  RefreshCw,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import { useConnectionStore } from '../../stores/useConnectionStore';
import { useResourceStore } from '../../stores/useResourceStore';

export const GlobalOverlays: React.FC = () => {
  const {
    settingsOpen,
    setSettingsOpen,
    systemStatus,
    telemetry,
    refreshSystemTelemetry,
    notificationsOpen,
    setNotificationsOpen,
    notifications,
    dismissNotification,
    clearNotifications,
    logsDrawerOpen,
    setLogsDrawerOpen,
    helpModalOpen,
    setHelpModalOpen,
    setActiveRoute,
    toasts,
    dismissToast,
  } = useConnectionStore();

  const jobs = useResourceStore((s) => s.jobs);
  const logs = useResourceStore((s) => s.logs);
  const clearLogs = useResourceStore((s) => s.clearLogs);
  const [refreshing, setRefreshing] = useState(false);

  const handleRefreshHealth = async () => {
    setRefreshing(true);
    try {
      await refreshSystemTelemetry();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <>
      {/* Infrastructure & Storage Plane Diagnostics Modal */}
      {settingsOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => setSettingsOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl rounded-md bg-bg-surface border border-border-subtle shadow-2xl overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-border-subtle bg-bg-base flex items-center justify-between">
              <div>
                <h3 className="text-[14px] font-semibold text-text-primary">
                  Compute, PostgreSQL &amp; RustFS Storage Plane
                </h3>
                <p className="text-[11px] text-text-muted mt-0.5">
                  Live backend infrastructure status configured via server environment variables.
                </p>
              </div>
              <button
                onClick={() => setSettingsOpen(false)}
                className="text-text-muted hover:text-text-primary p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3.5 text-[12px] max-h-[75vh] overflow-y-auto">
              {/* PostgreSQL Connection */}
              <div className="p-3 rounded bg-bg-elevated border border-border-subtle space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 font-medium text-text-primary">
                    <Database className="w-4 h-4 text-accent-focus-text" />
                    PostgreSQL Persistence
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded font-mono text-[10.5px] ${
                      systemStatus?.db.connected
                        ? 'bg-accent-focus/12 text-accent-focus-text border border-accent-focus/30'
                        : 'bg-bg-surface text-text-muted border border-border-strong'
                    }`}
                  >
                    {systemStatus?.db.connected ? 'CONNECTED' : 'LOCAL FALLBACK'}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px] font-mono text-text-muted pt-1">
                  <div>Engine: <span className="text-text-primary">{systemStatus?.db.engine || 'unknown'}</span></div>
                  <div>Host: <span className="text-text-primary">{systemStatus?.db.host || 'Not configured'}</span></div>
                  <div>Database: <span className="text-text-primary">{systemStatus?.db.database || 'local-state'}</span></div>
                  <div>Env Vars: <span className="text-text-primary">DB_HOST, DB_USER, DB_NAME</span></div>
                </div>
                {systemStatus?.db.error && (
                  <p className="text-[11px] text-rose-600 dark:text-rose-400 font-mono">{systemStatus.db.error}</p>
                )}
              </div>

              {/* RustFS Object Storage */}
              <div className="p-3 rounded bg-bg-elevated border border-border-subtle space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 font-medium text-text-primary">
                    <HardDrive className="w-4 h-4 text-accent-focus-text" />
                    RustFS S3 Object Storage
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded font-mono text-[10.5px] ${
                      systemStatus?.rustfs.connected
                        ? 'bg-accent-focus/12 text-accent-focus-text border border-accent-focus/30'
                        : 'bg-bg-surface text-text-muted border border-border-strong'
                    }`}
                  >
                    {systemStatus?.rustfs.connected ? 'CONNECTED' : 'STAGING DIR'}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px] font-mono text-text-muted pt-1">
                  <div>Engine: <span className="text-text-primary">{systemStatus?.rustfs.engine || 'unknown'}</span></div>
                  <div>Bucket: <span className="text-text-primary">{systemStatus?.rustfs.bucket || 'webgis-data'}</span></div>
                  <div className="col-span-2 truncate">
                    Endpoint: <span className="text-text-primary">{systemStatus?.rustfs.endpoint || 'Using .webgis-storage local disk'}</span>
                  </div>
                </div>
                {systemStatus?.rustfs.error && (
                  <p className="text-[11px] text-rose-600 dark:text-rose-400 font-mono">{systemStatus.rustfs.error}</p>
                )}
              </div>

              {/* Live Server Hardware & Optional Remote Workers */}
              <div className="p-3 rounded bg-bg-elevated border border-border-subtle space-y-2">
                <div className="flex items-center gap-2 font-medium text-text-primary">
                  <Server className="w-4 h-4 text-accent-focus-text" />
                  Host Runtime &amp; Optional Workers
                </div>
                {telemetry ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] font-mono text-text-muted">
                    <div>Host: <span className="text-text-primary">{telemetry.server.hostname}</span></div>
                    <div>CPUs: <span className="text-text-primary">{telemetry.server.cpuCount} cores</span></div>
                    <div>CPU Load: <span className="text-accent-focus-text">{telemetry.server.cpuLoadPct}%</span></div>
                    <div>
                      RAM: <span className="text-text-primary">{(telemetry.server.usedMemMb / 1024).toFixed(1)}/{(telemetry.server.totalMemMb / 1024).toFixed(1)} GB</span>
                    </div>
                    <div>Uptime: <span className="text-text-primary">{telemetry.server.uptimeSec}s</span></div>
                    <div>
                      GPU Worker: <span className="text-text-primary">{telemetry.gpuWorkerUrl ? 'Configured' : 'Browser WebGL2'}</span>
                    </div>
                  </div>
                ) : (
                  <div className="text-[11px] text-text-muted flex items-center gap-1.5">
                    <Cpu className="w-3.5 h-3.5" />
                    <span>Telemetry loads automatically once authenticated.</span>
                  </div>
                )}
                <p className="text-[11px] text-text-muted leading-relaxed pt-1 border-t border-border-subtle">
                  Credentials (<span className="font-mono text-text-primary">DB_PASSWORD</span>,{' '}
                  <span className="font-mono text-text-primary">RUSTFS_SECRET_KEY</span>,{' '}
                  <span className="font-mono text-text-primary">SESSION_SECRET</span>) remain strictly server-side in environment configuration and are never exposed to the browser.
                </p>
              </div>
            </div>

            <div className="px-4 py-3 border-t border-border-subtle bg-bg-base flex items-center justify-between gap-2">
              <button
                onClick={() => void handleRefreshHealth()}
                disabled={refreshing}
                className="h-8 px-3 rounded border border-border-subtle bg-bg-elevated hover:bg-bg-elevated-hover text-[12px] font-medium text-accent-focus-text flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                <span>Refresh Health Check</span>
              </button>
              <button
                onClick={() => setSettingsOpen(false)}
                className="h-8 px-4 rounded bg-accent-primary hover:bg-accent-primary-hover text-accent-primary-fg text-[12px] font-semibold cursor-pointer transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Notifications & Job Queue Slide-Over Drawer */}
      {notificationsOpen && (
        <div className="fixed top-12 right-0 bottom-0 w-[340px] z-40 bg-bg-surface border-l border-border-subtle shadow-2xl flex flex-col">
          <div className="h-10 px-3.5 border-b border-border-subtle bg-bg-base flex items-center justify-between shrink-0">
            <span className="text-[12.5px] font-semibold text-text-primary">Notifications &amp; Job Queue</span>
            <div className="flex items-center gap-2">
              {notifications.length > 0 && (
                <button
                  onClick={clearNotifications}
                  className="text-[10.5px] text-text-muted hover:text-text-primary cursor-pointer"
                >
                  Clear all
                </button>
              )}
              <button
                onClick={() => setNotificationsOpen(false)}
                className="text-text-muted hover:text-text-primary p-0.5 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-border-subtle">
            <div className="p-3 space-y-2">
              <div className="flex items-center justify-between text-[11px] font-medium text-text-muted">
                <span>Recorded Jobs ({jobs.length})</span>
                <button
                  onClick={() => {
                    setActiveRoute('resources');
                    setNotificationsOpen(false);
                  }}
                  className="text-accent-focus-text hover:underline cursor-pointer"
                >
                  Open monitor
                </button>
              </div>
              {jobs.slice(0, 4).map((job) => (
                <div key={job.id} className="p-2.5 rounded bg-bg-elevated border border-border-subtle space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11.5px]">
                    <span className="font-medium text-text-primary truncate">{job.name}</span>
                    <span className="font-mono tabular-nums text-[10.5px] text-accent-focus-text shrink-0">
                      {job.progress}%
                    </span>
                  </div>
                  <div className="h-1 rounded-full bg-border-subtle overflow-hidden">
                    <div
                      className={`h-full ${
                        job.status === 'completed'
                          ? 'bg-emerald-500'
                          : job.status === 'failed'
                            ? 'bg-rose-500'
                            : 'bg-accent-focus'
                      }`}
                      style={{ width: `${job.progress}%` }}
                    />
                  </div>
                  <div className="text-[10px] font-mono text-text-muted truncate">{job.detail}</div>
                </div>
              ))}
              {jobs.length === 0 && (
                <div className="py-4 text-center text-[11px] text-text-muted">
                  No jobs recorded yet. Run a DAG pipeline or upload a GeoTIFF to view job history.
                </div>
              )}
            </div>

            <div className="p-3 space-y-2">
              <div className="text-[11px] font-medium text-text-muted">Recent Events</div>
              {notifications.map((n) => (
                <div
                  key={n.id}
                  onClick={() => {
                    if (n.actionRoute) {
                      setActiveRoute(n.actionRoute);
                      setNotificationsOpen(false);
                    }
                  }}
                  className="p-2.5 rounded bg-bg-elevated border border-border-subtle hover:border-border-strong cursor-pointer space-y-1 relative group"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0">
                      {n.level === 'success' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 mt-0.5 shrink-0" />
                      ) : n.level === 'warn' ? (
                        <AlertTriangle className="w-3.5 h-3.5 text-accent-primary mt-0.5 shrink-0" />
                      ) : (
                        <Info className="w-3.5 h-3.5 text-accent-focus mt-0.5 shrink-0" />
                      )}
                      <span className="text-[11.5px] font-medium text-text-primary leading-snug">
                        {n.title}
                      </span>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        dismissNotification(n.id);
                      }}
                      className="text-text-muted hover:text-text-primary opacity-0 group-hover:opacity-100 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                  <p className="text-[11px] text-text-muted pl-5 leading-snug">{n.detail}</p>
                  <div className="text-[10px] font-mono text-text-muted pl-5">{n.timestamp}</div>
                </div>
              ))}
              {notifications.length === 0 && (
                <div className="py-8 text-center text-[11.5px] text-text-muted">All caught up.</div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Worker Logs Slide-Over Drawer */}
      {logsDrawerOpen && (
        <div className="fixed top-12 left-12 bottom-0 w-[400px] max-w-[calc(100vw-48px)] z-40 bg-bg-surface border-r border-border-subtle shadow-2xl flex flex-col">
          <div className="h-10 px-3.5 border-b border-border-subtle bg-bg-base flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2">
              <Activity className="w-3.5 h-3.5 text-accent-focus-text" />
              <span className="text-[12.5px] font-semibold text-text-primary">Audit &amp; Worker Logs</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => void clearLogs()}
                title="Clear logs"
                className="text-text-muted hover:text-rose-500 p-1 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setLogsDrawerOpen(false)}
                className="text-text-muted hover:text-text-primary p-0.5 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-3 font-mono text-[11px] space-y-2">
            {logs.map((entry) => (
              <div key={entry.id} className="leading-relaxed border-b border-border-subtle pb-1.5">
                <div className="flex items-center gap-2 text-[10px]">
                  <span className="text-text-muted tabular-nums">{entry.timestamp}</span>
                  <span className="text-accent-focus-text">[{entry.source}]</span>
                </div>
                <div
                  className={
                    entry.level === 'error'
                      ? 'text-rose-600 dark:text-rose-300'
                      : entry.level === 'warn'
                        ? 'text-accent-focus-text'
                        : entry.level === 'success'
                          ? 'text-emerald-700 dark:text-emerald-300'
                          : 'text-text-primary'
                  }
                >
                  {entry.message}
                </div>
              </div>
            ))}
            {logs.length === 0 && (
              <div className="py-10 text-center text-text-muted font-sans text-[12px]">
                No log events recorded yet. Import a GIS dataset, upload a GeoTIFF, or execute a pipeline.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Keyboard Shortcuts & Help Modal */}
      {helpModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => setHelpModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-md bg-bg-surface border border-border-subtle shadow-2xl overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-border-subtle bg-bg-base flex items-center justify-between">
              <h3 className="text-[13.5px] font-semibold text-text-primary">Workstation Guide &amp; Shortcuts</h3>
              <button
                onClick={() => setHelpModalOpen(false)}
                className="text-text-muted hover:text-text-primary cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-[12px] text-text-primary">
              <div className="space-y-1.5">
                <div className="font-semibold text-text-primary">Keyboard Shortcuts</div>
                <div className="grid grid-cols-[90px_1fr] gap-y-1.5 text-[11.5px]">
                  <span className="font-mono text-accent-focus-text">1 / 2 / 3</span>
                  <span>Switch Interactive Map / Workflow Studio / Resource Manager</span>
                  <span className="font-mono text-accent-focus-text">Esc</span>
                  <span>Cancel ROI drawing, measurement, or close drawers</span>
                  <span className="font-mono text-accent-focus-text">Backspace</span>
                  <span>Delete selected node or edge in Workflow Studio</span>
                </div>
              </div>
              <div className="pt-2 border-t border-border-subtle space-y-1 text-[11.5px] text-text-muted">
                <div className="font-semibold text-text-primary">Production Geospatial Architecture</div>
                <p>
                  Cloud-Optimized GeoTIFFs (Sentinel-2 L2A &amp; OpenAerialMap) and uploaded rasters decode client-side via geotiff.js + GLSL ES 3.00 WebGL2 shaders, while objects, ROIs, vectors, and chunked multipart uploads persist to PostgreSQL and RustFS S3.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Subtle Bottom-Center Toast Stack */}
      {toasts.length > 0 && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex flex-col items-center gap-1.5 pointer-events-none">
          {toasts.map((t) => (
            <div
              key={t.id}
              onClick={() => dismissToast(t.id)}
              className={`pointer-events-auto px-3.5 py-2 rounded border shadow-xl text-[12px] font-medium flex items-center gap-2 cursor-pointer backdrop-blur-sm ${
                t.level === 'success'
                  ? 'bg-bg-surface/95 border-accent-focus/50 text-accent-focus-text'
                  : t.level === 'warn'
                    ? 'bg-bg-surface/95 border-accent-primary/60 text-accent-focus-text'
                    : t.level === 'error'
                      ? 'bg-bg-surface/95 border-rose-500/50 text-rose-600 dark:text-rose-300'
                      : 'bg-bg-surface/95 border-border-subtle text-text-primary'
              }`}
            >
              <span>{t.text}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
};
