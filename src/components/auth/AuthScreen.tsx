import React, { useState } from 'react';
import {
  AlertCircle,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  Moon,
  ShieldCheck,
  Sun,
  User,
} from 'lucide-react';
import { useConnectionStore } from '../../stores/useConnectionStore';

export const AuthScreen: React.FC = () => {
  const {
    needsBootstrap,
    requiresBootstrapPasscode,
    theme,
    toggleTheme,
    bootstrapAdmin,
    login,
    register,
    showToast,
  } = useConnectionStore();

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [passcode, setPasscode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      if (needsBootstrap) {
        await bootstrapAdmin({
          email: email.trim(),
          fullName: fullName.trim(),
          password,
          passcode: requiresBootstrapPasscode ? passcode : undefined,
        });
        showToast('Workspace administrator initialized.', 'success');
      } else if (mode === 'register') {
        await register({
          email: email.trim(),
          fullName: fullName.trim(),
          password,
        });
        showToast('Analyst account created and signed in.', 'success');
      } else {
        await login({ email: email.trim(), password });
        showToast('Signed in to Web GIS workstation.', 'success');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen w-screen bg-bg-base text-text-primary flex flex-col items-center justify-center p-4 relative">
      <button
        type="button"
        onClick={toggleTheme}
        title={theme === 'light' ? 'Switch to Dark Theme' : 'Switch to Light Theme'}
        aria-label={theme === 'light' ? 'Switch to Dark Theme' : 'Switch to Light Theme'}
        className="absolute top-4 right-4 h-8 px-2.5 rounded bg-bg-surface border border-border-subtle hover:border-border-strong text-text-muted hover:text-text-primary flex items-center gap-1.5 text-[11.5px] font-medium cursor-pointer transition-colors"
      >
        {theme === 'light' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
        <span>{theme === 'light' ? 'Dark' : 'Light'}</span>
      </button>

      <div className="w-full max-w-md space-y-5">
        {/* Brand Header */}
        <div className="flex items-center justify-center gap-3">
          <svg width="32" height="32" viewBox="0 0 28 28" fill="none" aria-hidden="true">
            <path
              d="M14 2L24.5 8V20L14 26L3.5 20V8L14 2Z"
              stroke="var(--contrast-white)"
              strokeWidth="2.1"
              fill="var(--bg-elevated)"
            />
            <path d="M14 2V14M14 14L24.5 8M14 14L3.5 8" stroke="var(--contrast-white)" strokeWidth="1.4" strokeOpacity="0.65" />
            <path d="M14 14V26" stroke="#D4FC34" strokeWidth="2.0" />
          </svg>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-text-primary">Web GIS Workstation</h1>
            <p className="text-[12px] text-text-muted">
              Geospatial Raster &amp; AI Analytics Platform
            </p>
          </div>
        </div>

        {/* Auth Card */}
        <div className="rounded-md bg-bg-surface border border-border-subtle shadow-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-border-subtle bg-bg-elevated/60 flex items-center justify-between">
            <div className="flex items-center gap-2">
              {needsBootstrap ? (
                <ShieldCheck className="w-4 h-4 text-accent-focus" />
              ) : (
                <Lock className="w-4 h-4 text-accent-focus" />
              )}
              <h2 className="text-[13.5px] font-semibold text-text-primary">
                {needsBootstrap
                  ? 'Initialize Administrator Account'
                  : mode === 'login'
                    ? 'Sign In to Workspace'
                    : 'Create Analyst Account'}
              </h2>
            </div>

            {!needsBootstrap && (
              <div className="flex items-center gap-1 p-0.5 rounded bg-bg-base border border-border-subtle">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setErrorMsg(null);
                  }}
                  className={`px-2.5 py-1 rounded-[3px] text-[11px] font-medium cursor-pointer transition-colors ${
                    mode === 'login'
                      ? 'bg-bg-surface text-accent-focus-text shadow-xs'
                      : 'text-text-muted hover:text-text-primary'
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('register');
                    setErrorMsg(null);
                  }}
                  className={`px-2.5 py-1 rounded-[3px] text-[11px] font-medium cursor-pointer transition-colors ${
                    mode === 'register'
                      ? 'bg-bg-surface text-accent-focus-text shadow-xs'
                      : 'text-text-muted hover:text-text-primary'
                  }`}
                >
                  Register
                </button>
              </div>
            )}
          </div>

          <form onSubmit={handleSubmit} className="p-5 space-y-3.5 text-[12.5px]">
            {needsBootstrap && (
              <div className="p-3 rounded bg-accent-focus/10 border border-accent-focus/30 text-[11.5px] text-text-primary leading-relaxed">
                No workspace accounts exist yet. Create the primary administrator credentials to lock this workstation and persist sessions in PostgreSQL.
              </div>
            )}

            {errorMsg && (
              <div className="p-2.5 rounded bg-rose-500/10 border border-rose-500/40 text-rose-600 dark:text-rose-300 text-[11.5px] flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            {(needsBootstrap || mode === 'register') && (
              <label className="block space-y-1">
                <span className="text-[11.5px] font-medium text-text-muted">Full Name</span>
                <div className="relative">
                  <User className="w-3.5 h-3.5 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Lead GIS Engineer"
                    className="w-full h-9 pl-9 pr-3 rounded bg-bg-elevated border border-border-subtle text-text-primary placeholder:text-text-muted/65 focus:outline-none focus:border-accent-focus"
                  />
                </div>
              </label>
            )}

            <label className="block space-y-1">
              <span className="text-[11.5px] font-medium text-text-muted">Email Address</span>
              <div className="relative">
                <Mail className="w-3.5 h-3.5 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="operator@organization.org"
                  className="w-full h-9 pl-9 pr-3 rounded bg-bg-elevated border border-border-subtle text-text-primary placeholder:text-text-muted/65 focus:outline-none focus:border-accent-focus"
                />
              </div>
            </label>

            <label className="block space-y-1">
              <span className="text-[11.5px] font-medium text-text-muted">
                Password {needsBootstrap || mode === 'register' ? '(min. 8 characters)' : ''}
              </span>
              <div className="relative">
                <KeyRound className="w-3.5 h-3.5 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  minLength={needsBootstrap || mode === 'register' ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full h-9 pl-9 pr-3 rounded bg-bg-elevated border border-border-subtle text-text-primary placeholder:text-text-muted/65 focus:outline-none focus:border-accent-focus"
                />
              </div>
            </label>

            {needsBootstrap && requiresBootstrapPasscode && (
              <label className="block space-y-1">
                <span className="text-[11.5px] font-medium text-text-muted">
                  Admin Bootstrap Passcode
                </span>
                <input
                  type="password"
                  required
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder="Enter ADMIN_BOOTSTRAP_PASSCODE"
                  className="w-full h-9 px-3 rounded bg-bg-elevated border border-border-subtle font-mono text-text-primary placeholder:text-text-muted/65 focus:outline-none focus:border-accent-focus"
                />
              </label>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full h-9 rounded bg-accent-primary hover:bg-accent-primary-hover disabled:opacity-60 text-accent-primary-fg text-[12.5px] font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Authenticating...</span>
                </>
              ) : needsBootstrap ? (
                <span>Initialize Admin &amp; Enter</span>
              ) : mode === 'register' ? (
                <span>Create Analyst Account</span>
              ) : (
                <span>Sign In</span>
              )}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
