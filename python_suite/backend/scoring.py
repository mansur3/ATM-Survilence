"""
Meridian Sentinel — Explainable Severity Scoring & Feedback Calibration Engine
Implements FR-2 (Severity Classification), NFR Explainability, and FR-10 (Weekly Threshold Tuning).
"""

from dataclasses import dataclass, asdict
from datetime import datetime
import re
from typing import Dict, List, Tuple


BASE_SCENARIO_POINTS: Dict[str, int] = {
    "possible_fall_distress": 64,
    "vandalism_attempt": 62,
    "camera_obstruction": 48,
    "after_hours_presence": 47,
    "unattended_object": 45,
    "crowd_gathering": 32,
    "tailgating_candidate": 31,
    "loitering": 30,
    "camera_health_issue": 16,
    "normal_transaction": 0,
}

DEFAULT_POLICY: Dict[str, Dict] = {
    "possible_fall_distress": {"min_confidence": 0.48, "min_duration_sec": 45, "physical": False},
    "vandalism_attempt": {"min_confidence": 0.55, "min_duration_sec": 30, "physical": True},
    "camera_obstruction": {"min_confidence": 0.62, "min_duration_sec": 240, "physical": True},
    "after_hours_presence": {"min_confidence": 0.72, "min_duration_sec": 60, "physical": True},
    "unattended_object": {"min_confidence": 0.60, "min_duration_sec": 300, "physical": False},
    "loitering": {"min_confidence": 0.70, "min_duration_sec": 300, "physical": False},
    "crowd_gathering": {"min_confidence": 0.72, "min_duration_sec": 180, "physical": False},
    "tailgating_candidate": {"min_confidence": 0.52, "min_duration_sec": 20, "physical": False},
    "camera_health_issue": {"min_confidence": 0.75, "min_duration_sec": 600, "physical": False},
    "normal_transaction": {"min_confidence": 0.99, "min_duration_sec": 9999, "physical": False},
}


@dataclass
class ScoreFactor:
    signal: str
    value: str
    points: int
    rationale: str


@dataclass
class ScoringResult:
    priority_score: int
    predicted_severity: str
    should_alert: bool
    derived_after_hours: bool
    factors: List[ScoreFactor]
    explanation: str

    def to_dict(self) -> dict:
        return {
            "priority_score": self.priority_score,
            "predicted_severity": self.predicted_severity,
            "should_alert": self.should_alert,
            "derived_after_hours": self.derived_after_hours,
            "factors": [asdict(f) for f in self.factors],
            "explanation": self.explanation,
        }


def is_after_hours(ts: datetime, operating_hours: str) -> bool:
    """Derive after-hours status by parsing configured site schedule (e.g. '10:00-22:00' or '24x7')."""
    if not operating_hours or operating_hours.strip().lower() == "24x7":
        return False
    match = re.match(r"(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})", operating_hours.strip())
    if not match:
        return False
    open_hr = int(match.group(1)) + int(match.group(2)) / 60.0
    close_hr = int(match.group(3)) + int(match.group(4)) / 60.0
    ev_hr = ts.hour + ts.minute / 60.0
    if open_hr < close_hr:
        return ev_hr < open_hr or ev_hr >= close_hr
    return close_hr <= ev_hr < open_hr


def score_event(
    *,
    event_type: str,
    timestamp: datetime,
    duration_sec: int,
    people_count: int,
    model_confidence: float,
    frame_brightness: float,
    motion_score: float,
    camera_status: str,
    operating_hours: str,
    risk_tier: str,
    guard_on_site: bool,
    policy_overrides: Dict[str, Dict] | None = None,
) -> ScoringResult:
    policy = (policy_overrides or DEFAULT_POLICY).get(event_type, DEFAULT_POLICY["normal_transaction"])
    after_hours = is_after_hours(timestamp, operating_hours)
    late_night = timestamp.hour >= 22 or timestamp.hour < 6
    factors: List[ScoreFactor] = []

    base_pts = BASE_SCENARIO_POINTS.get(event_type, 10)
    factors.append(ScoreFactor("Scenario Baseline", event_type, base_pts, "Inherent scenario severity weight."))

    if event_type != "normal_transaction":
        conf_pts = round(model_confidence * 14)
        factors.append(
            ScoreFactor(
                "Detector Confidence",
                f"{model_confidence:.2f} (gate {policy['min_confidence']:.2f})",
                conf_pts,
                "Calibrated model confidence contribution.",
            )
        )

    # Physical & duration corroboration
    if event_type == "camera_obstruction":
        obstructed = frame_brightness <= 0.15 and motion_score <= 0.05
        pts = (6 if duration_sec >= 240 else 2) + (6 if obstructed else -6)
        factors.append(
            ScoreFactor(
                "Optical Obstruction Signal",
                f"brightness={frame_brightness:.2f}, motion={motion_score:.2f}, dur={duration_sec}s",
                pts,
                "Corroborates dark, frozen lens obstruction vs transient lighting drop.",
            )
        )
    elif event_type == "vandalism_attempt":
        rapid = motion_score >= 0.35
        pts = (5 if duration_sec >= 45 else 2) + (5 if rapid else -4)
        factors.append(
            ScoreFactor(
                "Fascia Impact Kinematics",
                f"motion={motion_score:.2f}, dur={duration_sec}s, people={people_count}",
                pts,
                "Rapid fascia motion separates physical striking/prying from benign activity.",
            )
        )
    elif event_type == "possible_fall_distress":
        pts = 8 if duration_sec >= 90 else (4 if duration_sec >= 45 else 1)
        factors.append(
            ScoreFactor("Immobility Duration", f"{duration_sec}s", pts, "Extended immobility escalates medical urgency.")
        )
    elif event_type == "camera_health_issue":
        pts = (7 if duration_sec >= 600 else 1) + (4 if camera_status == "offline" else 0)
        factors.append(
            ScoreFactor(
                "Feed Outage SLA (FR-7)",
                f"{camera_status} ({duration_sec}s)",
                pts,
                "Ticket raised only when outage exceeds 600 seconds.",
            )
        )
    elif event_type != "normal_transaction":
        pts = 7 if duration_sec >= 600 else (5 if duration_sec >= 240 else 3)
        if event_type == "crowd_gathering" and people_count >= 6:
            pts += 3
        factors.append(ScoreFactor("Dwell & Occupancy", f"{duration_sec}s / {people_count}p", pts, "Duration & crowd density."))

    # Site context modifiers
    if event_type != "normal_transaction":
        risk_pts = 7 if risk_tier == "High" else (4 if risk_tier == "Medium" else 1)
        factors.append(ScoreFactor("Site Risk Tier", risk_tier, risk_pts, "Business-assigned ATM location risk."))
        guard_pts = 1 if guard_on_site else 5
        factors.append(
            ScoreFactor(
                "Guard Coverage",
                "On-Site Guard" if guard_on_site else "Unguarded",
                guard_pts,
                "Unguarded sites require faster central desk dispatch.",
            )
        )

    if after_hours:
        ah_pts = 14 if event_type == "normal_transaction" else 6
        factors.append(
            ScoreFactor("After-Hours Schedule", f"Outside {operating_hours}", ah_pts, "Cross-checked with ATM schedule.")
        )
    elif late_night and event_type != "normal_transaction":
        factors.append(ScoreFactor("Late-Night Window", "22:00-06:00", 4, "Elevated nocturnal risk."))

    priority = max(0, min(100, sum(f.points for f in factors)))

    if event_type == "normal_transaction":
        severity = "None"
    elif event_type == "camera_health_issue":
        severity = "Low"
    elif event_type in ("possible_fall_distress", "vandalism_attempt"):
        severity = "Critical"
    elif event_type in ("after_hours_presence", "camera_obstruction", "unattended_object"):
        severity = "High"
    else:
        severity = "High" if priority >= 72 else "Medium"

    meets_physical = True
    if policy.get("physical"):
        if event_type == "camera_obstruction":
            meets_physical = frame_brightness <= 0.18 and motion_score <= 0.08
        elif event_type == "vandalism_attempt":
            meets_physical = motion_score >= 0.30 or model_confidence >= 0.85
        elif event_type == "after_hours_presence":
            meets_physical = after_hours

    should_alert = (
        event_type != "normal_transaction"
        and severity in ("High", "Critical")
        and model_confidence >= policy["min_confidence"]
        and duration_sec >= policy["min_duration_sec"]
        and meets_physical
    )

    top_str = ", ".join(f"{f.signal} ({f.points:+d})" for f in sorted(factors, key=lambda x: x.points, reverse=True)[:3])
    explanation = f"Score {priority}/100 [{severity}] driven by {top_str}."

    return ScoringResult(
        priority_score=priority,
        predicted_severity=severity,
        should_alert=should_alert,
        derived_after_hours=after_hours,
        factors=factors,
        explanation=explanation,
    )


def tune_thresholds_from_feedback(
    current_policies: Dict[str, Dict],
    feedback_stats: Dict[str, Tuple[int, int]],
) -> Dict[str, Dict]:
    """
    FR-10 Weekly Feedback Loop:
    feedback_stats maps event_type -> (confirmed_count, false_positive_count).
    Tightens confidence gate by +0.03 if FPR > 25%; relaxes slightly for life-safety if FPR < 10%.
    """
    updated = {k: dict(v) for k, v in current_policies.items()}
    for event_type, (confirmed, fp) in feedback_stats.items():
        total = confirmed + fp
        if total < 5 or event_type not in updated:
            continue
        fpr = fp / total
        if fpr > 0.25:
            updated[event_type]["min_confidence"] = round(min(0.88, updated[event_type]["min_confidence"] + 0.03), 2)
        elif fpr < 0.10 and event_type == "possible_fall_distress":
            updated[event_type]["min_confidence"] = round(max(0.45, updated[event_type]["min_confidence"] - 0.02), 2)
    return updated
