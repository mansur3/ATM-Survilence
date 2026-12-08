export type EventType =
  | 'normal_transaction'
  | 'loitering'
  | 'crowd_gathering'
  | 'possible_fall_distress'
  | 'vandalism_attempt'
  | 'after_hours_presence'
  | 'camera_obstruction'
  | 'unattended_object'
  | 'tailgating_candidate'
  | 'camera_health_issue';

export type CameraStatus =
  | 'online'
  | 'degraded_fps'
  | 'offline'
  | 'high_latency'
  | 'lens_blur';

export type SeverityLevel = 'None' | 'Low' | 'Medium' | 'High' | 'Critical';

export type RiskTier = 'Low' | 'Medium' | 'High';

export type OperatorDecision =
  | 'confirmed_incident'
  | 'false_positive'
  | 'not_reviewed'
  | 'escalated';

export type IncidentStatus = 'open' | 'confirmed' | 'dismissed' | 'escalated';

export interface AtmConfig {
  atm_id: string;
  city: string;
  locality: string;
  location_type: string;
  operating_hours: string;
  risk_tier: RiskTier;
  camera_count: number;
  camera_resolution: string;
  guard_on_site_flag: number;
}

export interface RawSurveillanceEvent {
  event_id: string;
  timestamp: string;
  atm_id: string;
  camera_id: string;
  event_type: EventType;
  duration_sec: number;
  people_count: number;
  model_confidence: number;
  frame_brightness: number;
  motion_score: number;
  camera_status: CameraStatus;
  severity_ground_truth: SeverityLevel;
  alert_raised: number;
  operator_decision: OperatorDecision;
  response_time_sec: number | null;
  evidence_image_data?: string;
  source_device_label?: string;
}

export interface ScoreFactor {
  signal: string;
  value: string;
  points: number;
  rationale: string;
}

export interface ScoredEvent extends RawSurveillanceEvent {
  atm: AtmConfig;
  derived_after_hours: boolean;
  after_hours_discrepancy: boolean;
  is_late_night: boolean;
  priority_score: number;
  predicted_severity: SeverityLevel;
  recommended_alert: boolean;
  threshold_applied: number;
  score_factors: ScoreFactor[];
  explainability_summary: string;
  evidence_clip_ref: string;
}

export interface IncidentRecord {
  incident_id: string;
  primary_event_id: string;
  correlated_event_ids: string[];
  correlated_cameras: string[];
  multi_camera_correlated: boolean;
  suppressed_duplicates: number;
  atm_id: string;
  city: string;
  locality: string;
  location_type: string;
  risk_tier: RiskTier;
  guard_on_site: boolean;
  event_type: EventType;
  first_seen: string;
  last_seen: string;
  duration_sec: number;
  people_count: number;
  model_confidence: number;
  frame_brightness: number;
  motion_score: number;
  camera_status: CameraStatus;
  derived_after_hours: boolean;
  priority_score: number;
  predicted_severity: SeverityLevel;
  severity_ground_truth: SeverityLevel;
  alert_raised: boolean;
  status: IncidentStatus;
  operator_decision: OperatorDecision;
  operator_reason: string;
  operator_name: string;
  response_time_sec: number | null;
  score_factors: ScoreFactor[];
  explainability_summary: string;
  evidence_clip_ref: string;
  evidence_image_data?: string;
  source_device_label?: string;
  sla_target_sec: number;
  detection_latency_sec: number;
  agent_analysis?: AgentTriageResult;
}

export interface AgentNodeTrace {
  node: 'context_enrichment' | 'multimodal_vision_reasoning' | 'policy_audit_guardrail' | 'commit_audit_decision' | 'operator_review_gate';
  label: string;
  status: 'completed' | 'routed';
  duration_ms: number;
  summary: string;
}

export interface AgentTriageResult {
  run_id: string;
  analyzed_at: string;
  model: string;
  mode: 'recommend_only' | 'auto_execute';
  proposed_decision: 'confirmed_incident' | 'escalated' | 'false_positive';
  decision_committed: boolean;
  requires_operator_signoff: boolean;
  agent_confidence: number;
  visual_evidence_findings: string;
  audit_justification: string;
  recommended_responder: string;
  policy_flags: string[];
  supervising_operator: string;
  graph_trace: AgentNodeTrace[];
}

export interface HardwareCameraMapping {
  camera_id: string;
  atm_id: string;
  device_id: string;
  device_label: string;
  resolution: string;
  mapped_at: string;
  active: boolean;
}

export interface ThresholdConfig {
  event_type: EventType;
  min_confidence: number;
  min_duration_sec: number;
  require_physical_corroboration: boolean;
  auto_alert_severities: SeverityLevel[];
  rationale: string;
}

export interface CameraHealthTicket {
  ticket_id: string;
  atm_id: string;
  camera_id: string;
  city: string;
  locality: string;
  issue_type: string;
  duration_sec: number;
  detected_at: string;
  priority: 'P1' | 'P2' | 'P3';
  status: 'open' | 'acknowledged' | 'resolved';
  sla_breached: boolean;
  source_event_id: string;
}

export interface AuditLogEntry {
  audit_id: string;
  timestamp: string;
  actor: string;
  role: 'Analyst' | 'Security Lead' | 'System' | 'Edge Pipeline';
  action: string;
  target_id: string;
  details: string;
  prev_hash: string;
  entry_hash: string;
}

export interface DataDictionaryRow {
  table: 'atm_surveillance_events' | 'atm_configuration';
  column: string;
  type: string;
  description: string;
}

export interface ClassMetrics {
  severity: SeverityLevel;
  support: number;
  true_positives: number;
  false_positives: number;
  false_negatives: number;
  precision: number;
  recall: number;
  f1: number;
}

export interface EventQualityRow {
  event_type: EventType;
  total_events: number;
  alerts_raised: number;
  confirmed: number;
  false_positives: number;
  not_reviewed: number;
  precision: number | null;
  fpr: number | null;
  avg_confidence: number;
  avg_response_sec: number | null;
}

export interface AnalyticsSummary {
  dataset_profile: {
    total_events: number;
    total_atms: number;
    total_cameras: number;
    date_start: string;
    date_end: string;
    missing_response_time_count: number;
    selection_bias_unreviewed_count: number;
    missed_alerts_count: number;
    after_hours_anomalies: Array<{
      event_id: string;
      atm_id: string;
      timestamp: string;
      operating_hours: string;
      event_type: EventType;
      note: string;
    }>;
  };
  event_mix: Array<{ event_type: EventType; count: number; pct: number }>;
  events_by_atm: Array<{
    atm_id: string;
    city: string;
    risk_tier: RiskTier;
    total: number;
    incidents: number;
    normal: number;
  }>;
  hourly_distribution: Array<{ hour: string; total: number; incidents: number; normal: number }>;
  weekday_distribution: Array<{ day: string; total: number; incidents: number }>;
  alert_quality: EventQualityRow[];
  response_time_stats: {
    count: number;
    min_sec: number;
    median_sec: number;
    mean_sec: number;
    p90_sec: number;
    max_sec: number;
    buckets: Array<{ range: string; count: number }>;
  };
  classifier_evaluation: {
    accuracy: number;
    macro_f1: number;
    weighted_f1: number;
    critical_recall: number;
    high_critical_precision_on_confirmed: number;
    per_class: ClassMetrics[];
    confusion_matrix: Record<SeverityLevel, Record<SeverityLevel, number>>;
  };
  brightness_baseline: {
    mean: number;
    std: number;
    p10: number;
    p90: number;
    obstruction_mean: number;
    non_obstruction_mean: number;
  };
}

export interface PythonArtifact {
  id: string;
  filename: string;
  relativePath: string;
  language: 'python' | 'yaml' | 'dockerfile' | 'text' | 'markdown';
  category: 'Backend API' | 'Computer Vision' | 'Analytics & ML' | 'Deployment';
  summary: string;
  content: string;
}
