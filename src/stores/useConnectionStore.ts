import { create } from 'zustand';
import { apiFetch, apiJson, setAuthToken, setUnauthorizedHandler } from '../api/client';
import type {
  AppNotification,
  AuthUser,
  SystemTelemetry,
  ToastMessage,
  WorkspaceRoute,
} from '../types/geospatial';

export type ExecutorStatus = 'ready' | 'running' | 'offline';
export type ThemeMode = 'light' | 'dark';

function readInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem('webgis_theme_v2');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // ignore storage restriction
  }
  return 'dark';
}

interface ConnectionState {
  activeRoute: WorkspaceRoute;
  executorStatus: ExecutorStatus;
  theme: ThemeMode;

  // Authentication state (Bearer token kept strictly in JS memory)
  authLoading: boolean;
  user: AuthUser | null;
  needsBootstrap: boolean;
  requiresBootstrapPasscode: boolean;

  // Real system health & telemetry
  systemStatus: {
    db: { configured: boolean; connected: boolean; engine: string; host?: string; database?: string; error?: string };
    rustfs: { configured: boolean; connected: boolean; endpoint?: string; bucket: string; engine: string; error?: string };
    gpuWorkerConfigured: boolean;
    cpuGdalConfigured: boolean;
  } | null;
  telemetry: SystemTelemetry | null;

  // UI drawers & modals
  settingsOpen: boolean;
  notificationsOpen: boolean;
  logsDrawerOpen: boolean;
  helpModalOpen: boolean;
  gisHubOpen: boolean;
  notifications: AppNotification[];
  toasts: ToastMessage[];

  // Actions
  initAuthAndSystem: () => Promise<void>;
  bootstrapAdmin: (payload: { email: string; fullName: string; password: string; passcode?: string }) => Promise<void>;
  login: (payload: { email: string; password: string }) => Promise<void>;
  register: (payload: { email: string; fullName: string; password: string }) => Promise<void>;
  logout: () => Promise<void>;
  refreshSystemTelemetry: () => Promise<void>;

  setActiveRoute: (route: WorkspaceRoute) => void;
  setExecutorStatus: (status: ExecutorStatus) => void;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  setSettingsOpen: (open: boolean) => void;
  setNotificationsOpen: (open: boolean) => void;
  setLogsDrawerOpen: (open: boolean) => void;
  setHelpModalOpen: (open: boolean) => void;
  setGisHubOpen: (open: boolean) => void;

  pushNotification: (n: Omit<AppNotification, 'id' | 'timestamp' | 'read'>) => void;
  dismissNotification: (id: string) => void;
  clearNotifications: () => void;
  showToast: (text: string, level?: ToastMessage['level']) => void;
  dismissToast: (id: string) => void;
}

export const useConnectionStore = create<ConnectionState>((set, get) => {
  setUnauthorizedHandler(() => {
    setAuthToken(null);
    set({ user: null, notifications: [], telemetry: null });
    get().showToast('Session expired. Please sign in again.', 'warn');
  });

  return {
    activeRoute: 'map',
    executorStatus: 'ready',
    theme: readInitialTheme(),

    authLoading: true,
    user: null,
    needsBootstrap: false,
    requiresBootstrapPasscode: false,
    systemStatus: null,
    telemetry: null,

    settingsOpen: false,
    notificationsOpen: false,
    logsDrawerOpen: false,
    helpModalOpen: false,
    gisHubOpen: false,
    notifications: [],
    toasts: [],

    initAuthAndSystem: async () => {
      set({ authLoading: true });
      try {
        const [authSt, sysSt] = await Promise.all([
          apiJson<{ needsBootstrap: boolean; requiresBootstrapPasscode: boolean }>('/api/auth/status'),
          apiJson<ConnectionState['systemStatus']>('/api/system/status'),
        ]);
        set({
          needsBootstrap: authSt.needsBootstrap,
          requiresBootstrapPasscode: authSt.requiresBootstrapPasscode,
          systemStatus: sysSt,
          authLoading: false,
        });
      } catch {
        set({ authLoading: false });
      }
    },

    bootstrapAdmin: async (payload) => {
      const res = await apiJson<{ token: string; user: AuthUser }>('/api/auth/bootstrap', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!res?.token || !res?.user?.id) {
        throw new Error('Invalid authentication response from server.');
      }
      setAuthToken(res.token);
      set({ user: res.user, needsBootstrap: false });
    },

    login: async (payload) => {
      const res = await apiJson<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!res?.token || !res?.user?.id) {
        throw new Error('Invalid authentication response from server.');
      }
      setAuthToken(res.token);
      set({ user: res.user });
    },

    register: async (payload) => {
      const res = await apiJson<{ token: string; user: AuthUser }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!res?.token || !res?.user?.id) {
        throw new Error('Invalid authentication response from server.');
      }
      setAuthToken(res.token);
      set({ user: res.user });
    },

    logout: async () => {
      try {
        await apiFetch('/api/auth/logout', { method: 'POST' });
      } catch {
        // ignore
      }
      setAuthToken(null);
      set({ user: null, notifications: [], telemetry: null });
      await get().initAuthAndSystem();
    },

    refreshSystemTelemetry: async () => {
      if (!get().user) return;
      try {
        const t = await apiJson<SystemTelemetry>('/api/system/telemetry');
        set({
          telemetry: t,
          systemStatus: {
            db: t.db,
            rustfs: t.rustfs,
            gpuWorkerConfigured: Boolean(t.gpuWorkerUrl),
            cpuGdalConfigured: false,
          },
        });
      } catch {
        // ignore
      }
    },

    setActiveRoute: (route) => set({ activeRoute: route }),
    setExecutorStatus: (status) => set({ executorStatus: status }),
    setTheme: (theme) => {
      try {
        window.localStorage.setItem('webgis_theme_v2', theme);
      } catch {
        // ignore
      }
      set({ theme });
    },
    toggleTheme: () => {
      const next: ThemeMode = get().theme === 'light' ? 'dark' : 'light';
      try {
        window.localStorage.setItem('webgis_theme_v2', next);
      } catch {
        // ignore
      }
      set({ theme: next });
    },
    setSettingsOpen: (open) => set({ settingsOpen: open }),
    setNotificationsOpen: (open) =>
      set((s) => ({
        notificationsOpen: open,
        notifications: open ? s.notifications.map((n) => ({ ...n, read: true })) : s.notifications,
      })),
    setLogsDrawerOpen: (open) => set({ logsDrawerOpen: open }),
    setHelpModalOpen: (open) => set({ helpModalOpen: open }),
    setGisHubOpen: (open) => set({ gisHubOpen: open }),

    pushNotification: (n) =>
      set((s) => ({
        notifications: [
          {
            ...n,
            id: `ntf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            timestamp: new Date().toTimeString().slice(0, 5),
            read: s.notificationsOpen,
          },
          ...s.notifications,
        ].slice(0, 30),
      })),

    dismissNotification: (id) =>
      set((s) => ({ notifications: s.notifications.filter((n) => n.id !== id) })),

    clearNotifications: () => set({ notifications: [] }),

    showToast: (text, level = 'info') => {
      const id = `tst-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      set((s) => ({ toasts: [...s.toasts.slice(-2), { id, text, level }] }));
      setTimeout(() => {
        set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
      }, 3600);
    },

    dismissToast: (id) =>
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  };
});
