import React, { useState } from 'react';
import { X } from 'lucide-react';
import type { AtmConfig, CameraStatus, EventType } from '../types/surveillance';
import { EVENT_LABELS } from '../lib/scoringEngine';

interface Props {
  open: boolean;
  onClose: () => void;
  atms: AtmConfig[];
  onIngested: () => Promise<void>;
}

const PRESETS: Array<{
  label: string;
  atm_id: string;
  camera_index: number;
  event_type: EventType;
  duration_sec: number;
  people_count: number;
  model_confidence: number;
  frame_brightness: number;
  motion_score: number;
  camera_status: CameraStatus;
  timestamp: string;
}> = [
  {
    label: 'Critical Fall (Unguarded Mall, After-Hours)',
    atm_id: 'ATM-DEL-003',
    camera_index: 1,
    event_type: 'possible_fall_distress',
    duration_sec: 145,
    people_count: 1,
    model_confidence: 0.54,
    frame_brightness: 0.51,
    motion_score: 0.12,
    camera_status: 'online',
    timestamp: '2026-12-01 23:12:00',
  },
  {
    label: 'Spray Lens Obstruction (>10m FR-7 Ticket)',
    atm_id: 'ATM-KOL-002',
    camera_index: 2,
    event_type: 'camera_obstruction',
    duration_sec: 780,
    people_count: 1,
    model_confidence: 0.84,
    frame_brightness: 0.04,
    motion_score: 0.01,
    camera_status: 'online',
    timestamp: '2026-12-02 02:18:00',
  },
  {
    label: 'Multi-Cam Vandalism Burst (Camera 2)',
    atm_id: 'ATM-MUM-004',
    camera_index: 2,
    event_type: 'vandalism_attempt',
    duration_sec: 88,
    people_count: 2,
    model_confidence: 0.86,
    frame_brightness: 0.62,
    motion_score: 0.64,
    camera_status: 'online',
    timestamp: '2026-11-22 18:40:00',
  },
  {
    label: 'Camera Offline >15m (IT Health Ticket)',
    atm_id: 'ATM-BLR-005',
    camera_index: 1,
    event_type: 'camera_health_issue',
    duration_sec: 1020,
    people_count: 0,
    model_confidence: 0.94,
    frame_brightness: 0.0,
    motion_score: 0.0,
    camera_status: 'offline',
    timestamp: '2026-12-02 11:05:00',
  },
];

export const IngestEventModal: React.FC<Props> = ({ open, onClose, atms, onIngested }) => {
  const [atmId, setAtmId] = useState(atms[0]?.atm_id ?? 'ATM-KOL-001');
  const [cameraIndex, setCameraIndex] = useState(1);
  const [eventType, setEventType] = useState<EventType>('vandalism_attempt');
  const [durationSec, setDurationSec] = useState(85);
  const [peopleCount, setPeopleCount] = useState(2);
  const [confidence, setConfidence] = useState(0.82);
  const [brightness, setBrightness] = useState(0.58);
  const [motion, setMotion] = useState(0.55);
  const [cameraStatus, setCameraStatus] = useState<CameraStatus>('online');
  const [timestamp, setTimestamp] = useState('2026-12-02 23:14:00');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultMsg, setResultMsg] = useState<string | null>(null);

  if (!open) return null;

  const selectedAtm = atms.find((a) => a.atm_id === atmId) ?? atms[0];

  const applyPreset = (p: (typeof PRESETS)[number]) => {
    setAtmId(p.atm_id);
    setCameraIndex(p.camera_index);
    setEventType(p.event_type);
    setDurationSec(p.duration_sec);
    setPeopleCount(p.people_count);
    setConfidence(p.model_confidence);
    setBrightness(p.frame_brightness);
    setMotion(p.motion_score);
    setCameraStatus(p.camera_status);
    setTimestamp(p.timestamp);
    setError(null);
    setResultMsg(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setResultMsg(null);

    try {
      const res = await fetch('/api/events/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          atm_id: atmId,
          camera_index: cameraIndex,
          event_type: eventType,
          duration_sec: durationSec,
          people_count: peopleCount,
          model_confidence: confidence,
          frame_brightness: brightness,
          motion_score: motion,
          camera_status: cameraStatus,
          timestamp,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to ingest event');
      }
      await onIngested();
      setResultMsg(
        `Ingested ${data.event.event_id} -> Priority ${data.scored.priority_score}/100 (${data.scored.predicted_severity})${
          data.incident ? ` · Routed to ${data.incident.incident_id}` : ''
        }`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unexpected ingestion error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-end bg-slate-900/40 backdrop-blur-[1px]">
      <div className="w-full max-w-lg h-full bg-white border-l border-slate-200 flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Ingest Edge Event</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Test live FR-1 ingestion, severity scoring, multi-camera correlation, and FR-7 ticketing.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close ingest panel"
            className="p-2 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          <div>
            <p className="text-xs font-medium text-slate-700 mb-2">Quick Scenario Presets</p>
            <div className="grid grid-cols-1 gap-1.5">
              {PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => applyPreset(p)}
                  className="text-left px-3 py-2 text-xs text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md transition-colors"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">ATM Site</label>
              <select
                value={atmId}
                onChange={(e) => {
                  setAtmId(e.target.value);
                  setCameraIndex(1);
                }}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-900"
              >
                {atms.map((a) => (
                  <option key={a.atm_id} value={a.atm_id}>
                    {a.atm_id} · {a.city}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Camera Feed</label>
              <select
                value={cameraIndex}
                onChange={(e) => setCameraIndex(Number(e.target.value))}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-900"
              >
                {Array.from({ length: selectedAtm?.camera_count ?? 1 }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {atmId}-C{n} ({selectedAtm?.camera_resolution})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Detected Scenario</label>
              <select
                value={eventType}
                onChange={(e) => setEventType(e.target.value as EventType)}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-900"
              >
                {(Object.keys(EVENT_LABELS) as EventType[]).map((et) => (
                  <option key={et} value={et}>
                    {EVENT_LABELS[et]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Camera Status</label>
              <select
                value={cameraStatus}
                onChange={(e) => setCameraStatus(e.target.value as CameraStatus)}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-900"
              >
                <option value="online">online</option>
                <option value="offline">offline</option>
                <option value="degraded_fps">degraded_fps</option>
                <option value="high_latency">high_latency</option>
                <option value="lens_blur">lens_blur</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Event Timestamp (Local)
              </label>
              <input
                type="text"
                value={timestamp}
                onChange={(e) => setTimestamp(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-md text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Duration (seconds)
              </label>
              <input
                type="number"
                min={1}
                max={7200}
                value={durationSec}
                onChange={(e) => setDurationSec(Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-md text-slate-900"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                People Count: <span className="font-mono">{peopleCount}</span>
              </label>
              <input
                type="range"
                min={0}
                max={12}
                value={peopleCount}
                onChange={(e) => setPeopleCount(Number(e.target.value))}
                className="w-full accent-[#1E3A5F]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Confidence: <span className="font-mono">{(confidence * 100).toFixed(0)}%</span>
              </label>
              <input
                type="range"
                min={0.35}
                max={0.99}
                step={0.01}
                value={confidence}
                onChange={(e) => setConfidence(Number(e.target.value))}
                className="w-full accent-[#1E3A5F]"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Brightness: <span className="font-mono">{brightness.toFixed(2)}</span>
              </label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={brightness}
                onChange={(e) => setBrightness(Number(e.target.value))}
                className="w-full accent-[#1E3A5F]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Motion Score: <span className="font-mono">{motion.toFixed(2)}</span>
              </label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={motion}
                onChange={(e) => setMotion(Number(e.target.value))}
                className="w-full accent-[#1E3A5F]"
              />
            </div>
          </div>

          {error && (
            <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md">
              {error}
            </div>
          )}
          {resultMsg && (
            <div className="p-3 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md font-mono">
              {resultMsg}
            </div>
          )}

          <div className="pt-2 flex items-center justify-end gap-3 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-medium text-white bg-[#1E3A5F] rounded-md hover:bg-[#162C49] disabled:opacity-50 transition-colors"
            >
              {submitting ? 'Scoring & Ingesting...' : 'Submit Edge Event'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
