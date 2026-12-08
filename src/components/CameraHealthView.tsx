import React, { useState } from 'react';
import type {
  AtmConfig,
  CameraHealthTicket,
  HardwareCameraMapping,
  ScoredEvent,
} from '../types/surveillance';

interface Props {
  atms: AtmConfig[];
  tickets: CameraHealthTicket[];
  scoredEvents: ScoredEvent[];
  hardwareMappings: HardwareCameraMapping[];
  onTicketUpdated: () => Promise<void>;
  onOpenRealCamera: () => void;
}

export const CameraHealthView: React.FC<Props> = ({
  atms,
  tickets,
  scoredEvents,
  hardwareMappings,
  onTicketUpdated,
  onOpenRealCamera,
}) => {
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const updateTicketStatus = async (ticketId: string, status: 'acknowledged' | 'resolved') => {
    setUpdatingId(ticketId);
    try {
      const res = await fetch(`/api/camera-health/${ticketId}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      if (res.ok) {
        await onTicketUpdated();
      }
    } finally {
      setUpdatingId(null);
    }
  };

  const openTickets = tickets.filter((t) => t.status !== 'resolved').length;
  const p1Tickets = tickets.filter((t) => t.priority === 'P1' && t.status !== 'resolved').length;
  const totalCameras = atms.reduce((s, a) => s + a.camera_count, 0);
  const legacy720p = atms
    .filter((a) => a.camera_resolution === '720p')
    .reduce((s, a) => s + a.camera_count, 0);

  return (
    <div className="space-y-6">
      {/* Fleet Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200 rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
        <div className="p-4">
          <p className="text-xs text-slate-500">Pilot ATMs Monitored</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
            {atms.length}
          </p>
          <p className="text-xs text-slate-500 mt-1">Across 5 metro regions</p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500">Active Camera Feeds</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
            {totalCameras}
          </p>
          <p className="text-xs text-slate-500 mt-1">{legacy720p} legacy 720p · {totalCameras - legacy720p} HD 1080p</p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500">FR-7 Health Tickets (&gt;10m)</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-amber-700 mt-1">
            {openTickets}
          </p>
          <p className="text-xs text-slate-500 mt-1">{p1Tickets} P1 offline / lens blocked</p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500">Silent Outage Detection</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-emerald-700 mt-1">
            10 min
          </p>
          <p className="text-xs text-slate-500 mt-1">Replaces 6% audit-only discovery</p>
        </div>
      </div>

      {/* FR-7 Automated Camera Health Ticket Queue */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              01. Automated Camera Health & Obstruction Tickets (FR-7)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Automatically raised whenever a camera is offline, degraded, blurred, or optically obstructed for more than 10 minutes (600s). Transient drops (e.g., EVT-0054 at 309s) are suppressed.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500 tabular-nums">{tickets.length} tickets</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
              <tr>
                <th className="py-2.5 px-4">Ticket / Event</th>
                <th className="py-2.5 px-3">Camera & Site</th>
                <th className="py-2.5 px-3">Condition</th>
                <th className="py-2.5 px-3 text-right">Outage Duration</th>
                <th className="py-2.5 px-3">Priority</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-4 text-right">NOC Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {tickets.map((t) => (
                <tr key={t.ticket_id} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                    <div className="font-medium text-slate-900">{t.ticket_id}</div>
                    <div className="text-[11px] text-slate-500">{t.source_event_id}</div>
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap">
                    <div className="font-mono text-slate-900">{t.camera_id}</div>
                    <div className="text-[11px] text-slate-500">
                      {t.city} · {t.locality}
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-slate-800">{t.issue_type}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800">
                    {Math.round(t.duration_sec / 60)} min ({t.duration_sec}s)
                  </td>
                  <td
                    className={`py-2.5 px-3 font-mono font-semibold ${
                      t.priority === 'P1' ? 'text-red-700' : 'text-amber-700'
                    }`}
                  >
                    {t.priority}
                  </td>
                  <td className="py-2.5 px-3 capitalize text-slate-700">{t.status}</td>
                  <td className="py-2.5 px-4 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-2">
                      {t.status === 'open' && (
                        <button
                          type="button"
                          disabled={updatingId === t.ticket_id}
                          onClick={() => updateTicketStatus(t.ticket_id, 'acknowledged')}
                          className="px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50"
                        >
                          Acknowledge
                        </button>
                      )}
                      {t.status !== 'resolved' && (
                        <button
                          type="button"
                          disabled={updatingId === t.ticket_id}
                          onClick={() => updateTicketStatus(t.ticket_id, 'resolved')}
                          className="px-2.5 py-1 text-[11px] font-medium text-white bg-[#1E3A5F] rounded hover:bg-[#162C49]"
                        >
                          Resolve
                        </button>
                      )}
                      {t.status === 'resolved' && (
                        <span className="text-[11px] text-emerald-700 font-medium">Closed</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* ATM Fleet Configuration Matrix */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              02. Pilot ATM Site Configuration &amp; Hardware Camera Bindings
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Joined directly from <span className="font-mono">atm_configuration.csv</span> with live physical camera mappings ({hardwareMappings.length} active).
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenRealCamera}
            className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md whitespace-nowrap"
          >
            Map Real Hardware Camera
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
              <tr>
                <th className="py-2.5 px-4">ATM ID</th>
                <th className="py-2.5 px-3">Location</th>
                <th className="py-2.5 px-3">Operating Hours</th>
                <th className="py-2.5 px-3">Risk Tier</th>
                <th className="py-2.5 px-3">Cameras</th>
                <th className="py-2.5 px-3">Hardware Binding</th>
                <th className="py-2.5 px-3 text-right">30d Events</th>
                <th className="py-2.5 px-4 text-right">Avg Brightness</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {atms.map((atm) => {
                const evs = scoredEvents.filter((e) => e.atm_id === atm.atm_id);
                const avgB =
                  evs.length > 0
                    ? evs.reduce((s, e) => s + e.frame_brightness, 0) / evs.length
                    : 0;
                const bound = hardwareMappings.find((m) => m.atm_id === atm.atm_id);
                return (
                  <tr key={atm.atm_id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono font-medium text-slate-900">{atm.atm_id}</td>
                    <td className="py-2.5 px-3 text-slate-800">
                      {atm.city} · <span className="text-slate-500">{atm.locality}</span>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-700">{atm.operating_hours}</td>
                    <td
                      className={`py-2.5 px-3 font-medium ${
                        atm.risk_tier === 'High'
                          ? 'text-red-700'
                          : atm.risk_tier === 'Medium'
                          ? 'text-amber-700'
                          : 'text-slate-600'
                      }`}
                    >
                      {atm.risk_tier}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-700">
                      {atm.camera_count} × {atm.camera_resolution}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700">
                      {bound ? (
                        <span className="text-emerald-700 font-medium">
                          Live: {bound.camera_id} ({bound.device_label})
                        </span>
                      ) : (
                        <span className="text-slate-400">Unbound (CSV Replay)</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900">
                      {evs.length}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                      {avgB.toFixed(2)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
