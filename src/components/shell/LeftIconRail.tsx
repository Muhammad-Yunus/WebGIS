import React from 'react';
import {
  HelpCircle,
  Layers,
  Pentagon,
  Settings,
  Table2,
  TerminalSquare,
} from 'lucide-react';
import { useConnectionStore } from '../../stores/useConnectionStore';
import { useMapStore } from '../../stores/useMapStore';

export const LeftIconRail: React.FC = () => {
  const {
    activeRoute,
    setActiveRoute,
    logsDrawerOpen,
    setLogsDrawerOpen,
    setSettingsOpen,
    setHelpModalOpen,
  } = useConnectionStore();

  const {
    leftSidebarOpen,
    setLeftSidebarOpen,
    attributeTableOpen,
    setAttributeTableOpen,
    focusSection,
    setFocusSection,
  } = useMapStore();

  const handleToggleLayers = () => {
    if (activeRoute !== 'map') {
      setActiveRoute('map');
      setLeftSidebarOpen(true);
      setFocusSection('layers');
      return;
    }
    if (leftSidebarOpen && focusSection !== 'roi') {
      setLeftSidebarOpen(false);
    } else {
      setLeftSidebarOpen(true);
      setFocusSection('layers');
    }
  };

  const handleToggleRoi = () => {
    if (activeRoute !== 'map') {
      setActiveRoute('map');
      setLeftSidebarOpen(true);
      setFocusSection('roi');
      return;
    }
    if (leftSidebarOpen && focusSection === 'roi') {
      setFocusSection(null);
    } else {
      setLeftSidebarOpen(true);
      setFocusSection('roi');
    }
  };

  const handleToggleAttributes = () => {
    if (activeRoute !== 'map') {
      setActiveRoute('map');
      setAttributeTableOpen(true);
      return;
    }
    setAttributeTableOpen(!attributeTableOpen);
  };

  const btnCls = (active: boolean) =>
    `w-9 h-9 rounded flex items-center justify-center transition-colors cursor-pointer ${
      active
        ? 'bg-accent-focus/12 text-accent-focus-text border border-accent-focus/40'
        : 'text-text-muted hover:text-text-primary hover:bg-bg-elevated border border-transparent'
    }`;

  return (
    <aside
      aria-label="Quick drawer rail"
      className="w-12 shrink-0 h-full bg-bg-base border-r border-border-subtle py-2.5 flex flex-col items-center justify-between select-none z-30"
    >
      <div className="flex flex-col items-center gap-1.5">
        <button
          onClick={handleToggleLayers}
          title="Layers Stack"
          aria-label="Toggle Layers drawer"
          className={btnCls(activeRoute === 'map' && leftSidebarOpen && focusSection !== 'roi')}
        >
          <Layers className="w-4 h-4" />
        </button>

        <button
          onClick={handleToggleRoi}
          title="ROI Manager"
          aria-label="Toggle ROI Manager"
          className={btnCls(activeRoute === 'map' && leftSidebarOpen && focusSection === 'roi')}
        >
          <Pentagon className="w-4 h-4" />
        </button>

        <button
          onClick={handleToggleAttributes}
          title="Attribute Table"
          aria-label="Toggle Attribute Table"
          className={btnCls(activeRoute === 'map' && attributeTableOpen)}
        >
          <Table2 className="w-4 h-4" />
        </button>

        <button
          onClick={() => setLogsDrawerOpen(!logsDrawerOpen)}
          title="Worker Logs"
          aria-label="Toggle Worker Logs drawer"
          className={btnCls(logsDrawerOpen)}
        >
          <TerminalSquare className="w-4 h-4" />
        </button>
      </div>

      <div className="flex flex-col items-center gap-1.5">
        <button
          onClick={() => setSettingsOpen(true)}
          title="Endpoint Settings"
          aria-label="Endpoint Settings"
          className={btnCls(false)}
        >
          <Settings className="w-4 h-4" />
        </button>
        <button
          onClick={() => setHelpModalOpen(true)}
          title="Shortcuts & Architecture"
          aria-label="Shortcuts and help"
          className={btnCls(false)}
        >
          <HelpCircle className="w-4 h-4" />
        </button>
      </div>
    </aside>
  );
};
