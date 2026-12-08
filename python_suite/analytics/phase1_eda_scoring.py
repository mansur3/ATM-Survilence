"""
Meridian Sentinel — Phase 1 Exploratory Data Analysis, Severity Classifier & Drift Simulation
Tasks 6-11 + Stretch Goal (Brightness Distribution Drift KS-Test).
Runs directly on atm_surveillance_events.csv and atm_configuration.csv.
"""

from datetime import datetime
import pathlib
import sys
import numpy as np
import pandas as pd
from scipy.stats import ks_2samp
from sklearn.metrics import classification_report, confusion_matrix

sys.path.append(str(pathlib.Path(__file__).resolve().parents[1] / "backend"))
from scoring import DEFAULT_POLICY, is_after_hours, score_event  # noqa: E402


SEVERITY_CLASSES = ["None", "Low", "Medium", "High", "Critical"]


def run_phase1_analysis(events_csv: str, config_csv: str) -> None:
    events = pd.read_csv(events_csv)
    atms = pd.read_csv(config_csv)
    events["timestamp_dt"] = pd.to_datetime(events["timestamp"])

    # Task 6: Dataset Profiling
    print("=== TASK 6: DATASET PROFILE ===")
    print(f"Total rows: {len(events)} | ATMs: {len(atms)} | Date span: {events['timestamp'].min()} -> {events['timestamp'].max()}")
    print("\nMissing values per column:")
    print(events.isna().sum()[events.isna().sum() > 0])
    print("\nEvent mix:")
    print(events["event_type"].value_counts())

    # Task 7: Join to ATM config & verify derived after-hours flag
    df = events.merge(atms, on="atm_id", how="left")
    df["derived_after_hours"] = df.apply(
        lambda r: is_after_hours(r["timestamp_dt"].to_pydatetime(), r["operating_hours"]), axis=1
    )
    discrepancies = df[
        ((df["event_type"] == "after_hours_presence") & (~df["derived_after_hours"]))
        | ((df["event_type"] != "after_hours_presence") & (df["derived_after_hours"]))
    ]
    print("\n=== TASK 7: AFTER-HOURS CROSS-CHECK DISCREPANCIES ===")
    print(discrepancies[["event_id", "atm_id", "timestamp", "operating_hours", "event_type", "alert_raised"]])

    # Task 8: Alert Quality & Response Time Distribution
    print("\n=== TASK 8: ALERT QUALITY BY EVENT TYPE ===")
    raised = df[df["alert_raised"] == 1]
    quality = (
        raised.groupby("event_type")
        .agg(
            alerts=("event_id", "count"),
            confirmed=("operator_decision", lambda s: (s == "confirmed_incident").sum()),
            false_positives=("operator_decision", lambda s: (s == "false_positive").sum()),
            median_response_sec=("response_time_sec", "median"),
        )
        .assign(precision=lambda x: (x["confirmed"] / x["alerts"]).round(3))
    )
    print(quality)

    # Task 9 & 10: Explainable Severity Scoring + Baseline Classifier Evaluation
    scored_rows = [
        score_event(
            event_type=r["event_type"],
            timestamp=r["timestamp_dt"].to_pydatetime(),
            duration_sec=int(r["duration_sec"]),
            people_count=int(r["people_count"]),
            model_confidence=float(r["model_confidence"]),
            frame_brightness=float(r["frame_brightness"]),
            motion_score=float(r["motion_score"]),
            camera_status=str(r["camera_status"]),
            operating_hours=str(r["operating_hours"]),
            risk_tier=str(r["risk_tier"]),
            guard_on_site=bool(r["guard_on_site_flag"]),
            policy_overrides=DEFAULT_POLICY,
        )
        for _, r in df.iterrows()
    ]
    df["priority_score"] = [s.priority_score for s in scored_rows]
    df["predicted_severity"] = [s.predicted_severity for s in scored_rows]
    df["recommended_alert"] = [s.should_alert for s in scored_rows]

    print("\n=== TASK 10: PER-CLASS PRECISION / RECALL / F1 ===")
    print(
        classification_report(
            df["severity_ground_truth"],
            df["predicted_severity"],
            labels=SEVERITY_CLASSES,
            digits=3,
            zero_division=0,
        )
    )
    print("Confusion Matrix (rows=Actual, cols=Predicted):")
    print(pd.DataFrame(confusion_matrix(df["severity_ground_truth"], df["predicted_severity"], labels=SEVERITY_CLASSES), index=SEVERITY_CLASSES, columns=SEVERITY_CLASSES))

    # Stretch Goal: Brightness Drift Simulation via Two-Sample KS Test
    print("\n=== STRETCH GOAL: BRIGHTNESS DRIFT DETECTION (KS-TEST) ===")
    baseline_brightness = df["frame_brightness"].to_numpy()
    for shift in [0.0, -0.08, -0.18, -0.28]:
        drifted = np.clip(baseline_brightness + shift, 0.0, 1.0)
        ks_stat, p_val = ks_2samp(baseline_brightness, drifted)
        status = "DRIFT ALERT (Retrain/Recalibrate)" if p_val < 0.01 else "NOMINAL"
        print(f"Shift {shift:+.2f} -> mean={drifted.mean():.3f} | KS={ks_stat:.3f} | p={p_val:.5f} | {status}")


if __name__ == "__main__":
    root = pathlib.Path(__file__).resolve().parents[2]
    run_phase1_analysis(
        str(root / "public/assets/aistudio/atm_surveillance_events_2e4570d6.csv"),
        str(root / "public/assets/aistudio/atm_configuration_e124895b.csv"),
    )
