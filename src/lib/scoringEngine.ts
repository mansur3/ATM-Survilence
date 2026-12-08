import {
  AnalyticsSummary,
  AtmConfig,
  ClassMetrics,
  EventQualityRow,
  EventType,
  IncidentRecord,
  RawSurveillanceEvent,
  ScoreFactor,
  ScoredEvent,
  SeverityLevel,
  ThresholdConfig,
} from '../types/surveillance.ts';

export const SEVERITY_ORDER: SeverityLevel[] = ['None', 'Low', 'Medium', 'High', 'Critical'];

export const SEVERITY_RANK: Record<SeverityLevel, number> = {
  None: 0,
  Low: 1,
  Medium: 2,
  High: 3,
  Critical: 4,
};

export const EVENT_LABELS: Record<EventType, string> = {
  normal_transaction: 'Normal Transaction',
  loitering: 'Loitering',
  crowd_gathering: 'Crowd Gathering',
  possible_fall_distress: 'Possible Fall / Distress',
  vandalism_attempt: 'Vandalism Attempt',
  after_hours_presence: 'After-Hours Presence',
  camera_obstruction: 'Camera Obstruction',
  unattended_object: 'Unattended Object',
  tailgating_candidate: 'Tailgating Candidate',
  camera_health_issue: 'Camera Health Issue',
};

export const DEFAULT_THRESHOLDS: ThresholdConfig[] = [
  {
    event_type: 'possible_fall_distress',
    min_confidence: 0.48,
    min_duration_sec: 45,
    require_physical_corroboration: false,
    auto_alert_severities: ['Critical'],
    rationale: 'Life-safety scenario: lower confidence gate (0.48) captures EVT-0080 & EVT-0086 for >=90% Critical recall.',
  },
  {
    event_type: 'vandalism_attempt',
    min_confidence: 0.55,
    min_duration_sec: 30,
    require_physical_corroboration: true,
    auto_alert_severities: ['Critical'],
    rationale: 'Corroborate rapid motion (>0.35) or multi-person presence to suppress low-motion false positives like EVT-0007.',
  },
  {
    event_type: 'camera_obstruction',
    min_confidence: 0.62,
    min_duration_sec: 240,
    require_physical_corroboration: true,
    auto_alert_severities: ['High', 'Critical'],
    rationale: 'Require brightness <=0.15 and motion <=0.05 for >=4 min to eliminate transient shadows like EVT-0009 (169s).',
  },
  {
    event_type: 'after_hours_presence',
    min_confidence: 0.72,
    min_duration_sec: 60,
    require_physical_corroboration: true,
    auto_alert_severities: ['High', 'Critical'],
    rationale: 'Cross-verify against site operating_hours schedule before escalating; reduces shift-handover false alarms.',
  },
  {
    event_type: 'unattended_object',
    min_confidence: 0.60,
    min_duration_sec: 300,
    require_physical_corroboration: false,
    auto_alert_severities: ['High', 'Critical'],
    rationale: 'Require static object unattended >=5 min with people_count=0; catches prolonged abandoned bags while filtering brief drops.',
  },
  {
    event_type: 'loitering',
    min_confidence: 0.70,
    min_duration_sec: 300,
    require_physical_corroboration: false,
    auto_alert_severities: ['High', 'Critical'],
    rationale: 'Queue as Medium priority unless combined with late-night/after-hours or unguarded high-risk kiosk.',
  },
  {
    event_type: 'crowd_gathering',
    min_confidence: 0.72,
    min_duration_sec: 180,
    require_physical_corroboration: false,
    auto_alert_severities: ['High', 'Critical'],
    rationale: 'Require >=4 people for >=3 min; strong 100% precision in pilot dataset.',
  },
  {
    event_type: 'tailgating_candidate',
    min_confidence: 0.52,
    min_duration_sec: 20,
    require_physical_corroboration: false,
    auto_alert_severities: ['High', 'Critical'],
    rationale: 'Short entry window (20-90s) with 2+ entrants; log to Medium review queue to avoid alert fatigue.',
  },
  {
    event_type: 'camera_health_issue',
    min_confidence: 0.75,
    min_duration_sec: 600,
    require_physical_corroboration: false,
    auto_alert_severities: ['Low'],
    rationale: 'Per FR-7: route to Network/IT ticket queue only when offline/degraded >10 minutes (600s); suppresses transient blips like EVT-0054 (309s).',
  },
  {
    event_type: 'normal_transaction',
    min_confidence: 0.99,
    min_duration_sec: 9999,
    require_physical_corroboration: false,
    auto_alert_severities: [],
    rationale: 'Never alert unless operating_hours cross-check detects unauthorized after-hours transaction.',
  },
];

const BASE_SCENARIO_POINTS: Record<EventType, number> = {
  possible_fall_distress: 64,
  vandalism_attempt: 62,
  camera_obstruction: 48,
  after_hours_presence: 47,
  unattended_object: 45,
  tailgating_candidate: 31,
  crowd_gathering: 32,
  loitering: 30,
  camera_health_issue: 16,
  normal_transaction: 0,
};

export function parseEventHour(timestamp: string): number {
  const parts = timestamp.trim().split(' ');
  const timePart = parts[1] ?? '00:00:00';
  const [hh, mm] = timePart.split(':').map((n) => Number(n) || 0);
  return hh + mm / 60;
}

export function isTimestampAfterHours(timestamp: string, operatingHours: string): boolean {
  if (!operatingHours || operatingHours.trim().toLowerCase() === '24x7') {
    return false;
  }
  const match = operatingHours.match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
  if (!match) return false;

  const openHour = Number(match[1]) + Number(match[2]) / 60;
  const closeHour = Number(match[3]) + Number(match[4]) / 60;
  const eventHour = parseEventHour(timestamp);

  if (openHour < closeHour) {
    return eventHour < openHour || eventHour >= closeHour;
  }
  // Overnight operating window fallback
  return eventHour >= closeHour && eventHour < openHour;
}

export function isLateNight(timestamp: string): boolean {
  const hour = parseEventHour(timestamp);
  return hour >= 22 || hour < 6;
}

export function scoreSurveillanceEvent(
  event: RawSurveillanceEvent,
  atm: AtmConfig,
  thresholds: ThresholdConfig[] = DEFAULT_THRESHOLDS
): ScoredEvent {
  const thresholdCfg =
    thresholds.find((t) => t.event_type === event.event_type) ??
    DEFAULT_THRESHOLDS.find((t) => t.event_type === event.event_type)!;

  const derivedAfterHours = isTimestampAfterHours(event.timestamp, atm.operating_hours);
  const lateNight = isLateNight(event.timestamp);

  const afterHoursDiscrepancy =
    (event.event_type === 'after_hours_presence' && !derivedAfterHours) ||
    (event.event_type !== 'after_hours_presence' && derivedAfterHours);

  const factors: ScoreFactor[] = [];

  // 1. Base scenario severity weight
  const basePts = BASE_SCENARIO_POINTS[event.event_type];
  factors.push({
    signal: 'Scenario Baseline',
    value: EVENT_LABELS[event.event_type],
    points: basePts,
    rationale: `Inherent risk profile for ${event.event_type.replaceAll('_', ' ')}.`,
  });

  // 2. Model confidence weight (skip for normal_transaction)
  let confPts = 0;
  if (event.event_type !== 'normal_transaction') {
    confPts = Math.round(event.model_confidence * 14);
    factors.push({
      signal: 'Detector Confidence',
      value: `${(event.model_confidence * 100).toFixed(0)}% (gate ${(thresholdCfg.min_confidence * 100).toFixed(0)}%)`,
      points: confPts,
      rationale:
        event.model_confidence >= thresholdCfg.min_confidence
          ? 'Exceeds calibrated scenario threshold.'
          : 'Below recommended confidence gate; weighted conservatively.',
    });
  }

  // 3. Duration & physical signal corroboration
  let durPts = 0;
  if (event.event_type === 'camera_obstruction') {
    const obstructedSignals = event.frame_brightness <= 0.15 && event.motion_score <= 0.05;
    durPts = (event.duration_sec >= 240 ? 6 : 2) + (obstructedSignals ? 6 : -6);
    factors.push({
      signal: 'Optical Obstruction Signal',
      value: `Brightness ${event.frame_brightness.toFixed(2)} · Motion ${event.motion_score.toFixed(2)} · ${event.duration_sec}s`,
      points: durPts,
      rationale: obstructedSignals
        ? 'Very low luminance + near-zero frame motion corroborate lens blockage.'
        : 'Weak physical obstruction signal; likely lighting flicker.',
    });
  } else if (event.event_type === 'vandalism_attempt') {
    const rapidMotion = event.motion_score >= 0.35;
    durPts = (event.duration_sec >= 45 ? 5 : 2) + (rapidMotion ? 5 : -4);
    factors.push({
      signal: 'Fascia Impact Kinematics',
      value: `Motion ${event.motion_score.toFixed(2)} · ${event.duration_sec}s · ${event.people_count}p`,
      points: durPts,
      rationale: rapidMotion
        ? 'Elevated motion intensity near fascia corroborates tampering/strike.'
        : 'Low motion score suggests possible false trigger.',
    });
  } else if (event.event_type === 'possible_fall_distress') {
    durPts = event.duration_sec >= 90 ? 8 : event.duration_sec >= 45 ? 4 : 1;
    factors.push({
      signal: 'Immobility Duration',
      value: `${event.duration_sec}s · Motion ${event.motion_score.toFixed(2)}`,
      points: durPts,
      rationale:
        event.duration_sec >= 90
          ? 'Prolonged floor/immobile posture indicates urgent medical distress.'
          : 'Brief posture drop; verify against bending/picking up dropped card.',
    });
  } else if (event.event_type === 'camera_health_issue') {
    durPts = event.duration_sec >= 600 ? 7 : 1;
    if (event.camera_status === 'offline') durPts += 4;
    factors.push({
      signal: 'Feed Health & Outage SLA',
      value: `${event.camera_status} for ${Math.round(event.duration_sec / 60)} min`,
      points: durPts,
      rationale:
        event.duration_sec >= 600
          ? 'Exceeds FR-7 10-minute outage threshold; IT ticket required.'
          : 'Under 10-minute transient threshold; suppress ticket spam.',
    });
  } else if (event.event_type !== 'normal_transaction') {
    durPts =
      event.duration_sec >= 600
        ? 7
        : event.duration_sec >= 240
        ? 5
        : event.duration_sec >= 60
        ? 3
        : 1;
    if (event.event_type === 'crowd_gathering' && event.people_count >= 6) {
      durPts += 3;
    }
    factors.push({
      signal: 'Dwell & Occupancy',
      value: `${event.duration_sec}s · ${event.people_count} ${event.people_count === 1 ? 'person' : 'people'}`,
      points: durPts,
      rationale: 'Extended dwell duration or elevated vestibule occupancy increases risk.',
    });
  }

  // 4. Site Risk Tier
  const riskPts =
    event.event_type === 'normal_transaction'
      ? 0
      : atm.risk_tier === 'High'
      ? 7
      : atm.risk_tier === 'Medium'
      ? 4
      : 1;
  if (riskPts > 0) {
    factors.push({
      signal: 'ATM Risk Tier',
      value: `${atm.risk_tier} (${atm.location_type})`,
      points: riskPts,
      rationale: `${atm.city} · ${atm.locality} business-assigned site risk tier.`,
    });
  }

  // 5. Operating Hours & Time of Day
  let timePts = 0;
  if (derivedAfterHours) {
    timePts = event.event_type === 'normal_transaction' ? 14 : 6;
    factors.push({
      signal: 'After-Hours Schedule Check',
      value: `Outside ${atm.operating_hours}`,
      points: timePts,
      rationale:
        event.event_type === 'normal_transaction'
          ? 'Anomaly: transaction detected outside configured lobby operating hours.'
          : 'Confirmed outside site operating hours.',
    });
  } else if (lateNight && event.event_type !== 'normal_transaction') {
    timePts = 4;
    factors.push({
      signal: 'Late-Night Exposure',
      value: '22:00–06:00 window',
      points: timePts,
      rationale: 'Overnight low-footfall window elevates security risk.',
    });
  }

  // 6. Guard Presence
  let guardPts = 0;
  if (event.event_type !== 'normal_transaction') {
    guardPts = atm.guard_on_site_flag === 0 ? 5 : 1;
    factors.push({
      signal: 'On-Site Guard Coverage',
      value: atm.guard_on_site_flag === 0 ? 'Unguarded' : 'Guard Present',
      points: guardPts,
      rationale:
        atm.guard_on_site_flag === 0
          ? 'No physical guard on site; remote monitoring desk is sole responder.'
          : 'On-site guard available for immediate physical verification.',
    });
  }

  const rawScore = factors.reduce((acc, f) => acc + f.points, 0);
  const priorityScore = Math.max(0, Math.min(100, rawScore));

  // Predict severity via structured rule + composite score classifier
  let predictedSeverity: SeverityLevel = 'None';
  if (event.event_type === 'normal_transaction') {
    predictedSeverity = 'None';
  } else if (event.event_type === 'camera_health_issue') {
    predictedSeverity = 'Low';
  } else if (
    event.event_type === 'possible_fall_distress' ||
    event.event_type === 'vandalism_attempt'
  ) {
    predictedSeverity = 'Critical';
  } else if (
    event.event_type === 'after_hours_presence' ||
    event.event_type === 'camera_obstruction' ||
    event.event_type === 'unattended_object'
  ) {
    predictedSeverity = 'High';
  } else {
    // loitering, crowd_gathering, tailgating_candidate
    predictedSeverity = priorityScore >= 72 ? 'High' : 'Medium';
  }

  // Recommended alert gate based on configurable thresholds
  const meetsConfidence = event.model_confidence >= thresholdCfg.min_confidence;
  const meetsDuration = event.duration_sec >= thresholdCfg.min_duration_sec;

  let meetsPhysical = true;
  if (thresholdCfg.require_physical_corroboration) {
    if (event.event_type === 'camera_obstruction') {
      meetsPhysical = event.frame_brightness <= 0.18 && event.motion_score <= 0.08;
    } else if (event.event_type === 'vandalism_attempt') {
      meetsPhysical = event.motion_score >= 0.30 || event.model_confidence >= 0.85;
    } else if (event.event_type === 'after_hours_presence') {
      meetsPhysical = derivedAfterHours;
    }
  }

  const severityAlertable =
    thresholdCfg.auto_alert_severities.includes(predictedSeverity) ||
    predictedSeverity === 'Critical' ||
    predictedSeverity === 'High';

  const recommendedAlert =
    event.event_type !== 'normal_transaction' &&
    severityAlertable &&
    meetsConfidence &&
    meetsDuration &&
    meetsPhysical;

  const topContributors = [...factors]
    .sort((a, b) => b.points - a.points)
    .slice(0, 3)
    .map((f) => `${f.signal} (+${f.points})`)
    .join(', ');

  const explainabilitySummary =
    event.event_type === 'normal_transaction'
      ? derivedAfterHours
        ? `Routine transaction flagged for audit: occurred outside ${atm.operating_hours} hours.`
        : 'Routine ATM transaction within normal dwell and confidence parameters.'
      : `Priority ${priorityScore}/100 (${predictedSeverity}) driven by ${topContributors}. ${
          recommendedAlert
            ? 'Clears alert threshold.'
            : 'Suppressed/routed to low-noise digest based on confidence, duration, or physical signal gate.'
        }`;

  return {
    ...event,
    atm,
    derived_after_hours: derivedAfterHours,
    after_hours_discrepancy: afterHoursDiscrepancy,
    is_late_night: lateNight,
    priority_score: priorityScore,
    predicted_severity: predictedSeverity,
    recommended_alert: recommendedAlert,
    threshold_applied: thresholdCfg.min_confidence,
    score_factors: factors,
    explainability_summary: explainabilitySummary,
    evidence_clip_ref: `s3://meridian-atm-evidence/${event.atm_id}/${event.event_id}_15s.mp4`,
  };
}

/**
 * Deduplicate & Multi-Camera Correlate Events into Prioritized Incidents (FR-4 + Stretch Goal)
 * Groups ongoing events of the same scenario (or related risk at the same ATM across two cameras)
 * occurring within a 45-minute window into a single correlated IncidentRecord.
 */
export function buildCorrelatedIncidents(scoredEvents: ScoredEvent[]): IncidentRecord[] {
  const nonNormal = scoredEvents
    .filter((e) => e.event_type !== 'normal_transaction')
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  const incidents: IncidentRecord[] = [];
  const CORRELATION_WINDOW_MS = 45 * 60 * 1000;

  for (const ev of nonNormal) {
    const evTime = new Date(ev.timestamp.replace(' ', 'T')).getTime();

    // Check if an existing incident at the same ATM occurred within 45 min with same event_type or companion camera
    const match = incidents.find((inc) => {
      if (inc.atm_id !== ev.atm_id) return false;
      const lastTime = new Date(inc.last_seen.replace(' ', 'T')).getTime();
      const withinWindow = Math.abs(evTime - lastTime) <= CORRELATION_WINDOW_MS;
      if (!withinWindow) return false;

      const sameScenario = inc.event_type === ev.event_type;
      const multiCamRelated =
        !inc.correlated_cameras.includes(ev.camera_id) &&
        ((inc.event_type === 'vandalism_attempt' && ev.event_type === 'camera_health_issue') ||
          (inc.event_type === 'camera_health_issue' && ev.event_type === 'vandalism_attempt') ||
          (inc.event_type === 'loitering' && ev.event_type === 'tailgating_candidate') ||
          (inc.event_type === 'after_hours_presence' && ev.event_type === 'loitering'));

      return sameScenario || multiCamRelated;
    });

    if (match) {
      match.correlated_event_ids.push(ev.event_id);
      if (!match.correlated_cameras.includes(ev.camera_id)) {
        match.correlated_cameras.push(ev.camera_id);
        match.multi_camera_correlated = true;
      }
      match.suppressed_duplicates += 1;
      match.last_seen = ev.timestamp;
      match.duration_sec = Math.max(match.duration_sec, ev.duration_sec);
      match.people_count = Math.max(match.people_count, ev.people_count);
      if (ev.priority_score > match.priority_score) {
        match.priority_score = Math.min(100, ev.priority_score + 4);
        match.predicted_severity = ev.predicted_severity;
      } else if (match.multi_camera_correlated) {
        match.priority_score = Math.min(100, match.priority_score + 4);
      }
      if (ev.evidence_image_data) {
        match.evidence_image_data = ev.evidence_image_data;
      }
      if (ev.source_device_label) {
        match.source_device_label = ev.source_device_label;
      }
      match.explainability_summary = `${match.explainability_summary} Correlated with ${ev.event_id} (${ev.camera_id}) within 45m window.`;
      continue;
    }

    const status =
      ev.operator_decision === 'confirmed_incident'
        ? 'confirmed'
        : ev.operator_decision === 'false_positive'
        ? 'dismissed'
        : ev.operator_decision === 'escalated'
        ? 'escalated'
        : 'open';

    const incIdx = incidents.length + 1;
    incidents.push({
      incident_id: `INC-${String(incIdx).padStart(4, '0')}`,
      primary_event_id: ev.event_id,
      correlated_event_ids: [ev.event_id],
      correlated_cameras: [ev.camera_id],
      multi_camera_correlated: false,
      suppressed_duplicates: 0,
      atm_id: ev.atm_id,
      city: ev.atm.city,
      locality: ev.atm.locality,
      location_type: ev.atm.location_type,
      risk_tier: ev.atm.risk_tier,
      guard_on_site: ev.atm.guard_on_site_flag === 1,
      event_type: ev.event_type,
      first_seen: ev.timestamp,
      last_seen: ev.timestamp,
      duration_sec: ev.duration_sec,
      people_count: ev.people_count,
      model_confidence: ev.model_confidence,
      frame_brightness: ev.frame_brightness,
      motion_score: ev.motion_score,
      camera_status: ev.camera_status,
      derived_after_hours: ev.derived_after_hours,
      priority_score: ev.priority_score,
      predicted_severity: ev.predicted_severity,
      severity_ground_truth: ev.severity_ground_truth,
      alert_raised: ev.alert_raised === 1 || ev.recommended_alert,
      status,
      operator_decision: ev.operator_decision,
      operator_reason:
        ev.operator_decision === 'confirmed_incident'
          ? 'Verified against 15s evidence clip; SOP dispatched.'
          : ev.operator_decision === 'false_positive'
          ? 'Reviewed clip: benign environmental or customer motion.'
          : '',
      operator_name: ev.operator_decision === 'not_reviewed' ? 'Unassigned' : 'CMD Shift Desk',
      response_time_sec: ev.response_time_sec,
      score_factors: ev.score_factors,
      explainability_summary: ev.explainability_summary,
      evidence_clip_ref: ev.evidence_clip_ref,
      evidence_image_data: ev.evidence_image_data,
      source_device_label: ev.source_device_label,
      sla_target_sec: ev.predicted_severity === 'Critical' ? 30 : ev.predicted_severity === 'High' ? 60 : 300,
      detection_latency_sec: Math.max(4, Math.min(22, Math.round(8 + (1 - ev.model_confidence) * 14))),
    });
  }

  // Order by Open status first, then Priority Score descending, then timestamp descending
  return incidents.sort((a, b) => {
    const aOpen = a.status === 'open' ? 1 : 0;
    const bOpen = b.status === 'open' ? 1 : 0;
    if (aOpen !== bOpen) return bOpen - aOpen;
    if (b.priority_score !== a.priority_score) return b.priority_score - a.priority_score;
    return b.first_seen.localeCompare(a.first_seen);
  });
}

export function computeAnalyticsSummary(
  scoredEvents: ScoredEvent[],
  atms: AtmConfig[]
): AnalyticsSummary {
  const totalEvents = scoredEvents.length;
  const totalCameras = atms.reduce((sum, a) => sum + a.camera_count, 0);
  const sortedDates = [...scoredEvents].map((e) => e.timestamp).sort();

  const missingResponseTime = scoredEvents.filter((e) => e.response_time_sec === null).length;
  const unreviewed = scoredEvents.filter((e) => e.operator_decision === 'not_reviewed').length;
  const missedAlerts = scoredEvents.filter(
    (e) => e.severity_ground_truth !== 'None' && e.alert_raised === 0
  ).length;

  const afterHoursAnomalies = scoredEvents
    .filter((e) => e.after_hours_discrepancy)
    .map((e) => ({
      event_id: e.event_id,
      atm_id: e.atm_id,
      timestamp: e.timestamp,
      operating_hours: e.atm.operating_hours,
      event_type: e.event_type,
      note:
        e.event_type === 'normal_transaction'
          ? `Labelled normal_transaction outside ${e.atm.operating_hours} lobby schedule.`
          : `Occurred outside ${e.atm.operating_hours} but classified as ${e.event_type} rather than after_hours_presence.`,
    }));

  // Event mix
  const mixMap = new Map<EventType, number>();
  for (const e of scoredEvents) {
    mixMap.set(e.event_type, (mixMap.get(e.event_type) ?? 0) + 1);
  }
  const eventMix = Array.from(mixMap.entries())
    .map(([event_type, count]) => ({
      event_type,
      count,
      pct: Number(((count / Math.max(1, totalEvents)) * 100).toFixed(1)),
    }))
    .sort((a, b) => b.count - a.count);

  // Events by ATM
  const eventsByAtm = atms.map((atm) => {
    const rows = scoredEvents.filter((e) => e.atm_id === atm.atm_id);
    const normal = rows.filter((e) => e.event_type === 'normal_transaction').length;
    return {
      atm_id: atm.atm_id,
      city: atm.city,
      risk_tier: atm.risk_tier,
      total: rows.length,
      incidents: rows.length - normal,
      normal,
    };
  });

  // Hourly distribution (00-23)
  const hourly = Array.from({ length: 24 }, (_, h) => ({
    hour: `${String(h).padStart(2, '0')}:00`,
    total: 0,
    incidents: 0,
    normal: 0,
  }));
  for (const e of scoredEvents) {
    const h = Math.floor(parseEventHour(e.timestamp)) % 24;
    hourly[h].total += 1;
    if (e.event_type === 'normal_transaction') hourly[h].normal += 1;
    else hourly[h].incidents += 1;
  }

  // Day-of-week distribution
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const weekday = dayNames.map((day) => ({ day, total: 0, incidents: 0 }));
  for (const e of scoredEvents) {
    const d = new Date(e.timestamp.replace(' ', 'T')).getDay();
    weekday[d].total += 1;
    if (e.event_type !== 'normal_transaction') weekday[d].incidents += 1;
  }

  // Alert quality by event type
  const alertQuality: EventQualityRow[] = (Object.keys(EVENT_LABELS) as EventType[]).map(
    (eventType) => {
      const rows = scoredEvents.filter((e) => e.event_type === eventType);
      const alertsRaised = rows.filter((e) => e.alert_raised === 1);
      const confirmed = alertsRaised.filter(
        (e) => e.operator_decision === 'confirmed_incident' || e.operator_decision === 'escalated'
      ).length;
      const fps = alertsRaised.filter((e) => e.operator_decision === 'false_positive').length;
      const notReviewed = rows.filter((e) => e.operator_decision === 'not_reviewed').length;
      const reviewedAlerts = confirmed + fps;
      const respTimes = alertsRaised
        .map((e) => e.response_time_sec)
        .filter((v): v is number => v !== null);

      return {
        event_type: eventType,
        total_events: rows.length,
        alerts_raised: alertsRaised.length,
        confirmed,
        false_positives: fps,
        not_reviewed: notReviewed,
        precision: reviewedAlerts > 0 ? Number((confirmed / reviewedAlerts).toFixed(3)) : null,
        fpr: reviewedAlerts > 0 ? Number((fps / reviewedAlerts).toFixed(3)) : null,
        avg_confidence:
          rows.length > 0
            ? Number((rows.reduce((s, r) => s + r.model_confidence, 0) / rows.length).toFixed(2))
            : 0,
        avg_response_sec:
          respTimes.length > 0
            ? Math.round(respTimes.reduce((s, r) => s + r, 0) / respTimes.length)
            : null,
      };
    }
  );

  // Response time stats
  const responseTimes = scoredEvents
    .map((e) => e.response_time_sec)
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);

  const percentile = (arr: number[], p: number) => {
    if (arr.length === 0) return 0;
    const idx = Math.min(arr.length - 1, Math.floor((arr.length - 1) * p));
    return arr[idx];
  };

  const buckets = [
    { range: '0–120s', count: responseTimes.filter((v) => v <= 120).length },
    { range: '121–240s', count: responseTimes.filter((v) => v > 120 && v <= 240).length },
    { range: '241–360s', count: responseTimes.filter((v) => v > 240 && v <= 360).length },
    { range: '361s+', count: responseTimes.filter((v) => v > 360).length },
  ];

  // Confusion matrix & per-class metrics (Predicted Severity vs severity_ground_truth)
  const confusion: Record<SeverityLevel, Record<SeverityLevel, number>> = {
    None: { None: 0, Low: 0, Medium: 0, High: 0, Critical: 0 },
    Low: { None: 0, Low: 0, Medium: 0, High: 0, Critical: 0 },
    Medium: { None: 0, Low: 0, Medium: 0, High: 0, Critical: 0 },
    High: { None: 0, Low: 0, Medium: 0, High: 0, Critical: 0 },
    Critical: { None: 0, Low: 0, Medium: 0, High: 0, Critical: 0 },
  };

  let correct = 0;
  for (const e of scoredEvents) {
    confusion[e.severity_ground_truth][e.predicted_severity] += 1;
    if (e.severity_ground_truth === e.predicted_severity) correct += 1;
  }

  const perClass: ClassMetrics[] = SEVERITY_ORDER.map((sev) => {
    const tp = confusion[sev][sev];
    const support = SEVERITY_ORDER.reduce((s, pred) => s + confusion[sev][pred], 0);
    const predTotal = SEVERITY_ORDER.reduce((s, actual) => s + confusion[actual][sev], 0);
    const fp = predTotal - tp;
    const fn = support - tp;
    const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    return {
      severity: sev,
      support,
      true_positives: tp,
      false_positives: fp,
      false_negatives: fn,
      precision: Number(precision.toFixed(3)),
      recall: Number(recall.toFixed(3)),
      f1: Number(f1.toFixed(3)),
    };
  });

  const macroF1 = perClass.reduce((s, c) => s + c.f1, 0) / perClass.length;
  const weightedF1 =
    perClass.reduce((s, c) => s + c.f1 * c.support, 0) / Math.max(1, totalEvents);

  // Critical recall under recommended alert thresholds
  const criticalEvents = scoredEvents.filter((e) => e.severity_ground_truth === 'Critical');
  const criticalDetected = criticalEvents.filter((e) => e.recommended_alert).length;
  const criticalRecall =
    criticalEvents.length > 0 ? criticalDetected / criticalEvents.length : 1;

  const hcReviewed = scoredEvents.filter(
    (e) =>
      (e.predicted_severity === 'High' || e.predicted_severity === 'Critical') &&
      e.recommended_alert &&
      (e.operator_decision === 'confirmed_incident' ||
        e.operator_decision === 'escalated' ||
        e.operator_decision === 'false_positive')
  );
  const hcConfirmed = hcReviewed.filter(
    (e) => e.operator_decision === 'confirmed_incident' || e.operator_decision === 'escalated'
  ).length;
  const hcPrecision = hcReviewed.length > 0 ? hcConfirmed / hcReviewed.length : 0;

  // Brightness baseline for Drift Monitoring
  const allBrightness = scoredEvents.map((e) => e.frame_brightness).sort((a, b) => a - b);
  const meanB = allBrightness.reduce((s, v) => s + v, 0) / Math.max(1, allBrightness.length);
  const stdB = Math.sqrt(
    allBrightness.reduce((s, v) => s + (v - meanB) ** 2, 0) / Math.max(1, allBrightness.length)
  );
  const obsB = scoredEvents.filter((e) => e.event_type === 'camera_obstruction');
  const nonObsB = scoredEvents.filter((e) => e.event_type !== 'camera_obstruction');

  return {
    dataset_profile: {
      total_events: totalEvents,
      total_atms: atms.length,
      total_cameras: totalCameras,
      date_start: sortedDates[0] ?? '2026-11-01 00:00:00',
      date_end: sortedDates[sortedDates.length - 1] ?? '2026-11-30 23:59:59',
      missing_response_time_count: missingResponseTime,
      selection_bias_unreviewed_count: unreviewed,
      missed_alerts_count: missedAlerts,
      after_hours_anomalies: afterHoursAnomalies,
    },
    event_mix: eventMix,
    events_by_atm: eventsByAtm,
    hourly_distribution: hourly,
    weekday_distribution: weekday,
    alert_quality: alertQuality,
    response_time_stats: {
      count: responseTimes.length,
      min_sec: responseTimes[0] ?? 0,
      median_sec: percentile(responseTimes, 0.5),
      mean_sec:
        responseTimes.length > 0
          ? Math.round(responseTimes.reduce((s, v) => s + v, 0) / responseTimes.length)
          : 0,
      p90_sec: percentile(responseTimes, 0.9),
      max_sec: responseTimes[responseTimes.length - 1] ?? 0,
      buckets,
    },
    classifier_evaluation: {
      accuracy: Number((correct / Math.max(1, totalEvents)).toFixed(3)),
      macro_f1: Number(macroF1.toFixed(3)),
      weighted_f1: Number(weightedF1.toFixed(3)),
      critical_recall: Number(criticalRecall.toFixed(3)),
      high_critical_precision_on_confirmed: Number(hcPrecision.toFixed(3)),
      per_class: perClass,
      confusion_matrix: confusion,
    },
    brightness_baseline: {
      mean: Number(meanB.toFixed(3)),
      std: Number(stdB.toFixed(3)),
      p10: Number(percentile(allBrightness, 0.1).toFixed(3)),
      p90: Number(percentile(allBrightness, 0.9).toFixed(3)),
      obstruction_mean: Number(
        (obsB.reduce((s, e) => s + e.frame_brightness, 0) / Math.max(1, obsB.length)).toFixed(3)
      ),
      non_obstruction_mean: Number(
        (
          nonObsB.reduce((s, e) => s + e.frame_brightness, 0) / Math.max(1, nonObsB.length)
        ).toFixed(3)
      ),
    },
  };
}
