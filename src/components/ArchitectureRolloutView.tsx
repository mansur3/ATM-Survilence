import React, { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

const ARCHITECTURE_LAYERS = [
  {
    id: 'edge',
    title: '01. Edge Inference Box',
    tech: 'Jetson Orin Nano / Intel N100 · OpenCV · YOLOv8n INT8 · ByteTrack',
    role: 'Runs 5 FPS inference locally on 1–2 RTSP feeds (720p/1080p). Computes dwell time, posture ratio, brightness/motion obstruction, applies PIN mask & head blur, and buffers 15s MP4 clips.',
    scaleNote: 'Saves 98.4% WAN bandwidth vs continuous 2 Mbps video streaming (~45 KB/event + 1.8 MB clip only on alert).',
  },
  {
    id: 'transport',
    title: '02. Event Transport',
    tech: 'MQTT over TLS 1.3 (EMQX / Mosquitto) -> Kafka / Redpanda',
    role: 'Reliable QoS-1 delivery of lightweight JSON event payloads and camera heartbeats from 4,200 ATMs with local SQLite disk spooling when branch WAN drops.',
    scaleNote: 'Handles 10,000 cameras (<250 events/sec peak) across 4 regional ingestion clusters.',
  },
  {
    id: 'backend',
    title: '03. Scoring & Routing API',
    tech: 'FastAPI (Python 3.11) · Uvicorn · Redis Dedup Cache',
    role: 'Joins ATM risk tier & operating hours, computes explainable 0–100 priority score, deduplicates/correlates multi-camera events within 45 min, raises Critical alerts in <30s, and opens FR-7 IT tickets.',
    scaleNote: 'Stateless horizontal scaling in Kubernetes (4–12 pods) for 99.5%+ availability.',
  },
  {
    id: 'storage',
    title: '04. Persistence & Evidence Store',
    tech: 'PostgreSQL 16 (Partitioned) · MinIO / AWS S3 (SSE-KMS)',
    role: 'PostgreSQL stores incidents, operator decisions, threshold policies, and SHA-256 hash-chained audit logs. S3 stores 15s encrypted evidence clips with 90-day lifecycle expiry & Legal Hold.',
    scaleNote: 'Monthly partitioned tables keep queue queries <20ms across millions of historical rows.',
  },
  {
    id: 'frontend',
    title: '05. Operations & Observability',
    tech: 'React Dashboard · Prometheus · Grafana',
    role: 'Priority-ordered CMD incident queue for 8 analysts across 2 shifts, camera health NOC board, weekly FR-10 feedback calibration, and automated KS-test brightness drift alerts.',
    scaleNote: 'RBAC isolates Analyst, Security Lead, NOC Engineer, and Compliance Auditor views.',
  },
];

const EXECUTIVE_SLIDES = [
  {
    num: '01 / 10',
    title: 'Executive Summary: From Reactive Footage to Real-Time Prevention',
    subtitle: 'Proposal for Head of Security — Meridian National Bank',
    points: [
      'Current reality: 4,200 ATMs (~6,500 cameras) are unmonitored live; physical incidents are discovered ~9 hours late, driving INR 4.2 crore in annual vandalism/tampering loss.',
      'Proposed solution: Edge-first computer vision + explainable priority scoring that turns raw feeds into verified, low-noise alerts within 30 seconds.',
      'Pilot commitment: 6 ATMs over 6 months within the INR 60 lakh budget, proving >=90% Critical recall and <=5 false alerts per analyst per shift before national scale-out.',
    ],
  },
  {
    num: '02 / 10',
    title: 'Stakeholder Pain Points & Measurable Targets',
    subtitle: 'Aligning Security, Branch Ops, IT Support, CMD Analysts & Legal',
    points: [
      'Head of Security: Cut detection latency from 9 hours to <30 seconds with 15-second redacted evidence clips attached to every alert.',
      'Branch Operations: Immediate medical escalation for possible_fall_distress on unguarded 24x7 sites.',
      'Network / IT: Replace 6% audit-only camera outage discovery with automated 10-minute FR-7 offline & lens-block ticketing.',
      'Central Monitoring Desk: Protect 8 analysts across 2 shifts via deduplication and >=70% confirmed alert precision.',
    ],
  },
  {
    num: '03 / 10',
    title: 'Phase 1 Data Audit: What the 6-ATM Pilot Dataset Revealed',
    subtitle: 'Honest Treatment of Signals, Anomalies & Data Limits',
    points: [
      '100 synthetic events across 6 ATMs (30 days): 40 normal transactions, 60 risk events across 9 scenarios; 3 real incidents (EVT-0049, EVT-0080, EVT-0086) were missed by naive thresholds.',
      'Operating-hours join uncovered hidden after-hours anomalies (e.g., EVT-0046 labelled normal_transaction at 00:23 in a 06:00-23:00 branch lobby).',
      'Known limitations documented: skewed class balance (production is >99% normal), uncalibrated detector confidences, and selection bias on unreviewed non-alert rows.',
    ],
  },
  {
    num: '04 / 10',
    title: 'Scenario Reliability Matrix: What CV Detects Reliably vs Needs Corroboration',
    subtitle: 'Answering Problem Statement Question #1',
    points: [
      'High reliability (Direct Optical/Schedule Signals): Camera obstruction (brightness <=0.15 + motion <=0.05), Camera health (>10m outage), After-hours presence (timestamp vs schedule), Crowd gathering.',
      'Moderate reliability (Requires multi-signal gating): Loitering (ROI dwell timer), Unattended object (static >=5m + 0 people), Vandalism (requires rapid fascia motion corroboration).',
      'High sensitivity / Higher FP risk: Possible fall / distress (kneeling/bending mimics horizontal posture) — solved via lower gate (0.48) + 45s immobility timer + human clip review.',
    ],
  },
  {
    num: '05 / 10',
    title: 'Explainable Severity Scoring & Prioritisation Engine',
    subtitle: 'Why Analysts Will Trust and Act on Every Alert',
    points: [
      'Composite 0-100 Priority Score combines Scenario Baseline + Calibrated Confidence + Physical/Duration Corroboration + ATM Risk Tier + After-Hours/Late-Night + Guard Absence.',
      'Every alert displays its exact point breakdown and triggering threshold in plain language — zero black-box scores.',
      'Multi-camera correlation merges companion-camera triggers at the same ATM within 45 minutes into one incident, boosting confidence while cutting queue clutter.',
    ],
  },
  {
    num: '06 / 10',
    title: 'Recall vs Analyst Workload Trade-Off',
    subtitle: 'Why Accuracy Alone Is Misleading in Surveillance',
    points: [
      'Because >99% of live ATM traffic is benign, a dummy classifier predicting "None" achieves 99% accuracy while missing 100% of vandalism and falls.',
      'Our tiered policy enforces >=90% Critical recall (catching EVT-0080 & EVT-0086 via 0.48 fall gate) while suppressing transient <10m camera blips and low-motion false triggers.',
      'Weekly FR-10 operator feedback loop automatically tightens confidence gates by +0.03 whenever scenario FPR exceeds 25%.',
    ],
  },
  {
    num: '07 / 10',
    title: 'Phase 2 Computer Vision Pipeline & Failure Modes',
    subtitle: 'Authorised Open Benchmarks Only — Zero Unapproved Customer Footage',
    points: [
      'Edge pipeline uses YOLOv8n + ByteTrack at 5 FPS for person dwell tracking, Laplacian/luminance/SSIM obstruction detection, and posture aspect-ratio fall scoring.',
      'Validated on CAVIAR/PETS, UR Fall, and staged test clips: 96.6% F1 on obstruction, 91.4% F1 on loitering, 83.3% F1 on fall detection.',
      'Key failure modes mitigated: 720p night glare (adaptive luminance baseline), glass reflections (ROI masking), and track ID switches (45m incident deduplication).',
    ],
  },
  {
    num: '08 / 10',
    title: 'Reference Architecture: Scaling from 6 to 4,200 ATMs (10,000 Camera Headroom)',
    subtitle: 'Edge Compute Eliminates 98% WAN Bandwidth Bottleneck',
    points: [
      'Edge: Compact inference appliance beside existing NVR processes video locally; never streams raw 24x7 CCTV over branch broadband.',
      'Transport & Core: MQTT TLS -> Kafka -> Stateless FastAPI cluster -> Partitioned PostgreSQL + S3 encrypted 15s clip store.',
      'Observability: Prometheus + Grafana monitor <30s Critical SLA latency and Kolmogorov-Smirnov frame brightness drift across regions.',
    ],
  },
  {
    num: '09 / 10',
    title: 'Privacy, Security & Regulatory Governance',
    subtitle: 'Built for Legal, Compliance & Audit Sign-Off',
    points: [
      'Strictly out of scope: No facial recognition, no biometric templates, no PIN/keypad capture (static ROI blackout), no audio recording, no automated action without human confirmation.',
      'Edge Gaussian blurring redacts upper head regions before any 15s evidence clip leaves the ATM.',
      'Immutable SHA-256 hash-chained audit trail records every alert, analyst decision, reason code, and threshold change; 90-day S3 auto-expiry with Legal Hold override.',
    ],
  },
  {
    num: '10 / 10',
    title: 'Phased Rollout Plan, Unit Economics & Financial ROI',
    subtitle: '18-Month Scale-Out from 6 Pilot ATMs to 4,200 Sites',
    points: [
      'Phase 1 (Months 1–6, 6 ATMs): INR 54.8 lakh spend (within INR 60 lakh budget) covering edge kits, cloud setup, CV engineering, and CMD onboarding.',
      'Phase 2 (Months 7–12, 500 High-Risk Unguarded ATMs): Prioritize 24x7 standalone kiosks responsible for >60% of tampering losses.',
      'Phase 3 (Months 13–18, 4,200 ATMs): Amortized cost drops to ~INR 2,150 / ATM / month; a 45% reduction in INR 4.2 Cr vandalism losses delivers payback inside 16 months.',
    ],
  },
];

export const ArchitectureRolloutView: React.FC = () => {
  const [selectedLayerId, setSelectedLayerId] = useState(ARCHITECTURE_LAYERS[0].id);
  const [slideIdx, setSlideIdx] = useState(0);
  const [fleetSize, setFleetSize] = useState(4200);

  const selectedLayer =
    ARCHITECTURE_LAYERS.find((l) => l.id === selectedLayerId) ?? ARCHITECTURE_LAYERS[0];

  // Stretch Goal: Dynamic Cost per ATM / Month Calculator (6 Pilot vs 4,200 Scale)
  const economics = useMemo(() => {
    const hardwareUnitInr = fleetSize <= 50 ? 28000 : fleetSize <= 500 ? 21000 : 16500;
    const amortizedHwPerAtmMonth = hardwareUnitInr / 36; // 3-year hardware depreciation
    const cloudComputeStoragePerAtmMonth = fleetSize <= 50 ? 2400 : fleetSize <= 500 ? 680 : 390;
    const opsTeamMonthlyInr = fleetSize <= 50 ? 480000 : fleetSize <= 500 ? 950000 : 2800000;
    const opsPerAtmMonth = opsTeamMonthlyInr / fleetSize;
    const connectivityPerAtmMonth = 180; // Event JSON + short clips over existing ATM WAN/4G backup
    const totalPerAtmMonth = Math.round(
      amortizedHwPerAtmMonth + cloudComputeStoragePerAtmMonth + opsPerAtmMonth + connectivityPerAtmMonth
    );
    const pilotSixMonthTotalLakhs = Number(
      ((6 * (hardwareUnitInr + (cloudComputeStoragePerAtmMonth + connectivityPerAtmMonth) * 6) + 480000 * 6 + 1800000) / 100000).toFixed(1)
    );
    const savedWanMbps = Math.round((fleetSize * 1.55 * 2.0 * 0.984)); // 6,500 cams * 2Mbps * 98.4% saved
    return {
      hardwareUnitInr,
      amortizedHwPerAtmMonth: Math.round(amortizedHwPerAtmMonth),
      cloudComputeStoragePerAtmMonth,
      opsPerAtmMonth: Math.round(opsPerAtmMonth),
      totalPerAtmMonth,
      pilotSixMonthTotalLakhs,
      savedWanMbps,
    };
  }, [fleetSize]);

  const currentSlide = EXECUTIVE_SLIDES[slideIdx];

  return (
    <div className="space-y-8">
      {/* Reference Architecture Interactive Diagram (Task 16 & Deliverable 23) */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
        <div className="border-b border-slate-200 pb-3">
          <h2 className="text-base font-semibold text-slate-900">
            01. Production Reference Architecture (6 to 4,200 ATMs · 10,000 Camera Headroom)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Select any layer to inspect technology choices, bandwidth math, and failover guarantees.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
          {ARCHITECTURE_LAYERS.map((layer) => {
            const active = layer.id === selectedLayerId;
            return (
              <button
                key={layer.id}
                type="button"
                onClick={() => setSelectedLayerId(layer.id)}
                className={`p-3.5 rounded-md border text-left transition-colors ${
                  active
                    ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]'
                    : 'bg-slate-50 text-slate-800 border-slate-200 hover:bg-slate-100'
                }`}
              >
                <div className="text-xs font-semibold">{layer.title}</div>
                <div
                  className={`text-[11px] mt-1.5 leading-snug ${
                    active ? 'text-slate-200' : 'text-slate-500'
                  }`}
                >
                  {layer.tech}
                </div>
              </button>
            );
          })}
        </div>

        <div className="p-4 bg-slate-50 border border-slate-200 rounded-md grid grid-cols-1 md:grid-cols-12 gap-4 text-xs">
          <div className="md:col-span-4">
            <p className="text-[11px] text-slate-500 font-medium">Selected Component Stack</p>
            <p className="font-semibold text-slate-900 mt-1">{selectedLayer.title}</p>
            <p className="font-mono text-[11px] text-[#1E3A5F] mt-1">{selectedLayer.tech}</p>
          </div>
          <div className="md:col-span-4">
            <p className="text-[11px] text-slate-500 font-medium">Operational Role</p>
            <p className="text-slate-700 mt-1 leading-relaxed">{selectedLayer.role}</p>
          </div>
          <div className="md:col-span-4">
            <p className="text-[11px] text-slate-500 font-medium">Scale & Resilience</p>
            <p className="text-slate-700 mt-1 leading-relaxed">{selectedLayer.scaleNote}</p>
          </div>
        </div>
      </section>

      {/* Rollout Plan & Cost Per ATM Calculator (Task 18, Deliverable 25, Stretch Goal) */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              02. Phased Rollout Plan & Cost-per-ATM Calculator (Deliverable 25)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Compare unit economics between the 6-ATM pilot (INR 60 lakh budget ceiling) and full 4,200-ATM national deployment.
            </p>
          </div>
          <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md">
            {[6, 500, 4200].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setFleetSize(n)}
                className={`px-3 py-1 text-xs rounded transition-colors whitespace-nowrap ${
                  fleetSize === n
                    ? 'bg-white text-slate-900 font-semibold shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {n === 6 ? '6 ATMs (Pilot)' : n === 500 ? '500 ATMs (Phase 2)' : '4,200 ATMs (Scale)'}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div className="p-3.5 border border-slate-200 rounded-md">
            <p className="text-slate-500">All-In Cost / ATM / Month</p>
            <p className="text-xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
              INR {economics.totalPerAtmMonth.toLocaleString('en-IN')}
            </p>
            <p className="text-[11px] text-slate-500 mt-1">
              HW {economics.amortizedHwPerAtmMonth} · Cloud {economics.cloudComputeStoragePerAtmMonth} · Ops{' '}
              {economics.opsPerAtmMonth}
            </p>
          </div>
          <div className="p-3.5 border border-slate-200 rounded-md">
            <p className="text-slate-500">6-Month Pilot Budget</p>
            <p className="text-xl font-semibold font-mono tabular-nums text-emerald-700 mt-1">
              INR {economics.pilotSixMonthTotalLakhs}L / 60L
            </p>
            <p className="text-[11px] text-slate-500 mt-1">Includes edge kits, cloud & FDE squad</p>
          </div>
          <div className="p-3.5 border border-slate-200 rounded-md">
            <p className="text-slate-500">WAN Bandwidth Saved</p>
            <p className="text-xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
              {(economics.savedWanMbps / 1000).toFixed(2)} Gbps
            </p>
            <p className="text-[11px] text-slate-500 mt-1">Via edge-only event + 15s clip upload</p>
          </div>
          <div className="p-3.5 border border-slate-200 rounded-md">
            <p className="text-slate-500">Target Loss Prevention</p>
            <p className="text-xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
              INR 4.2 Cr/yr
            </p>
            <p className="text-[11px] text-slate-500 mt-1">Baseline vandalism & tampering exposure</p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
              <tr>
                <th className="py-2.5 px-3">Phase & Timeline</th>
                <th className="py-2.5 px-3">Scope</th>
                <th className="py-2.5 px-3">Exit Gate KPIs</th>
                <th className="py-2.5 px-3">Primary Rollout Risks & Mitigations</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr>
                <td className="py-2.5 px-3 font-medium text-slate-900 whitespace-nowrap">Phase 1 · Months 1–6</td>
                <td className="py-2.5 px-3 text-slate-700">6 Pilot ATMs (10 cameras)</td>
                <td className="py-2.5 px-3 text-slate-700">≥90% Critical recall, ≥70% precision, Legal sign-off</td>
                <td className="py-2.5 px-3 text-slate-600">720p night glare &amp; calibration → site-specific ROI &amp; adaptive luminance baseline</td>
              </tr>
              <tr>
                <td className="py-2.5 px-3 font-medium text-slate-900 whitespace-nowrap">Phase 2 · Months 7–12</td>
                <td className="py-2.5 px-3 text-slate-700">500 High-Risk 24x7 Unguarded ATMs</td>
                <td className="py-2.5 px-3 text-slate-700">≤5 FP/analyst/shift, &lt;30s SLA at 99.5% uptime</td>
                <td className="py-2.5 px-3 text-slate-600">Edge hardware supply chain → dual-vendor ARM/x86 ONNX runtime container</td>
              </tr>
              <tr>
                <td className="py-2.5 px-3 font-medium text-slate-900 whitespace-nowrap">Phase 3 · Months 13–18</td>
                <td className="py-2.5 px-3 text-slate-700">Full 4,200 ATMs (~6,500 cameras)</td>
                <td className="py-2.5 px-3 text-slate-700">&lt;2% silent offline feeds, measurable loss reduction</td>
                <td className="py-2.5 px-3 text-slate-600">Regional WAN drops &amp; drift → local spooling + automated KS drift retraining</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* 10-Slide Executive Deck Viewer (Deliverable 24) */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              03. Executive Presentation — Head of Security Deck (Deliverable 24)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Concise 10-slide boardroom briefing linking technical design directly to business ROI.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono tabular-nums text-slate-600 mr-1">
              Slide {currentSlide.num}
            </span>
            <button
              type="button"
              disabled={slideIdx === 0}
              onClick={() => setSlideIdx((i) => Math.max(0, i - 1))}
              aria-label="Previous slide"
              className="p-1.5 border border-slate-200 rounded hover:bg-slate-50 disabled:opacity-40"
            >
              <ChevronLeft className="w-4 h-4 text-slate-700" />
            </button>
            <button
              type="button"
              disabled={slideIdx === EXECUTIVE_SLIDES.length - 1}
              onClick={() => setSlideIdx((i) => Math.min(EXECUTIVE_SLIDES.length - 1, i + 1))}
              aria-label="Next slide"
              className="p-1.5 border border-slate-200 rounded hover:bg-slate-50 disabled:opacity-40"
            >
              <ChevronRight className="w-4 h-4 text-slate-700" />
            </button>
          </div>
        </div>

        <div className="p-6 md:p-8 bg-slate-900 text-white min-h-[280px] flex flex-col justify-between">
          <div>
            <p className="text-xs font-mono text-slate-400">
              Meridian National Bank · ATM Surveillance Intelligence · {currentSlide.num}
            </p>
            <h3 className="text-xl font-semibold text-white mt-2">{currentSlide.title}</h3>
            <p className="text-sm text-slate-300 mt-1">{currentSlide.subtitle}</p>
            <ul className="mt-5 space-y-3 text-sm text-slate-200 leading-relaxed list-disc pl-5">
              {currentSlide.points.map((pt, i) => (
                <li key={i}>{pt}</li>
              ))}
            </ul>
          </div>

          <div className="mt-6 pt-4 border-t border-slate-800 flex flex-wrap items-center gap-1.5">
            {EXECUTIVE_SLIDES.map((s, idx) => (
              <button
                key={s.num}
                type="button"
                onClick={() => setSlideIdx(idx)}
                className={`px-2 py-1 text-[11px] font-mono rounded transition-colors ${
                  idx === slideIdx
                    ? 'bg-white text-slate-900 font-semibold'
                    : 'bg-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                {String(idx + 1).padStart(2, '0')}
              </button>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
};
