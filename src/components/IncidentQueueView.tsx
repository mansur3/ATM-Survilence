import React, { useMemo, useState } from 'react';
import {
  Check,
  GitBranch,
  Loader2,
  Play,
  Search,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type { AtmConfig, EventType, IncidentRecord, SeverityLevel } from '../types/surveillance';
import { EVENT_LABELS } from '../lib/scoringEngine';
import { EvidenceFramePreview } from './EvidenceFramePreview';

interface Props {
  incidents: IncidentRecord[];
  atms: AtmConfig[];
  loading: boolean;
  onDecisionSubmitted: () => Promise<void>;
  onOpenIngest: () => void;
}

function severityTextClass(sev: SeverityLevel): string {
  switch (sev) {
    case 'Critical':
      return 'text-red-700 font-semibold';
    case 'High':
      return 'text-amber-700 font-semibold';
    case 'Medium':
      return 'text-blue-700 font-medium';
    case 'Low':
      return 'text-slate-600 font-medium';
    default:
      return 'text-slate-400';
  }
}

function statusTextClass(status: IncidentRecord['status']): string {
  switch (status) {
    case 'open':
      return 'text-amber-700 font-medium';
    case 'confirmed':
      return 'text-emerald-700 font-medium';
    case 'escalated':
      return 'text-red-700 font-semibold';
    case 'dismissed':
      return 'text-slate-500';
  }
}

function formatDecisionLabel(decision: 'confirmed_incident' | 'escalated' | 'false_positive'): string {
  if (decision === 'confirmed_incident') return 'Confirm Incident';
  if (decision === 'escalated') return 'Escalate';
  return 'Dismiss FP';
}

export const IncidentQueueView: React.FC<Props> = ({
  incidents,
  atms,
  loading,
  onDecisionSubmitted,
  onOpenIngest,
}) => {
  const [cityFilter, setCityFilter] = useState('all');
  const [atmFilter, setAtmFilter] = useState('all');
  const [severityFilter, setSeverityFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [scenarioFilter, setScenarioFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [operatorName, setOperatorName] = useState('Ananya Verma (CMD Shift-A)');
  const [reason, setReason] = useState('');
  const [savingDecision, setSavingDecision] = useState(false);
  const [decisionFeedback, setDecisionFeedback] = useState<string | null>(null);

  // LangGraph Agent Orchestration State
  const [agentMode, setAgentMode] = useState<'auto_execute' | 'recommend_only'>('auto_execute');
  const [batchScope, setBatchScope] = useState<'open' | 'captured' | 'top_priority'>('open');
  const [runningQueueAgent, setRunningQueueAgent] = useState(false);
  const [runningSingleAgent, setRunningSingleAgent] = useState(false);
  const [agentBanner, setAgentBanner] = useState<{ type: 'info' | 'error'; text: string } | null>(null);

  const cities = useMemo(() => Array.from(new Set(atms.map((a) => a.city))).sort(), [atms]);

  const filtered = useMemo(() => {
    return incidents.filter((inc) => {
      if (cityFilter !== 'all' && inc.city !== cityFilter) return false;
      if (atmFilter !== 'all' && inc.atm_id !== atmFilter) return false;
      if (severityFilter !== 'all' && inc.predicted_severity !== severityFilter) return false;
      if (statusFilter !== 'all' && inc.status !== statusFilter) return false;
      if (scenarioFilter !== 'all' && inc.event_type !== scenarioFilter) return false;
      if (search.trim().length > 0) {
        const q = search.toLowerCase();
        const hay = `${inc.incident_id} ${inc.primary_event_id} ${inc.atm_id} ${inc.city} ${inc.locality} ${inc.event_type}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [incidents, cityFilter, atmFilter, severityFilter, statusFilter, scenarioFilter, search]);

  const selected = useMemo(() => {
    if (selectedId) {
      const found = filtered.find((i) => i.incident_id === selectedId);
      if (found) return found;
    }
    return filtered[0] ?? null;
  }, [filtered, selectedId]);

  const stats = useMemo(() => {
    const openCount = incidents.filter((i) => i.status === 'open').length;
    const criticalHigh = incidents.filter(
      (i) => i.predicted_severity === 'Critical' || i.predicted_severity === 'High'
    ).length;
    const agentAnalyzed = incidents.filter((i) => Boolean(i.agent_analysis)).length;
    const respList = incidents
      .map((i) => i.response_time_sec)
      .filter((v): v is number => v !== null);
    const avgResp =
      respList.length > 0
        ? Math.round(respList.reduce((a, b) => a + b, 0) / respList.length)
        : 0;
    return { openCount, criticalHigh, agentAnalyzed, avgResp };
  }, [incidents]);

  const submitDecision = async (
    decision: 'confirmed_incident' | 'false_positive' | 'escalated',
    overrideReason?: string
  ) => {
    if (!selected) return;
    const trimmed = (overrideReason ?? reason).trim();
    if (trimmed.length < 4) {
      setDecisionFeedback('Enter a concise audit reason (at least 4 characters) before submitting.');
      return;
    }
    setSavingDecision(true);
    setDecisionFeedback(null);
    try {
      const res = await fetch(`/api/incidents/${selected.incident_id}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision,
          reason: trimmed,
          operator_name: operatorName,
          response_time_sec: selected.detection_latency_sec + 24,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save decision');
      setReason('');
      setDecisionFeedback(
        `Audit entry committed: ${selected.incident_id} marked ${formatDecisionLabel(decision)} by ${operatorName}.`
      );
      await onDecisionSubmitted();
    } catch (err) {
      setDecisionFeedback(err instanceof Error ? err.message : 'Decision submission failed');
    } finally {
      setSavingDecision(false);
    }
  };

  const runLangGraphSingle = async () => {
    if (!selected) return;
    setRunningSingleAgent(true);
    setAgentBanner(null);
    setDecisionFeedback(null);
    try {
      const res = await fetch(`/api/agent/triage/${selected.incident_id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: agentMode,
          operator_name: operatorName,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'LangGraph triage request failed');
      }
      await onDecisionSubmitted();
      const a = data.analysis;
      if (!a.decision_committed) {
        setReason(`[LangGraph ${a.run_id}] ${a.audit_justification}`);
      }
      setAgentBanner({
        type: 'info',
        text: `LangGraph ${a.run_id} analyzed ${selected.incident_id}: ${formatDecisionLabel(
          a.proposed_decision
        )} (${(a.agent_confidence * 100).toFixed(0)}% conf) — ${
          a.decision_committed
            ? 'Committed to Queue & SHA-256 Audit Ledger.'
            : 'Staged at Operator Review Gate for approval.'
        }`,
      });
    } catch (err) {
      setAgentBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'LangGraph agent failed',
      });
    } finally {
      setRunningSingleAgent(false);
    }
  };

  const runLangGraphQueueSweep = async () => {
    setRunningQueueAgent(true);
    setAgentBanner(null);
    try {
      const res = await fetch('/api/agent/triage-queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: agentMode,
          scope: batchScope,
          operator_name: operatorName,
          limit: 8,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'LangGraph queue sweep failed');
      }
      await onDecisionSubmitted();
      if (data.total_analyzed === 0) {
        setAgentBanner({
          type: 'info',
          text: data.message || 'No eligible incidents remaining for this scope.',
        });
      } else {
        const committed = (data.analyzed as Array<{ decision_committed: boolean }>).filter(
          (x) => x.decision_committed
        ).length;
        const held = data.total_analyzed - committed;
        setAgentBanner({
          type: 'info',
          text: `LangGraph real-time sweep completed ${data.total_analyzed} incident(s): ${committed} committed with Audit & Operator attribution, ${held} held at Operator Review Gate.`,
        });
      }
    } catch (err) {
      setAgentBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'LangGraph queue analysis failed',
      });
    } finally {
      setRunningQueueAgent(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* KPI Strip — Flat Single Elevation with Hairline Dividers */}
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200 rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
        <div className="p-4">
          <p className="text-xs text-slate-500">Unreviewed Queue</p>
          <p className="text-2xl font-semibold text-slate-900 font-mono tabular-nums mt-1">
            {stats.openCount}
          </p>
          <p className="text-xs text-slate-500 mt-1">Ready for LangGraph or Operator triage</p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500">Critical &amp; High Incidents</p>
          <p className="text-2xl font-semibold text-slate-900 font-mono tabular-nums mt-1">
            {stats.criticalHigh}
          </p>
          <p className="text-xs text-slate-500 mt-1">Target detection SLA &lt; 30 sec</p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500">LangGraph Analyzed</p>
          <p className="text-2xl font-semibold text-slate-900 font-mono tabular-nums mt-1">
            {stats.agentAnalyzed}
          </p>
          <p className="text-xs text-slate-500 mt-1">Audited via StateGraph + Gemini</p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500">Mean Desk Response</p>
          <p className="text-2xl font-semibold text-slate-900 font-mono tabular-nums mt-1">
            {stats.avgResp}s
          </p>
          <p className="text-xs text-emerald-700 mt-1">Down from 9h manual baseline</p>
        </div>
      </div>

      {/* Real-Time LangGraph Agent AI Command Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-[#1E3A5F]" />
              <h2 className="text-sm font-semibold text-slate-900">
                LangGraph Real-Time Agent Triage &amp; Audit Orchestrator
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Executes the 4-node LangGraph workflow (Context Enrichment → Gemini Vision/Telemetry → Policy Guardrail → Audit Commit / Operator Gate) across captured incident data.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={batchScope}
              onChange={(e) => setBatchScope(e.target.value as 'open' | 'captured' | 'top_priority')}
              aria-label="LangGraph batch scope"
              className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
            >
              <option value="open">Scope: Open Queue</option>
              <option value="captured">Scope: Real Camera Captures</option>
              <option value="top_priority">Scope: Top 8 Unanalyzed</option>
            </select>

            <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md">
              <button
                type="button"
                onClick={() => setAgentMode('auto_execute')}
                className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap ${
                  agentMode === 'auto_execute'
                    ? 'bg-white text-slate-900 font-medium shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Auto-Commit (Supervised)
              </button>
              <button
                type="button"
                onClick={() => setAgentMode('recommend_only')}
                className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap ${
                  agentMode === 'recommend_only'
                    ? 'bg-white text-slate-900 font-medium shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Recommend Only
              </button>
            </div>

            <button
              type="button"
              disabled={runningQueueAgent}
              onClick={runLangGraphQueueSweep}
              className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              {runningQueueAgent ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5" />
              )}
              {runningQueueAgent ? 'Running LangGraph...' : 'Analyze Queue with LangGraph'}
            </button>
          </div>
        </div>

        {agentBanner && (
          <div
            className={`px-3.5 py-2.5 text-xs rounded-md border ${
              agentBanner.type === 'error'
                ? 'bg-red-50 border-red-200 text-red-800'
                : 'bg-slate-50 border-slate-200 text-slate-800'
            }`}
          >
            {agentBanner.text}
          </div>
        )}
      </div>

      {/* Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search incident, ATM, locality..."
            className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-md bg-slate-50 focus:bg-white focus:outline-none focus:border-[#1E3A5F]"
          />
        </div>

        <select
          value={cityFilter}
          onChange={(e) => setCityFilter(e.target.value)}
          aria-label="Filter by city"
          className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="all">All Cities</option>
          {cities.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>

        <select
          value={atmFilter}
          onChange={(e) => setAtmFilter(e.target.value)}
          aria-label="Filter by ATM"
          className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="all">All ATMs</option>
          {atms.map((a) => (
            <option key={a.atm_id} value={a.atm_id}>
              {a.atm_id}
            </option>
          ))}
        </select>

        <select
          value={scenarioFilter}
          onChange={(e) => setScenarioFilter(e.target.value)}
          aria-label="Filter by scenario"
          className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="all">All Scenarios</option>
          {(Object.keys(EVENT_LABELS) as EventType[])
            .filter((k) => k !== 'normal_transaction')
            .map((k) => (
              <option key={k} value={k}>
                {EVENT_LABELS[k]}
              </option>
            ))}
        </select>

        <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md">
          {(['all', 'Critical', 'High', 'Medium', 'Low'] as const).map((sev) => (
            <button
              key={sev}
              type="button"
              onClick={() => setSeverityFilter(sev)}
              className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
                severityFilter === sev
                  ? 'bg-white text-slate-900 font-medium shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {sev === 'all' ? 'All Sev' : sev}
            </button>
          ))}
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter by status"
          className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
        >
          <option value="all">All Status</option>
          <option value="open">Open</option>
          <option value="confirmed">Confirmed</option>
          <option value="escalated">Escalated</option>
          <option value="dismissed">Dismissed</option>
        </select>
      </div>

      {/* Main Split Workspace: Prioritised Table + Evidence, LangGraph Trace & Operator Triage Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Dense Prioritised Queue Table */}
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              Prioritised Incident Queue
            </h2>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              Showing {filtered.length} of {incidents.length}
            </span>
          </div>

          {loading ? (
            <div className="p-6 space-y-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="h-9 bg-slate-100 rounded animate-pulse" />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-sm font-medium text-slate-800">No matching incidents in queue</p>
              <p className="text-xs text-slate-500">
                Clear active filters or ingest a simulated edge event to test prioritization.
              </p>
              <button
                type="button"
                onClick={onOpenIngest}
                className="px-4 py-2 text-xs font-medium text-white bg-[#1E3A5F] rounded-md hover:bg-[#162C49]"
              >
                Ingest Test Event
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[760px] overflow-y-auto">
              <table className="w-full text-left border-collapse">
                <thead className="bg-slate-50 border-b border-slate-200 sticky top-0 z-10">
                  <tr className="text-[11px] font-semibold text-slate-500">
                    <th className="py-2.5 px-3.5">Incident / Time</th>
                    <th className="py-2.5 px-3">ATM &amp; City</th>
                    <th className="py-2.5 px-3">Scenario</th>
                    <th className="py-2.5 px-3 text-right">Score</th>
                    <th className="py-2.5 px-3">Severity</th>
                    <th className="py-2.5 px-3.5 text-right">Status / Agent</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filtered.map((inc) => {
                    const isActive = selected?.incident_id === inc.incident_id;
                    return (
                      <tr
                        key={inc.incident_id}
                        onClick={() => {
                          setSelectedId(inc.incident_id);
                          setDecisionFeedback(null);
                        }}
                        className={`cursor-pointer transition-colors ${
                          isActive ? 'bg-slate-100/90' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="py-2.5 px-3.5 whitespace-nowrap">
                          <div className="font-mono font-medium text-slate-900 tabular-nums">
                            {inc.incident_id}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                            {inc.first_seen.slice(5, 16)}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="font-medium text-slate-900">{inc.atm_id}</div>
                          <div className="text-[11px] text-slate-500">
                            {inc.city} · {inc.evidence_image_data ? 'Live Capture' : inc.guard_on_site ? 'Guarded' : 'Unguarded'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="text-slate-800 font-medium">
                            {EVENT_LABELS[inc.event_type]}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                            Conf {(inc.model_confidence * 100).toFixed(0)}% · {inc.duration_sec}s
                            {inc.suppressed_duplicates > 0
                              ? ` · +${inc.suppressed_duplicates} grouped`
                              : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-900 tabular-nums">
                          {inc.priority_score}
                        </td>
                        <td className={`py-2.5 px-3 whitespace-nowrap ${severityTextClass(inc.predicted_severity)}`}>
                          {inc.predicted_severity}
                        </td>
                        <td className="py-2.5 px-3.5 text-right whitespace-nowrap">
                          <div className={`capitalize ${statusTextClass(inc.status)}`}>
                            {inc.status}
                          </div>
                          {inc.agent_analysis && (
                            <div className="text-[10px] font-mono text-[#1E3A5F]">
                              LG: {formatDecisionLabel(inc.agent_analysis.proposed_decision)}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Right: Evidence, LangGraph Trace & Explainable Scoring Inspector */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-5">
          {!selected ? (
            <p className="text-xs text-slate-500 py-10 text-center">
              Select an incident row to inspect evidence keyframes, run LangGraph AI analysis, and commit triage actions.
            </p>
          ) : (
            <>
              <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
                <div>
                  <div className="flex items-center gap-2 text-xs text-slate-500 font-mono">
                    <span>{selected.incident_id}</span>
                    <span aria-hidden="true">·</span>
                    <span>{selected.primary_event_id}</span>
                    {selected.multi_camera_correlated && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-[#1E3A5F] font-semibold">Multi-Cam Correlated</span>
                      </>
                    )}
                  </div>
                  <h3 className="text-base font-semibold text-slate-900 mt-1">
                    {EVENT_LABELS[selected.event_type]}
                  </h3>
                  <p className="text-xs text-slate-600 mt-0.5">
                    {selected.atm_id} · {selected.locality}, {selected.city} ({selected.location_type})
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                    {selected.priority_score}
                    <span className="text-xs font-normal text-slate-400">/100</span>
                  </div>
                  <div className={`text-xs ${severityTextClass(selected.predicted_severity)}`}>
                    {selected.predicted_severity} Severity
                  </div>
                </div>
              </div>

              {/* FR-5 Evidence Frame Preview */}
              <EvidenceFramePreview incident={selected} />

              {/* LangGraph Agent AI Decision & Execution Trace */}
              <div className="pt-4 border-t border-slate-200 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <GitBranch className="w-3.5 h-3.5 text-[#1E3A5F]" />
                    <h4 className="text-xs font-semibold text-slate-900">
                      LangGraph Agent Analysis &amp; Audit Decision
                    </h4>
                  </div>
                  <button
                    type="button"
                    disabled={runningSingleAgent}
                    onClick={runLangGraphSingle}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md disabled:opacity-50 transition-colors whitespace-nowrap"
                  >
                    {runningSingleAgent ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Play className="w-3 h-3" />
                    )}
                    {runningSingleAgent
                      ? 'Analyzing...'
                      : selected.agent_analysis
                      ? 'Re-Run LangGraph'
                      : 'Run LangGraph Agent'}
                  </button>
                </div>

                {selected.agent_analysis ? (
                  <div className="space-y-3 text-xs">
                    <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] text-slate-500">
                          {selected.agent_analysis.run_id} · {selected.agent_analysis.model}
                        </span>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">
                          {formatDecisionLabel(selected.agent_analysis.proposed_decision)} ·{' '}
                          {(selected.agent_analysis.agent_confidence * 100).toFixed(0)}%
                        </span>
                      </div>

                      <div className="text-slate-700 leading-relaxed">
                        <span className="font-semibold text-slate-900">Visual &amp; Signal Findings:</span>{' '}
                        {selected.agent_analysis.visual_evidence_findings}
                      </div>

                      <div className="text-slate-700 leading-relaxed">
                        <span className="font-semibold text-slate-900">Audit Justification:</span>{' '}
                        {selected.agent_analysis.audit_justification}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-200 text-[11px] text-slate-600">
                        <span>
                          Responder:{' '}
                          <span className="font-medium text-slate-900">
                            {selected.agent_analysis.recommended_responder}
                          </span>
                        </span>
                        <span
                          className={
                            selected.agent_analysis.decision_committed
                              ? 'text-emerald-700 font-semibold'
                              : 'text-amber-700 font-semibold'
                          }
                        >
                          {selected.agent_analysis.decision_committed
                            ? 'Committed to Audit Ledger'
                            : 'Awaiting Operator Approval'}
                        </span>
                      </div>
                    </div>

                    {/* 4-Node LangGraph Trace */}
                    <div className="border-t border-slate-100 divide-y divide-slate-100">
                      {selected.agent_analysis.graph_trace.map((step, idx) => (
                        <div key={`${step.node}-${idx}`} className="py-1.5 flex items-start justify-between gap-3">
                          <div>
                            <div className="text-[11px] font-semibold text-slate-800">
                              {idx + 1}. {step.label}
                            </div>
                            <div className="text-[11px] text-slate-500">{step.summary}</div>
                          </div>
                          <span className="text-[10px] font-mono text-slate-400 tabular-nums shrink-0">
                            {step.duration_ms}ms
                          </span>
                        </div>
                      ))}
                    </div>

                    {!selected.agent_analysis.decision_committed && (
                      <button
                        type="button"
                        disabled={savingDecision}
                        onClick={() =>
                          submitDecision(
                            selected.agent_analysis!.proposed_decision,
                            `[LangGraph ${selected.agent_analysis!.run_id} Approved] ${selected.agent_analysis!.audit_justification}`
                          )
                        }
                        className="w-full py-2 px-3 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md transition-colors"
                      >
                        Approve &amp; Commit Agent Decision ({formatDecisionLabel(selected.agent_analysis.proposed_decision)})
                      </button>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">
                    Click <span className="font-medium text-slate-700">Run LangGraph Agent</span> to inspect captured evidence &amp; telemetry and execute Confirm, Escalate, or Dismiss FP with full audit trail.
                  </p>
                )}
              </div>

              {/* NFR Explainability Breakdown */}
              <div className="pt-4 border-t border-slate-200">
                <div className="flex items-center justify-between mb-2">
                  <h4 className="text-xs font-semibold text-slate-900">
                    Explainable Priority Score Breakdown
                  </h4>
                  <span className="text-[11px] text-slate-500 font-mono tabular-nums">
                    Latency {selected.detection_latency_sec}s / SLA {selected.sla_target_sec}s
                  </span>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed mb-2">
                  {selected.explainability_summary}
                </p>

                <div className="border-t border-slate-100 divide-y divide-slate-100">
                  {selected.score_factors.map((f, idx) => (
                    <div key={idx} className="py-1.5 flex items-start justify-between gap-3 text-xs">
                      <div>
                        <div className="font-medium text-slate-800">{f.signal}</div>
                        <div className="text-[11px] text-slate-500">{f.value} — {f.rationale}</div>
                      </div>
                      <span
                        className={`font-mono font-semibold tabular-nums shrink-0 ${
                          f.points >= 0 ? 'text-slate-900' : 'text-red-700'
                        }`}
                      >
                        {f.points >= 0 ? `+${f.points}` : f.points}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* FR-6 Operator Triage Controls */}
              <div className="pt-4 border-t border-slate-200 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-semibold text-slate-900">
                    Operator Triage &amp; Audit Decision (FR-6)
                  </h4>
                  <span className={`text-xs capitalize ${statusTextClass(selected.status)}`}>
                    Current: {selected.status}
                  </span>
                </div>

                {selected.operator_reason && (
                  <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-md p-2.5">
                    <span className="font-medium text-slate-800">{selected.operator_name}:</span>{' '}
                    {selected.operator_reason}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2.5">
                  <input
                    type="text"
                    value={operatorName}
                    onChange={(e) => setOperatorName(e.target.value)}
                    placeholder="Supervising analyst name & shift"
                    className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-md bg-white text-slate-900"
                  />
                  <textarea
                    rows={2}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Document verification notes or override LangGraph rationale..."
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-900 focus:outline-none focus:border-[#1E3A5F]"
                  />
                </div>

                {decisionFeedback && (
                  <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
                    {decisionFeedback}
                  </p>
                )}

                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={savingDecision}
                    onClick={() => submitDecision('confirmed_incident')}
                    className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md disabled:opacity-50 transition-colors whitespace-nowrap"
                  >
                    <Check className="w-3.5 h-3.5" />
                    Confirm
                  </button>
                  <button
                    type="button"
                    disabled={savingDecision}
                    onClick={() => submitDecision('escalated')}
                    className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-md disabled:opacity-50 transition-colors whitespace-nowrap"
                  >
                    <ShieldAlert className="w-3.5 h-3.5" />
                    Escalate
                  </button>
                  <button
                    type="button"
                    disabled={savingDecision}
                    onClick={() => submitDecision('false_positive')}
                    className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md disabled:opacity-50 transition-colors whitespace-nowrap"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    Dismiss FP
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
