"""
Meridian Sentinel — PostgreSQL SQLAlchemy 2.0 ORM Models
Supports FR-1 through FR-10 with tamper-evident audit logging and multi-camera incident correlation.
"""

from datetime import datetime
from typing import List, Optional
from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    pass


class AtmConfiguration(Base):
    __tablename__ = "atm_configuration"

    atm_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    city: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    locality: Mapped[str] = mapped_column(String(128), nullable=False)
    location_type: Mapped[str] = mapped_column(String(64), nullable=False)
    operating_hours: Mapped[str] = mapped_column(String(32), nullable=False)
    risk_tier: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    camera_count: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    camera_resolution: Mapped[str] = mapped_column(String(16), nullable=False, default="1080p")
    guard_on_site_flag: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    events: Mapped[List["SurveillanceEvent"]] = relationship(back_populates="atm")


class SurveillanceEvent(Base):
    __tablename__ = "surveillance_events"

    event_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    timestamp: Mapped[datetime] = mapped_column(DateTime, nullable=False, index=True)
    atm_id: Mapped[str] = mapped_column(ForeignKey("atm_configuration.atm_id"), nullable=False, index=True)
    camera_id: Mapped[str] = mapped_column(String(48), nullable=False, index=True)
    event_type: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    duration_sec: Mapped[int] = mapped_column(Integer, nullable=False)
    people_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    model_confidence: Mapped[float] = mapped_column(Float, nullable=False)
    frame_brightness: Mapped[float] = mapped_column(Float, nullable=False)
    motion_score: Mapped[float] = mapped_column(Float, nullable=False)
    camera_status: Mapped[str] = mapped_column(String(32), nullable=False, default="online")
    derived_after_hours: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    priority_score: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    predicted_severity: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    severity_ground_truth: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    alert_raised: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    evidence_clip_uri: Mapped[Optional[str]] = mapped_column(String(256), nullable=True)
    explainability_json: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    incident_id: Mapped[Optional[str]] = mapped_column(ForeignKey("incidents.incident_id"), nullable=True, index=True)

    atm: Mapped["AtmConfiguration"] = relationship(back_populates="events")
    incident: Mapped[Optional["Incident"]] = relationship(back_populates="events")

    __table_args__ = (
        Index("ix_events_atm_type_time", "atm_id", "event_type", "timestamp"),
    )


class Incident(Base):
    __tablename__ = "incidents"

    incident_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    atm_id: Mapped[str] = mapped_column(ForeignKey("atm_configuration.atm_id"), nullable=False, index=True)
    event_type: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    correlated_cameras: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    suppressed_duplicates: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    first_seen: Mapped[datetime] = mapped_column(DateTime, nullable=False, index=True)
    last_seen: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    priority_score: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    severity: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="open", index=True)
    operator_decision: Mapped[str] = mapped_column(String(32), nullable=False, default="not_reviewed")
    operator_reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    operator_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    response_time_sec: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    evidence_clip_uri: Mapped[Optional[str]] = mapped_column(String(256), nullable=True)
    retention_until: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    legal_hold: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    events: Mapped[List["SurveillanceEvent"]] = relationship(back_populates="incident")


class ThresholdPolicy(Base):
    __tablename__ = "threshold_policies"

    event_type: Mapped[str] = mapped_column(String(64), primary_key=True)
    min_confidence: Mapped[float] = mapped_column(Float, nullable=False)
    min_duration_sec: Mapped[int] = mapped_column(Integer, nullable=False)
    require_physical_corroboration: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=datetime.utcnow)
    updated_by: Mapped[str] = mapped_column(String(64), nullable=False, default="system")


class CameraHealthTicket(Base):
    __tablename__ = "camera_health_tickets"

    ticket_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    atm_id: Mapped[str] = mapped_column(ForeignKey("atm_configuration.atm_id"), nullable=False, index=True)
    camera_id: Mapped[str] = mapped_column(String(48), nullable=False)
    issue_type: Mapped[str] = mapped_column(String(64), nullable=False)
    duration_sec: Mapped[int] = mapped_column(Integer, nullable=False)
    priority: Mapped[str] = mapped_column(String(8), nullable=False, default="P2")
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="open")
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=datetime.utcnow)


class AuditLog(Base):
    __tablename__ = "audit_logs"

    audit_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    timestamp: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=datetime.utcnow, index=True)
    actor: Mapped[str] = mapped_column(String(64), nullable=False)
    role: Mapped[str] = mapped_column(String(32), nullable=False)
    action: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    target_id: Mapped[str] = mapped_column(String(64), nullable=False)
    details: Mapped[str] = mapped_column(Text, nullable=False)
    prev_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    entry_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
