import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { runLangGraphIncidentTriage } from './src/lib/langgraphTriageAgent.ts';
import {
  buildCorrelatedIncidents,
  computeAnalyticsSummary,
  DEFAULT_THRESHOLDS,
  scoreSurveillanceEvent,
} from './src/lib/scoringEngine.ts';
import type {
  AgentTriageResult,
  AtmConfig,
  AuditLogEntry,
  CameraHealthTicket,
  CameraStatus,
  DataDictionaryRow,
  EventType,
  HardwareCameraMapping,
  IncidentRecord,
  OperatorDecision,
  PythonArtifact,
  RawSurveillanceEvent,
  SeverityLevel,
  ThresholdConfig,
} from './src/types/surveillance.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const VALID_EVENT_TYPES = new Set<EventType>([
  'normal_transaction',
  'loitering',
  'crowd_gathering',
  'possible_fall_distress',
  'vandalism_attempt',
  'after_hours_presence',
  'camera_obstruction',
  'unattended_object',
  'tailgating_candidate',
  'camera_health_issue',
]);

const VALID_CAMERA_STATUS = new Set<CameraStatus>([
  'online',
  'degraded_fps',
  'offline',
  'high_latency',
  'lens_blur',
]);

const VALID_DECISIONS = new Set<OperatorDecision>([
  'confirmed_incident',
  'false_positive',
  'escalated',
]);

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function loadAtmConfig(): AtmConfig[] {
  const csvPath = path.resolve(
    __dirname,
    'public/assets/aistudio/atm_configuration_e124895b.csv'
  );
  const raw = fs.readFileSync(csvPath, 'utf-8').replace(/^\uFEFF/, '');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const rows: AtmConfig[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    if (cols.length < 9) continue;
    rows.push({
      atm_id: cols[0],
      city: cols[1],
      locality: cols[2],
      location_type: cols[3],
      operating_hours: cols[4],
      risk_tier: cols[5] as AtmConfig['risk_tier'],
      camera_count: Number(cols[6]),
      camera_resolution: cols[7],
      guard_on_site_flag: Number(cols[8]),
    });
  }
  return rows;
}

function loadRawEvents(): RawSurveillanceEvent[] {
  const csvPath = path.resolve(
    __dirname,
    'public/assets/aistudio/atm_surveillance_events_2e4570d6.csv'
  );
  const raw = fs.readFileSync(csvPath, 'utf-8').replace(/^\uFEFF/, '');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const rows: RawSurveillanceEvent[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    if (cols.length < 14) continue;
    rows.push({
      event_id: cols[0],
      timestamp: cols[1],
      atm_id: cols[2],
      camera_id: cols[3],
      event_type: cols[4] as EventType,
      duration_sec: Number(cols[5]),
      people_count: Number(cols[6]),
      model_confidence: Number(cols[7]),
      frame_brightness: Number(cols[8]),
      motion_score: Number(cols[9]),
      camera_status: cols[10] as CameraStatus,
      severity_ground_truth: cols[11] as SeverityLevel,
      alert_raised: Number(cols[12]),
      operator_decision: cols[13] as OperatorDecision,
      response_time_sec: cols[14] && cols[14].length > 0 ? Number(cols[14]) : null,
    });
  }
  return rows;
}

function loadDataDictionary(): DataDictionaryRow[] {
  const csvPath = path.resolve(
    __dirname,
    'public/assets/aistudio/data_dictionary_c4102ed0.csv'
  );
  const raw = fs.readFileSync(csvPath, 'utf-8').replace(/^\uFEFF/, '');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const rows: DataDictionaryRow[] = [];
  let currentTable: DataDictionaryRow['table'] = 'atm_surveillance_events';
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('#')) {
      if (line.includes('atm_configuration')) {
        currentTable = 'atm_configuration';
      }
      continue;
    }
    const cols = parseCsvLine(line);
    if (cols.length < 3) continue;
    rows.push({
      table: currentTable,
      column: cols[0],
      type: cols[1],
      description: cols[2],
    });
  }
  return rows;
}

// Application Runtime Store (seeded directly from attached Meridian National Bank CSVs)
const atms: AtmConfig[] = loadAtmConfig();
const atmMap = new Map<string, AtmConfig>(atms.map((a) => [a.atm_id, a]));
const dataDictionary: DataDictionaryRow[] = loadDataDictionary();
let rawEvents: RawSurveillanceEvent[] = loadRawEvents();
let thresholds: ThresholdConfig[] = DEFAULT_THRESHOLDS.map((t) => ({ ...t }));
let incidents: IncidentRecord[] = [];
let cameraTickets: CameraHealthTicket[] = [];
const hardwareMappings = new Map<string, HardwareCameraMapping>();
const auditLogs: AuditLogEntry[] = [];

const VALID_JPEG_DATA_URL = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;

function appendAudit(
  actor: string,
  role: AuditLogEntry['role'],
  action: string,
  targetId: string,
  details: string,
  timestampOverride?: string
): AuditLogEntry {
  const prevHash =
    auditLogs.length > 0 ? auditLogs[0].entry_hash : '0'.repeat(64);
  const timestamp = timestampOverride ?? new Date().toISOString().replace('T', ' ').slice(0, 19);
  const auditId = `AUD-${String(auditLogs.length + 1).padStart(5, '0')}`;
  const payload = `${auditId}|${timestamp}|${actor}|${action}|${targetId}|${details}|${prevHash}`;
  const entryHash = crypto.createHash('sha256').update(payload).digest('hex');

  const entry: AuditLogEntry = {
    audit_id: auditId,
    timestamp,
    actor,
    role,
    action,
    target_id: targetId,
    details,
    prev_hash: prevHash,
    entry_hash: entryHash,
  };
  auditLogs.unshift(entry);
  return entry;
}

function rebuildDerivedState() {
  const scored = rawEvents.map((ev) => {
    const atm = atmMap.get(ev.atm_id) ?? atms[0];
    return scoreSurveillanceEvent(ev, atm, thresholds);
  });

  // Preserve operator reasons/status & LangGraph analyses from prior live actions
  const prevByPrimary = new Map(incidents.map((i) => [i.primary_event_id, i]));
  incidents = buildCorrelatedIncidents(scored).map((inc) => {
    const prev = prevByPrimary.get(inc.primary_event_id);
    if (prev) {
      return {
        ...inc,
        status: prev.operator_reason ? prev.status : inc.status,
        operator_decision: prev.operator_reason ? prev.operator_decision : inc.operator_decision,
        operator_reason: prev.operator_reason || inc.operator_reason,
        operator_name: prev.operator_reason ? prev.operator_name : inc.operator_name,
        response_time_sec: prev.operator_reason ? prev.response_time_sec : inc.response_time_sec,
        agent_analysis: prev.agent_analysis,
      };
    }
    return inc;
  });

  // FR-7: Auto-generate IT/Network tickets for offline or obstructed cameras > 10 minutes (600s)
  const prevTickets = new Map(cameraTickets.map((t) => [t.source_event_id, t]));
  cameraTickets = scored
    .filter(
      (ev) =>
        (ev.event_type === 'camera_health_issue' || ev.event_type === 'camera_obstruction') &&
        ev.duration_sec > 600
    )
    .map((ev, idx) => {
      const existing = prevTickets.get(ev.event_id);
      if (existing) return existing;
      const issueLabel =
        ev.event_type === 'camera_obstruction'
          ? 'Lens Obstruction (>10m)'
          : `Camera ${ev.camera_status.replace('_', ' ')} (>10m)`;
      return {
        ticket_id: `TKT-${String(idx + 1).padStart(4, '0')}`,
        atm_id: ev.atm_id,
        camera_id: ev.camera_id,
        city: ev.atm.city,
        locality: ev.atm.locality,
        issue_type: issueLabel,
        duration_sec: ev.duration_sec,
        detected_at: ev.timestamp,
        priority: ev.event_type === 'camera_obstruction' || ev.camera_status === 'offline' ? 'P1' : 'P2',
        status: ev.operator_decision === 'confirmed_incident' ? 'acknowledged' : 'open',
        sla_breached: ev.duration_sec > 1800,
        source_event_id: ev.event_id,
      };
    });
}

// Initial hydration + seed tamper-evident audit ledger
rebuildDerivedState();
appendAudit(
  'Meridian Ingestion Engine',
  'System',
  'DATASET_HYDRATED',
  'PILOT-6-ATMS',
  `Loaded ${rawEvents.length} surveillance events across ${atms.length} ATMs; generated ${incidents.length} deduplicated incidents and ${cameraTickets.length} FR-7 health tickets.`,
  '2026-12-01 00:00:05'
);
appendAudit(
  'Priya Nair',
  'Security Lead',
  'THRESHOLD_POLICY_APPROVED',
  'POLICY-V1',
  'Approved calibrated per-scenario thresholds (possible_fall_distress >=0.48, camera_obstruction >=4m + optical corroboration).',
  '2026-12-01 08:30:00'
);
appendAudit(
  'Rohan Deshmukh',
  'Analyst',
  'INCIDENT_VERIFIED',
  'EVT-0006',
  'Confirmed possible_fall_distress at ATM-KOL-001 (Park Street); notified branch manager and medical responder within 91s.',
  '2026-12-01 09:15:22'
);

const PYTHON_ARTIFACT_MANIFEST: Array<Omit<PythonArtifact, 'content'>> = [
  {
    id: 'fastapi-main',
    filename: 'main.py',
    relativePath: 'python_suite/backend/main.py',
    language: 'python',
    category: 'Backend API',
    summary: 'Production FastAPI service with event ingestion (FR-1), severity scoring (FR-2), 30s alert SLA (FR-3), multi-camera deduplication (FR-4), operator decisions (FR-6), FR-7 camera ticketing, and SHA-256 audit logging (FR-9).',
  },
  {
    id: 'sqlalchemy-models',
    filename: 'models.py',
    relativePath: 'python_suite/backend/models.py',
    language: 'python',
    category: 'Backend API',
    summary: 'PostgreSQL SQLAlchemy 2.0 ORM schema covering ATM fleet config, surveillance events, correlated incidents, operator decisions, threshold policies, health tickets, and signed audit logs.',
  },
  {
    id: 'scoring-engine',
    filename: 'scoring.py',
    relativePath: 'python_suite/backend/scoring.py',
    language: 'python',
    category: 'Backend API',
    summary: 'Explainable rule-based severity scoring engine, operating-hours cross-check, physical signal corroboration, and weekly threshold feedback tuner (FR-10).',
  },
  {
    id: 'langgraph-agent',
    filename: 'langgraph_agent.py',
    relativePath: 'python_suite/backend/langgraph_agent.py',
    language: 'python',
    category: 'Backend API',
    summary: 'Production Python LangGraph StateGraph AI triage agent with Gemini multimodal snapshot inspection, policy audit guardrail, and conditional routing to Confirm / Escalate / Dismiss FP.',
  },
  {
    id: 'cv-edge-detector',
    filename: 'edge_detector.py',
    relativePath: 'python_suite/cv_pipeline/edge_detector.py',
    language: 'python',
    category: 'Computer Vision',
    summary: 'Phase 2 Edge Computer Vision pipeline using YOLOv8 + ByteTrack + OpenCV for Loitering dwell time, Camera Obstruction (luminance + Laplacian blur + SSIM scene change), Fall posture aspect-ratio, and privacy face-blurring.',
  },
  {
    id: 'phase1-eda-script',
    filename: 'phase1_eda_scoring.py',
    relativePath: 'python_suite/analytics/phase1_eda_scoring.py',
    language: 'python',
    category: 'Analytics & ML',
    summary: 'Complete Phase 1 Python analysis script: dataset profiling, ATM join, after-hours audit, alert precision/FPR, per-class Precision/Recall/F1, threshold optimization, and brightness drift KS-test simulation.',
  },
  {
    id: 'docker-compose',
    filename: 'docker-compose.yml',
    relativePath: 'python_suite/docker-compose.yml',
    language: 'yaml',
    category: 'Deployment',
    summary: 'Multi-container production topology: FastAPI API, PostgreSQL 16, MQTT/Redpanda broker, MinIO S3 evidence store, Prometheus, and Grafana.',
  },
  {
    id: 'dockerfile',
    filename: 'Dockerfile',
    relativePath: 'python_suite/Dockerfile',
    language: 'dockerfile',
    category: 'Deployment',
    summary: 'Hardened non-root Python 3.11 slim container for Meridian Sentinel FastAPI backend.',
  },
  {
    id: 'requirements',
    filename: 'requirements.txt',
    relativePath: 'python_suite/requirements.txt',
    language: 'text',
    category: 'Deployment',
    summary: 'Pinned Python dependencies for FastAPI, SQLAlchemy, Ultralytics YOLOv8, OpenCV, Scikit-Learn, SciPy, and Prometheus metrics.',
  },
];

function loadPythonArtifacts(): PythonArtifact[] {
  const baseDir = path.resolve(__dirname, 'python_suite');
  return PYTHON_ARTIFACT_MANIFEST.map((item) => {
    const resolved = path.resolve(__dirname, item.relativePath);
    // Strict path confinement check
    if (!resolved.startsWith(baseDir + path.sep) || !fs.existsSync(resolved)) {
      return { ...item, content: '# File pending generation' };
    }
    return {
      ...item,
      content: fs.readFileSync(resolved, 'utf-8'),
    };
  });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Health probe
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'meridian-sentinel-api',
      events_loaded: rawEvents.length,
      incidents_active: incidents.filter((i) => i.status === 'open').length,
    });
  });

  // Fleet configuration + data dictionary
  app.get('/api/atms', (_req, res) => {
    res.json({ atms, data_dictionary: dataDictionary });
  });

  // Scored raw events + Phase 1 analytics
  app.get('/api/analytics', (_req, res) => {
    const scored = rawEvents.map((ev) =>
      scoreSurveillanceEvent(ev, atmMap.get(ev.atm_id) ?? atms[0], thresholds)
    );
    const analytics = computeAnalyticsSummary(scored, atms);
    res.json({ analytics, scored_events: scored, thresholds });
  });

  // Prioritised Incident Queue (FR-8)
  app.get('/api/incidents', (req, res) => {
    const { atm_id, city, event_type, severity, status } = req.query;
    let list = [...incidents];
    if (typeof atm_id === 'string' && atm_id !== 'all') {
      list = list.filter((i) => i.atm_id === atm_id);
    }
    if (typeof city === 'string' && city !== 'all') {
      list = list.filter((i) => i.city === city);
    }
    if (typeof event_type === 'string' && event_type !== 'all') {
      list = list.filter((i) => i.event_type === event_type);
    }
    if (typeof severity === 'string' && severity !== 'all') {
      list = list.filter((i) => i.predicted_severity === severity);
    }
    if (typeof status === 'string' && status !== 'all') {
      list = list.filter((i) => i.status === status);
    }
    res.json({ incidents: list, total: incidents.length });
  });

  // Ingest New Edge Event (FR-1, FR-2, FR-3, FR-4, FR-7 + Optional Real-Time LangGraph Triage)
  app.post('/api/events/ingest', async (req, res) => {
    const body = req.body ?? {};
    const atmId = typeof body.atm_id === 'string' ? body.atm_id.trim() : '';
    const atm = atmMap.get(atmId);
    if (!atm) {
      res.status(400).json({ error: 'Unknown atm_id. Select one of the configured ATMs.' });
      return;
    }

    const eventType = body.event_type as EventType;
    if (!VALID_EVENT_TYPES.has(eventType)) {
      res.status(400).json({ error: 'Invalid event_type.' });
      return;
    }

    const cameraStatus = (body.camera_status ?? 'online') as CameraStatus;
    if (!VALID_CAMERA_STATUS.has(cameraStatus)) {
      res.status(400).json({ error: 'Invalid camera_status.' });
      return;
    }

    const durationSec = Math.max(1, Math.min(86400, Number(body.duration_sec) || 60));
    const peopleCount = Math.max(0, Math.min(50, Math.round(Number(body.people_count) || 0)));
    const modelConfidence = Math.max(0.05, Math.min(1, Number(body.model_confidence) || 0.8));
    const frameBrightness = Math.max(0, Math.min(1, Number(body.frame_brightness) || 0.6));
    const motionScore = Math.max(0, Math.min(1, Number(body.motion_score) || 0.35));
    const cameraNum = Math.max(1, Math.min(atm.camera_count, Math.round(Number(body.camera_index) || 1)));
    const cameraId = `${atm.atm_id}-C${cameraNum}`;

    const timestamp =
      typeof body.timestamp === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(body.timestamp)
        ? body.timestamp
        : new Date().toISOString().replace('T', ' ').slice(0, 19);

    const nextNum = rawEvents.length + 1;
    const eventId = `EVT-${String(nextNum).padStart(4, '0')}`;

    const preliminary = scoreSurveillanceEvent(
      {
        event_id: eventId,
        timestamp,
        atm_id: atm.atm_id,
        camera_id: cameraId,
        event_type: eventType,
        duration_sec: durationSec,
        people_count: peopleCount,
        model_confidence: modelConfidence,
        frame_brightness: frameBrightness,
        motion_score: motionScore,
        camera_status: cameraStatus,
        severity_ground_truth: 'None',
        alert_raised: 0,
        operator_decision: 'not_reviewed',
        response_time_sec: null,
      },
      atm,
      thresholds
    );

    const evidenceImageData =
      typeof body.evidence_image_data === 'string' &&
      body.evidence_image_data.length <= 350000 &&
      VALID_JPEG_DATA_URL.test(body.evidence_image_data)
        ? body.evidence_image_data
        : undefined;

    const sourceDeviceLabel =
      typeof body.source_device_label === 'string' && body.source_device_label.trim().length > 0
        ? body.source_device_label.trim().slice(0, 120)
        : undefined;

    const newEvent: RawSurveillanceEvent = {
      event_id: eventId,
      timestamp,
      atm_id: atm.atm_id,
      camera_id: cameraId,
      event_type: eventType,
      duration_sec: durationSec,
      people_count: peopleCount,
      model_confidence: modelConfidence,
      frame_brightness: frameBrightness,
      motion_score: motionScore,
      camera_status: cameraStatus,
      severity_ground_truth: preliminary.predicted_severity,
      alert_raised: preliminary.recommended_alert ? 1 : 0,
      operator_decision: 'not_reviewed',
      response_time_sec: null,
      evidence_image_data: evidenceImageData,
      source_device_label: sourceDeviceLabel,
    };

    rawEvents = [...rawEvents, newEvent];
    rebuildDerivedState();

    const matchedIncident = incidents.find((i) => i.correlated_event_ids.includes(eventId));

    appendAudit(
      sourceDeviceLabel ? `Hardware Camera (${sourceDeviceLabel})` : 'Edge Inference Node',
      'Edge Pipeline',
      preliminary.recommended_alert ? 'ALERT_RAISED' : 'EVENT_INGESTED',
      eventId,
      `${eventType} at ${atm.atm_id} (${cameraId}) scored ${preliminary.priority_score}/100 [${preliminary.predicted_severity}]${
        evidenceImageData ? ' with redacted live frame snapshot' : ''
      }${
        matchedIncident && matchedIncident.suppressed_duplicates > 0
          ? ` — deduplicated into ${matchedIncident.incident_id}`
          : ''
      }.`
    );

    // Optional real-time LangGraph Agent triage immediately after hardware capture ingestion
    let agentResult: AgentTriageResult | null = null;
    let agentError: string | null = null;
    const autoTriageMode =
      body.auto_triage_mode === 'auto_execute' || body.auto_triage_mode === 'recommend_only'
        ? body.auto_triage_mode
        : null;

    if (autoTriageMode && matchedIncident) {
      const supervisingOperator =
        typeof body.operator_name === 'string' && body.operator_name.trim().length > 0
          ? body.operator_name.trim().slice(0, 80)
          : 'Ananya Verma (CMD Shift-A)';
      try {
        agentResult = await executeLangGraphForIncident(
          matchedIncident,
          autoTriageMode,
          supervisingOperator
        );
      } catch (err) {
        agentError = err instanceof Error ? err.message : 'LangGraph auto-triage failed';
      }
    }

    res.status(201).json({
      event: newEvent,
      scored: preliminary,
      incident: matchedIncident ?? null,
      agent_analysis: agentResult,
      agent_error: agentError,
    });
  });

  // Helper to execute LangGraph Agent on an Incident and commit/log with Audit + Operator attribution
  async function executeLangGraphForIncident(
    inc: IncidentRecord,
    mode: 'recommend_only' | 'auto_execute',
    supervisingOperator: string
  ): Promise<AgentTriageResult> {
    const atm = atmMap.get(inc.atm_id) ?? atms[0];
    const scoredAll = rawEvents.map((ev) =>
      scoreSurveillanceEvent(ev, atmMap.get(ev.atm_id) ?? atms[0], thresholds)
    );
    const analyticsSnapshot = computeAnalyticsSummary(scoredAll, atms);
    const qualityRow = analyticsSnapshot.alert_quality.find(
      (q) => q.event_type === inc.event_type
    );

    return runLangGraphIncidentTriage({
      incident: inc,
      atm,
      calibration: {
        scenarioFpr: qualityRow?.fpr ?? null,
        scenarioConfirmed: qualityRow?.confirmed ?? 0,
        scenarioTotalAlerts: qualityRow?.alerts_raised ?? 0,
      },
      mode,
      supervisingOperator,
      onCommitOrLog: ({ decision, reason, commitDecision, analysis }) => {
        inc.agent_analysis = analysis;

        if (commitDecision) {
          const responseSec = Math.max(8, inc.detection_latency_sec + 6);
          inc.operator_decision = decision;
          inc.operator_reason = reason;
          inc.operator_name = `LangGraph AI + ${supervisingOperator}`;
          inc.response_time_sec = responseSec;
          inc.status =
            decision === 'confirmed_incident'
              ? 'confirmed'
              : decision === 'false_positive'
              ? 'dismissed'
              : 'escalated';

          for (const evId of inc.correlated_event_ids) {
            const ev = rawEvents.find((r) => r.event_id === evId);
            if (ev) {
              ev.operator_decision = decision;
              ev.alert_raised = 1;
              ev.response_time_sec = responseSec;
            }
          }

          appendAudit(
            `LangGraph AI (Supervised: ${supervisingOperator})`,
            'Analyst',
            `LANGGRAPH_${decision.toUpperCase()}`,
            inc.incident_id,
            `[${analysis.run_id}] ${inc.event_type} at ${inc.atm_id} -> ${decision} (${(
              analysis.agent_confidence * 100
            ).toFixed(0)}% conf). Responder: ${analysis.recommended_responder}. Justification: ${analysis.audit_justification}`
          );
        } else {
          appendAudit(
            `LangGraph AI (Review: ${supervisingOperator})`,
            'System',
            'LANGGRAPH_TRIAGE_RECOMMENDED',
            inc.incident_id,
            `[${analysis.run_id}] Proposed ${decision} (${(
              analysis.agent_confidence * 100
            ).toFixed(0)}% conf) — awaiting operator sign-off. ${analysis.audit_justification}`
          );
        }
      },
    });
  }

  // Real-Time LangGraph Agent Triage for Single Incident
  app.post('/api/agent/triage/:incidentId', async (req, res) => {
    const { incidentId } = req.params;
    const inc = incidents.find((i) => i.incident_id === incidentId);
    if (!inc) {
      res.status(404).json({ error: 'Incident not found.' });
      return;
    }

    const mode = req.body?.mode === 'auto_execute' ? 'auto_execute' : 'recommend_only';
    const supervisingOperator =
      typeof req.body?.operator_name === 'string' && req.body.operator_name.trim().length > 0
        ? req.body.operator_name.trim().slice(0, 80)
        : 'Ananya Verma (CMD Shift-A)';

    try {
      const analysis = await executeLangGraphForIncident(inc, mode, supervisingOperator);
      res.json({ incident: inc, analysis });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'LangGraph triage failed';
      res.status(502).json({ error: message });
    }
  });

  // Real-Time LangGraph Agent Queue Sweep (analyzes Open or Specified Incidents)
  app.post('/api/agent/triage-queue', async (req, res) => {
    const mode = req.body?.mode === 'auto_execute' ? 'auto_execute' : 'recommend_only';
    const scope =
      req.body?.scope === 'top_priority' || req.body?.scope === 'captured'
        ? req.body.scope
        : 'open';
    const supervisingOperator =
      typeof req.body?.operator_name === 'string' && req.body.operator_name.trim().length > 0
        ? req.body.operator_name.trim().slice(0, 80)
        : 'Ananya Verma (CMD Shift-A)';
    const maxBatch = Math.max(1, Math.min(12, Math.round(Number(req.body?.limit) || 8)));

    let targets: IncidentRecord[] = [];
    if (scope === 'captured') {
      targets = incidents.filter((i) => Boolean(i.evidence_image_data)).slice(0, maxBatch);
    } else if (scope === 'top_priority') {
      targets = incidents.filter((i) => !i.agent_analysis).slice(0, maxBatch);
    } else {
      targets = incidents.filter((i) => i.status === 'open').slice(0, maxBatch);
      if (targets.length === 0) {
        targets = incidents.filter((i) => !i.agent_analysis).slice(0, Math.min(5, maxBatch));
      }
    }

    if (targets.length === 0) {
      res.json({ analyzed: [], total_analyzed: 0, message: 'All eligible incidents have already been analyzed by LangGraph.' });
      return;
    }

    const results: Array<{
      incident_id: string;
      status: string;
      proposed_decision: string;
      decision_committed: boolean;
      agent_confidence: number;
      recommended_responder: string;
    }> = [];

    try {
      for (const inc of targets) {
        const analysis = await executeLangGraphForIncident(inc, mode, supervisingOperator);
        results.push({
          incident_id: inc.incident_id,
          status: inc.status,
          proposed_decision: analysis.proposed_decision,
          decision_committed: analysis.decision_committed,
          agent_confidence: analysis.agent_confidence,
          recommended_responder: analysis.recommended_responder,
        });
      }
      res.json({
        analyzed: results,
        total_analyzed: results.length,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'LangGraph queue sweep encountered an error';
      res.status(502).json({
        error: message,
        analyzed: results,
        total_analyzed: results.length,
      });
    }
  });

  // Operator Decision on Incident (FR-6, FR-9)
  app.post('/api/incidents/:incidentId/decision', (req, res) => {
    const { incidentId } = req.params;
    const body = req.body ?? {};
    const decision = body.decision as OperatorDecision;
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 400) : '';
    const operatorName =
      typeof body.operator_name === 'string' && body.operator_name.trim().length > 0
        ? body.operator_name.trim().slice(0, 80)
        : 'Ananya Verma (CMD Desk)';

    if (!VALID_DECISIONS.has(decision)) {
      res.status(400).json({ error: 'Invalid decision. Must be confirmed_incident, false_positive, or escalated.' });
      return;
    }
    if (reason.length < 4) {
      res.status(400).json({ error: 'Please provide a brief audit reason (minimum 4 characters).' });
      return;
    }

    const inc = incidents.find((i) => i.incident_id === incidentId);
    if (!inc) {
      res.status(404).json({ error: 'Incident not found.' });
      return;
    }

    const responseSec = Math.max(12, Math.round(body.response_time_sec ?? 48));
    inc.operator_decision = decision;
    inc.operator_reason = reason;
    inc.operator_name = operatorName;
    inc.response_time_sec = responseSec;
    inc.status =
      decision === 'confirmed_incident'
        ? 'confirmed'
        : decision === 'false_positive'
        ? 'dismissed'
        : 'escalated';

    // Sync underlying raw events for FR-10 feedback metrics
    for (const evId of inc.correlated_event_ids) {
      const ev = rawEvents.find((r) => r.event_id === evId);
      if (ev) {
        ev.operator_decision = decision;
        ev.alert_raised = 1;
        ev.response_time_sec = responseSec;
      }
    }

    appendAudit(
      operatorName,
      'Analyst',
      `DECISION_${decision.toUpperCase()}`,
      inc.incident_id,
      `Marked ${inc.event_type} at ${inc.atm_id} as ${decision}. Reason: ${reason}`
    );

    res.json({ incident: inc });
  });

  // Update Threshold Policy (FR-10)
  app.put('/api/thresholds', (req, res) => {
    const incoming = req.body?.thresholds;
    const actor =
      typeof req.body?.actor === 'string' && req.body.actor.trim().length > 0
        ? req.body.actor.trim().slice(0, 80)
        : 'Priya Nair (Head of Security)';

    if (!Array.isArray(incoming) || incoming.length === 0) {
      res.status(400).json({ error: 'Thresholds array is required.' });
      return;
    }

    const updated: ThresholdConfig[] = thresholds.map((curr) => {
      const next = incoming.find((item: Partial<ThresholdConfig>) => item.event_type === curr.event_type);
      if (!next) return curr;
      return {
        ...curr,
        min_confidence: Math.max(0.3, Math.min(0.99, Number(next.min_confidence) || curr.min_confidence)),
        min_duration_sec: Math.max(0, Math.min(7200, Math.round(Number(next.min_duration_sec) ?? curr.min_duration_sec))),
        require_physical_corroboration:
          typeof next.require_physical_corroboration === 'boolean'
            ? next.require_physical_corroboration
            : curr.require_physical_corroboration,
      };
    });

    thresholds = updated;
    rebuildDerivedState();

    appendAudit(
      actor,
      'Security Lead',
      'THRESHOLDS_UPDATED',
      'POLICY-LIVE',
      'Updated per-scenario alert confidence/duration gates and recomputed incident scoring.'
    );

    const scored = rawEvents.map((ev) =>
      scoreSurveillanceEvent(ev, atmMap.get(ev.atm_id) ?? atms[0], thresholds)
    );
    res.json({
      thresholds,
      analytics: computeAnalyticsSummary(scored, atms),
      incidents,
    });
  });

  // Weekly Operator Feedback Auto-Tuner (Stretch Goal + FR-10)
  app.post('/api/thresholds/auto-tune', (_req, res) => {
    const scored = rawEvents.map((ev) =>
      scoreSurveillanceEvent(ev, atmMap.get(ev.atm_id) ?? atms[0], thresholds)
    );
    const summary = computeAnalyticsSummary(scored, atms);
    const changes: string[] = [];

    thresholds = thresholds.map((t) => {
      if (t.event_type === 'normal_transaction') return t;
      const row = summary.alert_quality.find((q) => q.event_type === t.event_type);
      if (!row || row.fpr === null) return t;
      if (row.fpr > 0.25 && t.min_confidence < 0.85) {
        const nextConf = Number(Math.min(0.85, t.min_confidence + 0.04).toFixed(2));
        changes.push(`${t.event_type}: conf ${t.min_confidence} -> ${nextConf} (FPR ${(row.fpr * 100).toFixed(0)}%)`);
        return { ...t, min_confidence: nextConf };
      }
      if (t.event_type === 'possible_fall_distress' && row.not_reviewed > 0 && t.min_confidence > 0.48) {
        const nextConf = Number(Math.max(0.48, t.min_confidence - 0.03).toFixed(2));
        changes.push(`${t.event_type}: conf ${t.min_confidence} -> ${nextConf} (boost Critical recall)`);
        return { ...t, min_confidence: nextConf };
      }
      return t;
    });

    rebuildDerivedState();

    appendAudit(
      'Weekly Feedback Scheduler',
      'System',
      'WEEKLY_THRESHOLD_TUNE',
      'FR-10-LOOP',
      changes.length > 0
        ? `Adjusted thresholds from operator feedback: ${changes.join('; ')}`
        : 'Reviewed operator feedback: all scenarios within target precision/recall envelope.'
    );

    const rescored = rawEvents.map((ev) =>
      scoreSurveillanceEvent(ev, atmMap.get(ev.atm_id) ?? atms[0], thresholds)
    );

    res.json({
      changes,
      thresholds,
      analytics: computeAnalyticsSummary(rescored, atms),
    });
  });

  // FR-7 Camera Health Tickets + Hardware Camera Mappings
  app.get('/api/camera-health', (_req, res) => {
    res.json({
      atms,
      tickets: cameraTickets,
      hardware_mappings: Array.from(hardwareMappings.values()),
    });
  });

  app.post('/api/camera-mappings', (req, res) => {
    const body = req.body ?? {};
    const atmId = typeof body.atm_id === 'string' ? body.atm_id.trim() : '';
    const atm = atmMap.get(atmId);
    if (!atm) {
      res.status(400).json({ error: 'Invalid atm_id for hardware camera mapping.' });
      return;
    }
    const cameraIndex = Math.max(1, Math.min(atm.camera_count, Math.round(Number(body.camera_index) || 1)));
    const cameraId = `${atm.atm_id}-C${cameraIndex}`;
    const deviceId = typeof body.device_id === 'string' ? body.device_id.trim().slice(0, 128) : 'default-camera';
    const deviceLabel =
      typeof body.device_label === 'string' && body.device_label.trim().length > 0
        ? body.device_label.trim().slice(0, 120)
        : 'Local Hardware Camera';
    const resolution =
      typeof body.resolution === 'string' && body.resolution.trim().length > 0
        ? body.resolution.trim().slice(0, 32)
        : '1280x720';
    const active = body.active !== false;

    const mapping: HardwareCameraMapping = {
      camera_id: cameraId,
      atm_id: atm.atm_id,
      device_id: deviceId,
      device_label: deviceLabel,
      resolution,
      mapped_at: new Date().toISOString().replace('T', ' ').slice(0, 19),
      active,
    };

    if (active) {
      hardwareMappings.set(cameraId, mapping);
      appendAudit(
        'Edge CV Console',
        'Analyst',
        'HARDWARE_CAMERA_MAPPED',
        cameraId,
        `Bound physical hardware camera "${deviceLabel}" (${resolution}) to ${cameraId} (${atm.city} · ${atm.locality}).`
      );
    } else {
      hardwareMappings.delete(cameraId);
      appendAudit(
        'Edge CV Console',
        'Analyst',
        'HARDWARE_CAMERA_UNMAPPED',
        cameraId,
        `Released physical hardware camera "${deviceLabel}" from ${cameraId}.`
      );
    }

    res.json({
      mapping,
      hardware_mappings: Array.from(hardwareMappings.values()),
    });
  });

  app.post('/api/camera-health/:ticketId/status', (req, res) => {
    const { ticketId } = req.params;
    const status = req.body?.status;
    if (status !== 'open' && status !== 'acknowledged' && status !== 'resolved') {
      res.status(400).json({ error: 'Invalid ticket status.' });
      return;
    }
    const ticket = cameraTickets.find((t) => t.ticket_id === ticketId);
    if (!ticket) {
      res.status(404).json({ error: 'Ticket not found.' });
      return;
    }
    ticket.status = status;
    appendAudit(
      'Network NOC Engineer',
      'Analyst',
      'HEALTH_TICKET_UPDATED',
      ticket.ticket_id,
      `Set ${ticket.camera_id} ticket status to ${status}.`
    );
    res.json({ ticket });
  });

  // FR-9 Tamper-Evident Audit Log with live SHA-256 chain verification
  app.get('/api/audit-log', (_req, res) => {
    // Verify chain integrity from oldest to newest
    const chronological = [...auditLogs].reverse();
    let chainValid = true;
    let prevHash = '0'.repeat(64);
    for (const entry of chronological) {
      const payload = `${entry.audit_id}|${entry.timestamp}|${entry.actor}|${entry.action}|${entry.target_id}|${entry.details}|${prevHash}`;
      const expected = crypto.createHash('sha256').update(payload).digest('hex');
      if (entry.prev_hash !== prevHash || entry.entry_hash !== expected) {
        chainValid = false;
        break;
      }
      prevHash = entry.entry_hash;
    }
    res.json({ entries: auditLogs, chain_valid: chainValid });
  });

  // Allowlisted Production Python & Docker Artifacts
  app.get('/api/python-files', (_req, res) => {
    res.json({ files: loadPythonArtifacts() });
  });

  // Mount Vite dev middleware or static dist in production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`Meridian Sentinel server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
