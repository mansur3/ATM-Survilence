import React from 'react';
import type { AuditLogEntry } from '../types/surveillance';

interface Props {
  auditEntries: AuditLogEntry[];
  chainValid: boolean;
}

const RISK_REGISTER = [
  {
    risk: 'False Alert Fatigue',
    mitigation:
      'Per-scenario calibrated thresholds, physical signal corroboration (luminance + motion), 45-min multi-camera deduplication, and tiered queuing keep false alerts <=5 per analyst per shift.',
  },
  {
    risk: 'Missed Critical Event',
    mitigation:
      'Lowered life-safety confidence gate (0.48) for possible_fall_distress, FR-7 silent camera obstruction/offline tickets after 10 min, and monthly seeded recall audits on labelled test clips.',
  },
  {
    risk: 'Bias & Fairness',
    mitigation:
      'Strictly prohibit facial recognition or demographic classification; audit recall parity across low-light/night, traditional attire, wheelchairs/mobility aids, and 720p vs 1080p cameras.',
  },
  {
    risk: 'Privacy Breach & Legal Obligations',
    mitigation:
      'Edge Gaussian blurring of head regions, hardware keypad PIN masking, zero audio capture, TLS 1.3 + AES-256 encryption, RBAC, 90-day S3 lifecycle expiry (unless legal hold), and signed access logs.',
  },
  {
    risk: 'Model & Luminance Drift',
    mitigation:
      'Continuous Kolmogorov-Smirnov (KS) test on hourly frame_brightness and operator precision/FPR in Prometheus; triggers weekly threshold review (FR-10) and quarterly retraining.',
  },
  {
    risk: 'Edge Hardware / WAN Limits',
    mitigation:
      'YOLOv8n INT8 quantization runs locally on low-power edge box (Jetson Orin Nano / Intel N100); if WAN drops, events spool to local encrypted ring buffer and sync on reconnect; local 30-day NVR remains untouched.',
  },
];

export const AuditGovernanceView: React.FC<Props> = ({ auditEntries, chainValid }) => {
  return (
    <div className="space-y-8">
      {/* Privacy & Compliance Boundary */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              01. Privacy, Retention & Human-in-the-Loop Controls
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Enforced at edge ingestion and cloud storage layers to satisfy Meridian Legal & RBI cybersecurity norms.
            </p>
          </div>
          <span
            className={`text-xs font-mono font-semibold ${
              chainValid ? 'text-emerald-700' : 'text-red-700'
            }`}
          >
            Audit Hash Chain: {chainValid ? 'VERIFIED (SHA-256)' : 'TAMPER WARNING'}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md">
            <p className="font-semibold text-slate-900">No Biometric Identification</p>
            <p className="text-slate-600 mt-1">
              Facial recognition is strictly out of scope. Upper head regions are Gaussian-blurred at the edge prior to clip export.
            </p>
          </div>
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md">
            <p className="font-semibold text-slate-900">PIN & Audio Exclusion</p>
            <p className="text-slate-600 mt-1">
              Static polygon mask blacks out the ATM keypad ROI before inference. Audio channels are disabled at RTSP ingest.
            </p>
          </div>
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md">
            <p className="font-semibold text-slate-900">90-Day Evidence Retention</p>
            <p className="text-slate-600 mt-1">
              S3 object lifecycle automatically purges 15s evidence clips after 90 days unless flagged under Legal Hold on escalation.
            </p>
          </div>
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md">
            <p className="font-semibold text-slate-900">Mandatory Human Review</p>
            <p className="text-slate-600 mt-1">
              No automated door-lock or enforcement action against customers. Every dispatch requires analyst confirmation and reason code.
            </p>
          </div>
        </div>
      </section>

      {/* FR-9 Tamper-Evident Audit Ledger */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex items-baseline justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              02. Signed Tamper-Evident Audit Trail (FR-9)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Immutable SHA-256 chained log of every ingested alert, operator triage decision, ticket update, and threshold policy change.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500 tabular-nums">
            {auditEntries.length} entries
          </span>
        </div>

        <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500 sticky top-0">
              <tr>
                <th className="py-2.5 px-4">Audit ID / Time</th>
                <th className="py-2.5 px-3">Actor & Role</th>
                <th className="py-2.5 px-3">Action / Target</th>
                <th className="py-2.5 px-3">Details</th>
                <th className="py-2.5 px-4 text-right">SHA-256 Digest</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {auditEntries.map((entry) => (
                <tr key={entry.audit_id} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                    <div className="font-medium text-slate-900">{entry.audit_id}</div>
                    <div className="text-[11px] text-slate-500 tabular-nums">{entry.timestamp}</div>
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap">
                    <div className="font-medium text-slate-800">{entry.actor}</div>
                    <div className="text-[11px] text-slate-500">{entry.role}</div>
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap">
                    <div className="font-mono text-slate-900">{entry.action}</div>
                    <div className="text-[11px] font-mono text-slate-500">{entry.target_id}</div>
                  </td>
                  <td className="py-2.5 px-3 text-slate-600 max-w-md">{entry.details}</td>
                  <td className="py-2.5 px-4 text-right font-mono text-[11px] text-slate-500">
                    {entry.entry_hash.slice(0, 14)}...
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 11 Risk Register */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-5 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">
            03. Production Risk & Governance Register (Section 11)
          </h2>
        </div>
        <div className="divide-y divide-slate-200">
          {RISK_REGISTER.map((item) => (
            <div key={item.risk} className="p-4 grid grid-cols-1 md:grid-cols-12 gap-2 text-xs">
              <div className="md:col-span-3 font-semibold text-slate-900">{item.risk}</div>
              <div className="md:col-span-9 text-slate-600 leading-relaxed">{item.mitigation}</div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
