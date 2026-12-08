import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Camera,
  Code2,
  Cpu,
  FileCheck2,
  Layers,
  Menu,
  Plus,
  ShieldAlert,
  X,
} from 'lucide-react';
import type {
  AnalyticsSummary,
  AtmConfig,
  AuditLogEntry,
  CameraHealthTicket,
  HardwareCameraMapping,
  IncidentRecord,
  ScoredEvent,
  ThresholdConfig,
} from './types/surveillance';
import { IncidentQueueView } from './components/IncidentQueueView';
import { AnalyticsScoringView } from './components/AnalyticsScoringView';
import { CameraHealthView } from './components/CameraHealthView';
import { CvPipelineLabView } from './components/CvPipelineLabView';
import { AuditGovernanceView } from './components/AuditGovernanceView';
import { ArchitectureRolloutView } from './components/ArchitectureRolloutView';
import { PythonCodeExplorerView } from './components/PythonCodeExplorerView';
import { IngestEventModal } from './components/IngestEventModal';

type NavTab =
  | 'incidents'
  | 'analytics'
  | 'camera-health'
  | 'cv-lab'
  | 'governance'
  | 'architecture'
  | 'python-code';

const NAV_ITEMS: Array<{ id: NavTab; label: string; group: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'incidents', label: 'Incident Queue', group: 'Operations', icon: ShieldAlert },
  { id: 'cv-lab', label: 'Real Camera Detector', group: 'Operations', icon: Cpu },
  { id: 'camera-health', label: 'Camera Health & Fleet', group: 'Operations', icon: Camera },
  { id: 'analytics', label: 'Phase 1 EDA & Scoring', group: 'Intelligence', icon: BarChart3 },
  { id: 'governance', label: 'Audit & Privacy', group: 'Governance', icon: FileCheck2 },
  { id: 'architecture', label: 'Architecture & Rollout', group: 'Delivery', icon: Layers },
  { id: 'python-code', label: 'Python & Docker Stack', group: 'Delivery', icon: Code2 },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('incidents');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [ingestOpen, setIngestOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [atms, setAtms] = useState<AtmConfig[]>([]);
  const [incidents, setIncidents] = useState<IncidentRecord[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [scoredEvents, setScoredEvents] = useState<ScoredEvent[]>([]);
  const [thresholds, setThresholds] = useState<ThresholdConfig[]>([]);
  const [tickets, setTickets] = useState<CameraHealthTicket[]>([]);
  const [hardwareMappings, setHardwareMappings] = useState<HardwareCameraMapping[]>([]);
  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([]);
  const [chainValid, setChainValid] = useState(true);

  const refreshAll = useCallback(async () => {
    try {
      setError(null);
      const [atmsRes, incRes, anaRes, healthRes, auditRes] = await Promise.all([
        fetch('/api/atms'),
        fetch('/api/incidents'),
        fetch('/api/analytics'),
        fetch('/api/camera-health'),
        fetch('/api/audit-log'),
      ]);

      if (!atmsRes.ok || !incRes.ok || !anaRes.ok || !healthRes.ok || !auditRes.ok) {
        throw new Error('Failed to load surveillance data from backend service.');
      }

      const [atmsData, incData, anaData, healthData, auditData] = await Promise.all([
        atmsRes.json(),
        incRes.json(),
        anaRes.json(),
        healthRes.json(),
        auditRes.json(),
      ]);

      setAtms(atmsData.atms ?? []);
      setIncidents(incData.incidents ?? []);
      setAnalytics(anaData.analytics ?? null);
      setScoredEvents(anaData.scored_events ?? []);
      setThresholds(anaData.thresholds ?? []);
      setTickets(healthData.tickets ?? []);
      setHardwareMappings(healthData.hardware_mappings ?? []);
      setAuditEntries(auditData.entries ?? []);
      setChainValid(Boolean(auditData.chain_valid));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach Meridian Sentinel API');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const activeNav = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];
  const openIncidentCount = incidents.filter((i) => i.status === 'open').length;
  const openTicketCount = tickets.filter((t) => t.status !== 'resolved').length;

  const sidebarContent = (
    <div className="flex flex-col h-full">
      <div className="px-5 py-4 border-b border-slate-200">
        <div className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
          Meridian Sentinel
        </div>
        <div className="text-[11px] text-slate-500 mt-0.5">
          Meridian National Bank · CMD
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {['Operations', 'Intelligence', 'Governance', 'Delivery'].map((group) => (
          <div key={group}>
            <div className="px-2.5 mb-1.5 text-[11px] font-semibold text-slate-400">
              {group}
            </div>
            <div className="space-y-0.5">
              {NAV_ITEMS.filter((item) => item.group === group).map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                const count =
                  item.id === 'incidents'
                    ? openIncidentCount
                    : item.id === 'camera-health'
                    ? openTicketCount
                    : null;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-[#1E3A5F] text-white font-medium'
                        : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-white' : 'text-slate-400'}`} />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {count !== null && count > 0 && (
                      <span
                        className={`font-mono text-[11px] tabular-nums ${
                          active ? 'text-slate-200' : 'text-slate-500'
                        }`}
                      >
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="p-4 border-t border-slate-200 text-[11px] text-slate-500 space-y-1">
        <div className="font-medium text-slate-700">Pilot Scope</div>
        <div>6 ATMs · 10 Cameras · 30d Events</div>
        <div>Scale Target: 4,200 ATMs</div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:block w-[248px] shrink-0 bg-white border-r border-slate-200 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-[260px] bg-white h-full border-r border-slate-200 relative">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close navigation menu"
              className="absolute right-3 top-3.5 p-1.5 text-slate-500 hover:text-slate-900"
            >
              <X className="w-4 h-4" />
            </button>
            {sidebarContent}
          </div>
          <div
            className="flex-1 bg-slate-900/35"
            onClick={() => setMobileMenuOpen(false)}
          />
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Contextual Top Bar — Clean 3-Zone Contract */}
        <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 lg:px-8 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-1.5 text-slate-600 hover:text-slate-900 rounded-md hover:bg-slate-100"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-400 hidden sm:inline">Meridian Sentinel</span>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-slate-900 truncate">{activeNav.label}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setIngestOpen(true)}
              className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Ingest Event
            </button>
          </div>
        </header>

        <main className="flex-1 px-4 lg:px-8 py-6 max-w-[1440px] w-full mx-auto">
          {error && (
            <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800 flex items-center justify-between gap-4">
              <span>{error}</span>
              <button
                type="button"
                onClick={refreshAll}
                className="px-3 py-1 bg-white border border-red-300 rounded text-red-700 font-medium hover:bg-red-50"
              >
                Retry
              </button>
            </div>
          )}

          {activeTab === 'incidents' && (
            <IncidentQueueView
              incidents={incidents}
              atms={atms}
              loading={loading}
              onDecisionSubmitted={refreshAll}
              onOpenIngest={() => setIngestOpen(true)}
            />
          )}

          {activeTab === 'analytics' && (
            <AnalyticsScoringView
              analytics={analytics}
              scoredEvents={scoredEvents}
              atms={atms}
              thresholds={thresholds}
              onThresholdsSaved={refreshAll}
            />
          )}

          {activeTab === 'camera-health' && (
            <CameraHealthView
              atms={atms}
              tickets={tickets}
              scoredEvents={scoredEvents}
              hardwareMappings={hardwareMappings}
              onTicketUpdated={refreshAll}
              onOpenRealCamera={() => setActiveTab('cv-lab')}
            />
          )}

          {activeTab === 'cv-lab' && (
            <CvPipelineLabView
              atms={atms}
              thresholds={thresholds}
              hardwareMappings={hardwareMappings}
              onIngested={refreshAll}
              onNavigateToQueue={() => setActiveTab('incidents')}
            />
          )}

          {activeTab === 'governance' && (
            <AuditGovernanceView auditEntries={auditEntries} chainValid={chainValid} />
          )}

          {activeTab === 'architecture' && <ArchitectureRolloutView />}

          {activeTab === 'python-code' && <PythonCodeExplorerView />}
        </main>
      </div>

      {/* Live Edge Event Ingestion Drawer */}
      <IngestEventModal
        open={ingestOpen}
        onClose={() => setIngestOpen(false)}
        atms={atms}
        onIngested={refreshAll}
      />
    </div>
  );
}
