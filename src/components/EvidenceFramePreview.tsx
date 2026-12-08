import React from 'react';
import type { IncidentRecord } from '../types/surveillance';
import { EVENT_LABELS } from '../lib/scoringEngine';

interface Props {
  incident: IncidentRecord;
}

export const EvidenceFramePreview: React.FC<Props> = ({ incident }) => {
  const isObstructed = incident.event_type === 'camera_obstruction' || incident.frame_brightness < 0.16;
  const isOffline = incident.camera_status === 'offline';
  const isBlurred = incident.camera_status === 'lens_blur';
  const isFall = incident.event_type === 'possible_fall_distress';
  const isUnattended = incident.event_type === 'unattended_object';
  const isVandalism = incident.event_type === 'vandalism_attempt';
  const isCrowd = incident.event_type === 'crowd_gathering';

  const bgOpacity = Math.max(0.15, Math.min(1, incident.frame_brightness + 0.15));
  const personCount = Math.min(6, Math.max(0, incident.people_count));

  if (incident.evidence_image_data && incident.evidence_image_data.startsWith('data:image/jpeg;base64,')) {
    return (
      <div className="border border-slate-200 bg-slate-950 rounded-lg overflow-hidden">
        <div className="relative aspect-video w-full overflow-hidden">
          <img
            src={incident.evidence_image_data}
            alt={`Captured hardware camera evidence for ${incident.incident_id} at ${incident.atm_id}`}
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover block"
          />
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/35 to-transparent px-3.5 py-2 flex items-center justify-between text-[11px] font-mono text-slate-100">
            <span>REAL CAMERA SNAPSHOT · {incident.source_device_label || incident.correlated_cameras[0]}</span>
            <span>REDACTED · {incident.first_seen}</span>
          </div>
        </div>
        <div className="px-3.5 py-2 bg-slate-900 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-300 tabular-nums">
          <span>Clip: {incident.evidence_clip_ref.split('/').pop()}</span>
          <span>
            Brightness {incident.frame_brightness.toFixed(2)} · Motion {incident.motion_score.toFixed(2)} · Retention 90d
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="border border-slate-200 bg-slate-950 rounded-lg overflow-hidden">
      <div className="relative aspect-video w-full select-none overflow-hidden">
        <svg
          viewBox="0 0 640 360"
          className="w-full h-full block"
          role="img"
          aria-label={`Evidence keyframe for ${incident.incident_id} at ${incident.atm_id}`}
        >
          <defs>
            <linearGradient id="lobbyFloor" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#1e293b" />
              <stop offset="100%" stopColor="#0f172a" />
            </linearGradient>
            <linearGradient id="atmScreen" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.65" />
              <stop offset="100%" stopColor="#1e3a8a" stopOpacity="0.85" />
            </linearGradient>
            <filter id="privacyBlur">
              <feGaussianBlur stdDeviation="5" />
            </filter>
            <filter id="lensBlurFilter">
              <feGaussianBlur stdDeviation="3.5" />
            </filter>
          </defs>

          {isOffline ? (
            <g>
              <rect width="640" height="360" fill="#090d16" />
              <line x1="0" y1="180" x2="640" y2="180" stroke="#1e293b" strokeDasharray="6 6" />
              <text
                x="320"
                y="170"
                textAnchor="middle"
                fill="#ef4444"
                fontFamily="IBM Plex Mono, monospace"
                fontSize="16"
                fontWeight="600"
              >
                NO VIDEO SIGNAL — FEED OFFLINE
              </text>
              <text
                x="320"
                y="196"
                textAnchor="middle"
                fill="#94a3b8"
                fontFamily="IBM Plex Mono, monospace"
                fontSize="12"
              >
                {incident.correlated_cameras.join(', ')} · Outage {Math.round(incident.duration_sec / 60)} min
              </text>
            </g>
          ) : (
            <g
              opacity={isObstructed ? 0.2 : bgOpacity}
              filter={isBlurred ? 'url(#lensBlurFilter)' : undefined}
            >
              {/* ATM Vestibule Architecture */}
              <rect width="640" height="225" fill="#1e293b" />
              <rect y="225" width="640" height="135" fill="url(#lobbyFloor)" />
              <line x1="0" y1="225" x2="640" y2="225" stroke="#334155" strokeWidth="2" />

              {/* Perspective floor tiles */}
              <line x1="160" y1="225" x2="40" y2="360" stroke="#1e293b" strokeWidth="1" />
              <line x1="320" y1="225" x2="320" y2="360" stroke="#1e293b" strokeWidth="1" />
              <line x1="480" y1="225" x2="600" y2="360" stroke="#1e293b" strokeWidth="1" />

              {/* Glass Entry Door (Right) */}
              <rect x="470" y="55" width="120" height="170" fill="#0f172a" stroke="#475569" strokeWidth="2" />
              <line x1="530" y1="55" x2="530" y2="225" stroke="#334155" strokeWidth="1.5" />

              {/* ATM Kiosk Terminal (Left-Center) */}
              <rect x="95" y="68" width="140" height="165" rx="4" fill="#334155" stroke="#64748b" strokeWidth="2" />
              <rect x="115" y="90" width="72" height="50" rx="2" fill="url(#atmScreen)" />
              {/* Keypad Privacy Mask (Out of Scope NFR) */}
              <rect x="115" y="148" width="72" height="24" fill="#020617" stroke="#64748b" strokeDasharray="3 2" />
              <text
                x="151"
                y="163"
                textAnchor="middle"
                fill="#94a3b8"
                fontFamily="IBM Plex Mono, monospace"
                fontSize="8"
              >
                PIN MASKED
              </text>
              <rect x="195" y="102" width="24" height="32" fill="#1e293b" stroke="#475569" />

              {/* ROI Monitoring Zone Polygon */}
              <polygon
                points="70,225 445,225 495,338 35,338"
                fill="none"
                stroke="#38bdf8"
                strokeOpacity="0.45"
                strokeWidth="1.5"
                strokeDasharray="6 4"
              />
              <text
                x="50"
                y="328"
                fill="#7dd3fc"
                fontFamily="IBM Plex Mono, monospace"
                fontSize="10"
                opacity="0.8"
              >
                ROI-1: TRANSACTION VESTIBULE
              </text>

              {/* Unattended Object Marker */}
              {isUnattended && (
                <g>
                  <rect x="260" y="246" width="46" height="34" rx="4" fill="#475569" stroke="#f59e0b" strokeWidth="2" />
                  <rect x="252" y="238" width="62" height="50" fill="none" stroke="#f59e0b" strokeWidth="2" />
                  <text
                    x="252"
                    y="231"
                    fill="#fbbf24"
                    fontFamily="IBM Plex Mono, monospace"
                    fontSize="10"
                    fontWeight="600"
                  >
                    STATIC BAG · {incident.duration_sec}s
                  </text>
                </g>
              )}

              {/* Detected Person(s) with Privacy Head Blur */}
              {isFall ? (
                <g>
                  {/* Horizontal posture silhouette */}
                  <rect x="235" y="268" width="128" height="44" rx="14" fill="#64748b" />
                  <circle cx="248" cy="290" r="14" fill="#94a3b8" filter="url(#privacyBlur)" />
                  <rect x="225" y="256" width="148" height="66" fill="none" stroke="#ef4444" strokeWidth="2.2" />
                  <text
                    x="225"
                    y="248"
                    fill="#f87171"
                    fontFamily="IBM Plex Mono, monospace"
                    fontSize="10.5"
                    fontWeight="600"
                  >
                    POSTURE RATIO 2.24 · IMMOBILE {incident.duration_sec}s
                  </text>
                </g>
              ) : (
                Array.from({ length: personCount }).map((_, idx) => {
                  const baseX = isCrowd ? 195 + idx * 54 : 248 + idx * 78;
                  const baseY = 148 + (idx % 2) * 14;
                  const boxColor = isVandalism ? '#ef4444' : '#f59e0b';
                  return (
                    <g key={idx}>
                      {/* Torso & legs */}
                      <rect x={baseX + 12} y={baseY + 32} width="26" height="68" rx="6" fill="#64748b" />
                      {/* Privacy Blurred Head */}
                      <circle
                        cx={baseX + 25}
                        cy={baseY + 18}
                        r="13"
                        fill="#cbd5e1"
                        filter="url(#privacyBlur)"
                      />
                      {/* Tracker Bounding Box */}
                      <rect
                        x={baseX}
                        y={baseY}
                        width="50"
                        height="112"
                        fill="none"
                        stroke={boxColor}
                        strokeWidth="1.8"
                      />
                      <text
                        x={baseX}
                        y={baseY - 6}
                        fill={boxColor}
                        fontFamily="IBM Plex Mono, monospace"
                        fontSize="9.5"
                        fontWeight="600"
                      >
                        ID#{idx + 1} · {(incident.model_confidence * 100).toFixed(0)}%
                      </text>
                    </g>
                  );
                })
              )}

              {/* Vandalism Fascia Motion Vector Highlight */}
              {isVandalism && (
                <rect
                  x="90"
                  y="64"
                  width="150"
                  height="172"
                  fill="rgba(239, 68, 68, 0.14)"
                  stroke="#ef4444"
                  strokeWidth="2"
                  strokeDasharray="5 3"
                />
              )}
            </g>
          )}

          {/* Lens Obstruction Overlay */}
          {isObstructed && !isOffline && (
            <g>
              <rect width="640" height="360" fill="rgba(2, 6, 23, 0.84)" />
              <circle cx="320" cy="180" r="145" fill="rgba(15, 23, 42, 0.92)" stroke="#f59e0b" strokeDasharray="6 4" />
              <text
                x="320"
                y="174"
                textAnchor="middle"
                fill="#fbbf24"
                fontFamily="IBM Plex Mono, monospace"
                fontSize="14"
                fontWeight="600"
              >
                LENS OBSTRUCTION DETECTED
              </text>
              <text
                x="320"
                y="196"
                textAnchor="middle"
                fill="#cbd5e1"
                fontFamily="IBM Plex Mono, monospace"
                fontSize="11"
              >
                Luminance {incident.frame_brightness.toFixed(2)} · Motion {incident.motion_score.toFixed(2)} · {incident.duration_sec}s
              </text>
            </g>
          )}

          {/* Top-Left Camera Stamp */}
          <rect x="0" y="0" width="640" height="28" fill="rgba(2, 6, 23, 0.78)" />
          <text
            x="14"
            y="18"
            fill="#f8fafc"
            fontFamily="IBM Plex Mono, monospace"
            fontSize="11"
            fontWeight="500"
          >
            {incident.correlated_cameras.join(' + ')} · {incident.first_seen} · {EVENT_LABELS[incident.event_type]}
          </text>
          <text
            x="626"
            y="18"
            textAnchor="end"
            fill="#94a3b8"
            fontFamily="IBM Plex Mono, monospace"
            fontSize="10"
          >
            FACE BLUR ON · NO BIOMETRICS
          </text>
        </svg>
      </div>

      {/* Keyframe Metadata Strip */}
      <div className="px-3.5 py-2 bg-slate-900 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-300 tabular-nums">
        <span>Clip: {incident.evidence_clip_ref.split('/').pop()}</span>
        <span>
          Brightness {incident.frame_brightness.toFixed(2)} · Motion {incident.motion_score.toFixed(2)} · Retention 90d
        </span>
      </div>
    </div>
  );
};
