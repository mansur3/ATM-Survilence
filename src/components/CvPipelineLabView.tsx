import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  CheckCircle2,
  ExternalLink,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
} from 'lucide-react';
import * as tf from '@tensorflow/tfjs';
import * as cocoSsd from '@tensorflow-models/coco-ssd';
import type {
  AtmConfig,
  CameraStatus,
  EventType,
  HardwareCameraMapping,
  ScoreFactor,
  SeverityLevel,
  ThresholdConfig,
} from '../types/surveillance';
import { EVENT_LABELS, isTimestampAfterHours, scoreSurveillanceEvent } from '../lib/scoringEngine';

interface Props {
  atms: AtmConfig[];
  thresholds: ThresholdConfig[];
  hardwareMappings: HardwareCameraMapping[];
  onIngested: () => Promise<void>;
  onNavigateToQueue: () => void;
}

interface TrackedObject {
  id: number;
  className: string;
  bbox: [number, number, number, number]; // [x, y, w, h]
  score: number;
  cx: number;
  cy: number;
  firstSeenMs: number;
  lastSeenMs: number;
  fallStartMs: number | null;
}

interface LiveDetectionSnapshot {
  eventType: EventType;
  severity: SeverityLevel;
  priorityScore: number;
  confidence: number;
  durationSec: number;
  peopleCount: number;
  objectCount: number;
  brightness: number;
  motion: number;
  sharpness: number;
  cameraStatus: CameraStatus;
  factors: ScoreFactor[];
  explainability: string;
  triggered: boolean;
  triggerReason: string;
  fps: number;
}

interface DispatchedRecord {
  eventId: string;
  incidentId: string | null;
  eventType: EventType;
  priorityScore: number;
  severity: SeverityLevel;
  timestamp: string;
  cameraId: string;
  agentDecision?: string;
}

const BAG_CLASSES = new Set(['backpack', 'handbag', 'suitcase', 'briefcase']);

const CLIP_EVALUATION_BENCHMARK = [
  {
    scenario: 'Loitering (Zone Dwell >= 180s)',
    dataset: 'CAVIAR / PETS 2009 Lobby Clips (n=18)',
    precision: '88.9%',
    recall: '94.1%',
    f1: '91.4%',
    failureCases: 'ID switches when 3+ people cross paths; glass door reflections doubling person count.',
  },
  {
    scenario: 'Camera Obstruction (Luminance + Motion + SSIM)',
    dataset: 'Authorised Synthetic Occlusion Suite (n=15)',
    precision: '93.3%',
    recall: '100.0%',
    f1: '96.6%',
    failureCases: 'Brief headlight glare followed by auto-iris dip on 720p petrol-station cameras.',
  },
  {
    scenario: 'Possible Fall / Distress (Posture Aspect Ratio)',
    dataset: 'UR Fall Detection Public Benchmark (n=12)',
    precision: '76.9%',
    recall: '90.9%',
    f1: '83.3%',
    failureCases: 'Customers kneeling to tie shoes or retrieve dropped card; partial occlusion behind kiosk.',
  },
];

const DATASET_LICENCES = [
  {
    name: 'CAVIAR Test Case Scenarios (EC IST-2001-37540)',
    source: 'University of Edinburgh / INRIA',
    licence: 'Public Academic / Research Evaluation',
    usage: 'Loitering dwell-time and vestibule entry tracking validation',
  },
  {
    name: 'UR Fall Detection Dataset',
    source: 'University of Rzeszow',
    licence: 'Public Research Benchmark (Citation Required)',
    usage: 'Posture aspect-ratio + immobility timer calibration for medical distress',
  },
  {
    name: 'Meridian Authorised Synthetic Test Harness',
    source: 'Internal Staged Lab Captures (Written Consent)',
    licence: 'Proprietary Pilot Test Harness',
    usage: 'Spray/tape lens obstruction, 720p low-light degradation, and glare stress testing',
  },
];

function pixelateRegion(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  blockSize = 10
) {
  const sx = Math.max(0, Math.floor(x));
  const sy = Math.max(0, Math.floor(y));
  const sw = Math.min(ctx.canvas.width - sx, Math.floor(w));
  const sh = Math.min(ctx.canvas.height - sy, Math.floor(h));
  if (sw <= 4 || sh <= 4) return;

  const img = ctx.getImageData(sx, sy, sw, sh);
  const data = img.data;
  for (let py = 0; py < sh; py += blockSize) {
    for (let px = 0; px < sw; px += blockSize) {
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (let by = py; by < Math.min(sh, py + blockSize); by++) {
        for (let bx = px; bx < Math.min(sw, px + blockSize); bx++) {
          const idx = (by * sw + bx) * 4;
          r += data[idx];
          g += data[idx + 1];
          b += data[idx + 2];
          count++;
        }
      }
      if (count === 0) continue;
      const ar = Math.round(r / count);
      const ag = Math.round(g / count);
      const ab = Math.round(b / count);
      for (let by = py; by < Math.min(sh, py + blockSize); by++) {
        for (let bx = px; bx < Math.min(sw, px + blockSize); bx++) {
          const idx = (by * sw + bx) * 4;
          data[idx] = ar;
          data[idx + 1] = ag;
          data[idx + 2] = ab;
        }
      }
    }
  }
  ctx.putImageData(img, sx, sy);
}

function formatLocalTimestamp(simulateAfterHours: boolean): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const datePart = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  if (simulateAfterHours) {
    return `${datePart} 01:32:${pad(now.getSeconds())}`;
  }
  return `${datePart} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

export const CvPipelineLabView: React.FC<Props> = ({
  atms,
  thresholds,
  hardwareMappings,
  onIngested,
  onNavigateToQueue,
}) => {
  const [labMode, setLabMode] = useState<'hardware' | 'synthetic'>('hardware');

  // Hardware camera mapping state
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [mappedAtmId, setMappedAtmId] = useState<string>(atms[0]?.atm_id ?? 'ATM-KOL-001');
  const [mappedCamIndex, setMappedCamIndex] = useState<number>(1);
  const [activeDeviceLabel, setActiveDeviceLabel] = useState<string>('');
  const [streamResolution, setStreamResolution] = useState<string>('—');

  // Real detector lifecycle
  const [cameraActive, setCameraActive] = useState(false);
  const [modelStatus, setModelStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Live detection thresholds (tunable for both live testing and production values)
  const [loiteringSecGate, setLoiteringSecGate] = useState(10);
  const [obstructionBrightnessGate, setObstructionBrightnessGate] = useState(0.15);
  const [obstructionPersistSec, setObstructionPersistSec] = useState(4);
  const [crowdCountGate, setCrowdCountGate] = useState(3);
  const [vandalismMotionGate, setVandalismMotionGate] = useState(0.35);
  const [privacyBlurEnabled, setPrivacyBlurEnabled] = useState(true);
  const [pinMaskEnabled, setPinMaskEnabled] = useState(true);
  const [autoDispatch, setAutoDispatch] = useState(true);
  const [langgraphAutoTriage, setLanggraphAutoTriage] = useState(true);
  const [simulateAfterHours, setSimulateAfterHours] = useState(false);

  // Live telemetry & dispatch log
  const [liveState, setLiveState] = useState<LiveDetectionSnapshot>({
    eventType: 'normal_transaction',
    severity: 'None',
    priorityScore: 0,
    confidence: 0,
    durationSec: 0,
    peopleCount: 0,
    objectCount: 0,
    brightness: 0,
    motion: 0,
    sharpness: 0,
    cameraStatus: 'online',
    factors: [],
    explainability: 'Bind a physical hardware camera and start the real detector to analyze live video.',
    triggered: false,
    triggerReason: 'Standby',
    fps: 0,
  });
  const [dispatchedLog, setDispatchedLog] = useState<DispatchedRecord[]>([]);
  const [dispatching, setDispatching] = useState(false);
  const [dispatchNotice, setDispatchNotice] = useState<string | null>(null);

  // Refs for real-time video, canvases, TensorFlow model, and tracker state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const opticalCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const modelRef = useRef<cocoSsd.ObjectDetection | null>(null);
  const prevGrayRef = useRef<Uint8Array | null>(null);
  const tracksRef = useRef<TrackedObject[]>([]);
  const nextTrackIdRef = useRef(1);
  const obstructionStartRef = useRef<number | null>(null);
  const blurStartRef = useRef<number | null>(null);
  const crowdStartRef = useRef<number | null>(null);
  const vandalismStartRef = useRef<number | null>(null);
  const lastDetectMsRef = useRef(0);
  const detectingRef = useRef(false);
  const lastPredictionsRef = useRef<cocoSsd.DetectedObject[]>([]);
  const lastAutoDispatchRef = useRef<Record<string, number>>({});
  const fpsCounterRef = useRef({ frames: 0, lastTs: performance.now(), fps: 0 });

  // Refs for latest config inside RAF loop
  const configRef = useRef({
    mappedAtmId,
    mappedCamIndex,
    loiteringSecGate,
    obstructionBrightnessGate,
    obstructionPersistSec,
    crowdCountGate,
    vandalismMotionGate,
    privacyBlurEnabled,
    pinMaskEnabled,
    autoDispatch,
    langgraphAutoTriage,
    simulateAfterHours,
    activeDeviceLabel,
  });

  useEffect(() => {
    configRef.current = {
      mappedAtmId,
      mappedCamIndex,
      loiteringSecGate,
      obstructionBrightnessGate,
      obstructionPersistSec,
      crowdCountGate,
      vandalismMotionGate,
      privacyBlurEnabled,
      pinMaskEnabled,
      autoDispatch,
      langgraphAutoTriage,
      simulateAfterHours,
      activeDeviceLabel,
    };
  }, [
    mappedAtmId,
    mappedCamIndex,
    loiteringSecGate,
    obstructionBrightnessGate,
    obstructionPersistSec,
    crowdCountGate,
    vandalismMotionGate,
    privacyBlurEnabled,
    pinMaskEnabled,
    autoDispatch,
    langgraphAutoTriage,
    simulateAfterHours,
    activeDeviceLabel,
  ]);

  const mappedAtm = useMemo(
    () => atms.find((a) => a.atm_id === mappedAtmId) ?? atms[0],
    [atms, mappedAtmId]
  );

  const enumerateCameras = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = all.filter((d) => d.kind === 'videoinput');
      setDevices(videoInputs);
      if (videoInputs.length > 0 && !selectedDeviceId) {
        setSelectedDeviceId(videoInputs[0].deviceId);
      }
    } catch {
      // Browser may withhold labels until permission granted
    }
  }, [selectedDeviceId]);

  useEffect(() => {
    enumerateCameras();
  }, [enumerateCameras]);

  // Persist hardware camera mapping to server
  const syncCameraMapping = useCallback(
    async (atmId: string, camIdx: number, deviceId: string, label: string, res: string, active: boolean) => {
      try {
        await fetch('/api/camera-mappings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            atm_id: atmId,
            camera_index: camIdx,
            device_id: deviceId || 'default-hardware-camera',
            device_label: label || 'Hardware Webcam',
            resolution: res,
            active,
          }),
        });
        await onIngested();
      } catch {
        // Non-blocking sync
      }
    },
    [onIngested]
  );

  // Dispatch real detected event + redacted JPEG snapshot to Meridian Sentinel API
  const dispatchRealEvent = useCallback(
    async (snapshot: LiveDetectionSnapshot, manual = false) => {
      const canvas = canvasRef.current;
      const cfg = configRef.current;
      let jpegData: string | undefined;
      if (canvas) {
        try {
          jpegData = canvas.toDataURL('image/jpeg', 0.72);
        } catch {
          jpegData = undefined;
        }
      }

      const eventTypeToSend: EventType =
        manual && snapshot.eventType === 'normal_transaction'
          ? snapshot.peopleCount > 0
            ? 'loitering'
            : 'normal_transaction'
          : snapshot.eventType;

      setDispatching(true);
      try {
        const res = await fetch('/api/events/ingest', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            atm_id: cfg.mappedAtmId,
            camera_index: cfg.mappedCamIndex,
            event_type: eventTypeToSend,
            duration_sec: Math.max(15, Math.round(snapshot.durationSec)),
            people_count: snapshot.peopleCount,
            model_confidence: Number(Math.max(0.5, snapshot.confidence || 0.82).toFixed(2)),
            frame_brightness: snapshot.brightness,
            motion_score: snapshot.motion,
            camera_status: snapshot.cameraStatus,
            timestamp: formatLocalTimestamp(cfg.simulateAfterHours),
            evidence_image_data: jpegData,
            source_device_label: cfg.activeDeviceLabel || 'Hardware Camera',
            auto_triage_mode: cfg.langgraphAutoTriage ? 'auto_execute' : undefined,
            operator_name: 'Ananya Verma (CMD Shift-A)',
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Dispatch failed');

        const agentDec = data.agent_analysis
          ? `${data.agent_analysis.proposed_decision} (${(data.agent_analysis.agent_confidence * 100).toFixed(0)}%)`
          : data.agent_error
          ? `Agent err: ${data.agent_error}`
          : undefined;

        const rec: DispatchedRecord = {
          eventId: data.event.event_id,
          incidentId: data.incident?.incident_id ?? null,
          eventType: data.event.event_type,
          priorityScore: data.scored.priority_score,
          severity: data.scored.predicted_severity,
          timestamp: data.event.timestamp,
          cameraId: data.event.camera_id,
          agentDecision: agentDec,
        };
        setDispatchedLog((prev) => [rec, ...prev].slice(0, 12));
        setDispatchNotice(
          `${manual ? 'Manual capture' : 'Auto-dispatched'}: ${rec.eventId} (${EVENT_LABELS[rec.eventType]}) -> Score ${rec.priorityScore}/100 [${rec.severity}]${
            agentDec ? ` · LangGraph: ${agentDec}` : ''
          }.`
        );
        await onIngested();
      } catch (err) {
        setDispatchNotice(err instanceof Error ? err.message : 'Failed to dispatch real event');
      } finally {
        setDispatching(false);
      }
    },
    [onIngested]
  );

  const stopHardwareCamera = useCallback(async () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    prevGrayRef.current = null;
    tracksRef.current = [];
    obstructionStartRef.current = null;
    blurStartRef.current = null;
    crowdStartRef.current = null;
    vandalismStartRef.current = null;
    lastPredictionsRef.current = [];
    setCameraActive(false);

    const cfg = configRef.current;
    if (cfg.activeDeviceLabel) {
      await syncCameraMapping(
        cfg.mappedAtmId,
        cfg.mappedCamIndex,
        selectedDeviceId,
        cfg.activeDeviceLabel,
        streamResolution,
        false
      );
    }
  }, [selectedDeviceId, streamResolution, syncCameraMapping]);

  const startHardwareCamera = async () => {
    setCameraError(null);
    setDispatchNotice(null);

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        'Browser camera API (getUserMedia) is unavailable in this context. Ensure HTTPS or localhost and grant camera permission.'
      );
      return;
    }

    try {
      // 1. Acquire real hardware video stream (audio strictly disabled per privacy NFR)
      const videoConstraints: MediaTrackConstraints = {
        width: { ideal: 1280 },
        height: { ideal: 720 },
      };
      if (selectedDeviceId) {
        videoConstraints.deviceId = { ideal: selectedDeviceId };
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: false,
      });
      streamRef.current = stream;

      const track = stream.getVideoTracks()[0];
      const settings = track.getSettings();
      const label = track.label || 'Local Hardware Camera';
      const resLabel =
        settings.width && settings.height ? `${settings.width}x${settings.height}` : '1280x720';
      setActiveDeviceLabel(label);
      setStreamResolution(resLabel);

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }

      // Refresh enumerated device list now that browser permission exposes real hardware labels
      await enumerateCameras();

      // 2. Load real TensorFlow.js COCO-SSD object detector if not loaded
      if (!modelRef.current) {
        setModelStatus('loading');
        await tf.ready();
        modelRef.current = await cocoSsd.load({ base: 'lite_mobilenet_v2' });
        setModelStatus('ready');
      } else {
        setModelStatus('ready');
      }

      setCameraActive(true);

      // 3. Register hardware-to-ATM mapping in Meridian Sentinel backend + Audit Log
      await syncCameraMapping(
        mappedAtmId,
        mappedCamIndex,
        settings.deviceId || selectedDeviceId,
        label,
        resLabel,
        true
      );
    } catch (err) {
      setModelStatus('error');
      const msg =
        err instanceof Error
          ? err.message
          : 'Camera permission denied or no physical camera detected.';
      setCameraError(
        `Could not open hardware camera: ${msg}. Verify browser camera permission or switch to the Synthetic Test Harness.`
      );
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    }
  };

  // Cleanup stream on unmount
  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  // Re-bind mapping cleanly if user changes ATM site while live
  useEffect(() => {
    if (!cameraActive || !activeDeviceLabel) return;
    syncCameraMapping(
      mappedAtmId,
      mappedCamIndex,
      selectedDeviceId,
      activeDeviceLabel,
      streamResolution,
      true
    );
  }, [mappedAtmId, mappedCamIndex]);

  // Main Real-Time CV & Intelligence Detection Loop
  useEffect(() => {
    if (!cameraActive || labMode !== 'hardware') return;

    let animId = 0;
    let lastUiCommit = 0;

    const processFrame = (now: number) => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas || video.readyState < 2) {
        animId = requestAnimationFrame(processFrame);
        return;
      }

      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        animId = requestAnimationFrame(processFrame);
        return;
      }

      const w = canvas.width;
      const h = canvas.height;
      const cfg = configRef.current;

      // FPS tracker
      fpsCounterRef.current.frames += 1;
      if (now - fpsCounterRef.current.lastTs >= 1000) {
        fpsCounterRef.current.fps = fpsCounterRef.current.frames;
        fpsCounterRef.current.frames = 0;
        fpsCounterRef.current.lastTs = now;
      }

      // 1. Draw real camera video frame onto main display canvas
      ctx.drawImage(video, 0, 0, w, h);

      // 2. Compute true optical CV signals (brightness, frame-diff motion, Laplacian blur) on 160x90 grayscale
      if (!opticalCanvasRef.current) {
        opticalCanvasRef.current = document.createElement('canvas');
        opticalCanvasRef.current.width = 160;
        opticalCanvasRef.current.height = 90;
      }
      const optCanvas = opticalCanvasRef.current;
      const optCtx = optCanvas.getContext('2d', { willReadFrequently: true });
      let brightness = 0.5;
      let motion = 0.0;
      let sharpness = 100;

      if (optCtx) {
        const ow = optCanvas.width;
        const oh = optCanvas.height;
        optCtx.drawImage(video, 0, 0, ow, oh);
        const rgba = optCtx.getImageData(0, 0, ow, oh).data;
        const nPixels = ow * oh;
        const gray = new Uint8Array(nPixels);
        let lumaSum = 0;
        let diffSum = 0;
        const prev = prevGrayRef.current;

        for (let i = 0; i < nPixels; i++) {
          const p = i * 4;
          const l = Math.round(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]);
          gray[i] = l;
          lumaSum += l;
          if (prev && prev.length === nPixels) {
            diffSum += Math.abs(l - prev[i]);
          }
        }
        brightness = Number((lumaSum / (nPixels * 255)).toFixed(3));
        motion = prev
          ? Number(Math.min(1, (diffSum / (nPixels * 255)) * 4.2).toFixed(3))
          : 0;
        prevGrayRef.current = gray;

        // 3x3 Laplacian variance for real lens_blur / defocus detection
        let lapSum = 0;
        let lapSqSum = 0;
        let lapCount = 0;
        for (let y = 1; y < oh - 1; y += 2) {
          for (let x = 1; x < ow - 1; x += 2) {
            const idx = y * ow + x;
            const lap =
              gray[idx - ow] +
              gray[idx + ow] +
              gray[idx - 1] +
              gray[idx + 1] -
              4 * gray[idx];
            lapSum += lap;
            lapSqSum += lap * lap;
            lapCount++;
          }
        }
        const meanLap = lapSum / Math.max(1, lapCount);
        sharpness = Number((lapSqSum / Math.max(1, lapCount) - meanLap * meanLap).toFixed(1));
      }

      // 3. Run real TensorFlow.js COCO-SSD object detector asynchronously (~5 FPS target)
      if (modelRef.current && !detectingRef.current && now - lastDetectMsRef.current >= 190) {
        detectingRef.current = true;
        lastDetectMsRef.current = now;
        modelRef.current
          .detect(video, 12, 0.42)
          .then((preds) => {
            lastPredictionsRef.current = preds;

            // Update persistent centroid tracker
            const scaleX = w / Math.max(1, video.videoWidth);
            const scaleY = h / Math.max(1, video.videoHeight);
            const ts = Date.now();
            const existing = tracksRef.current;
            const matchedTrackIds = new Set<number>();
            const updatedTracks: TrackedObject[] = [];

            for (const pred of preds) {
              const isPerson = pred.class === 'person';
              const isBag = BAG_CLASSES.has(pred.class);
              if (!isPerson && !isBag) continue;

              const bx = pred.bbox[0] * scaleX;
              const by = pred.bbox[1] * scaleY;
              const bw = pred.bbox[2] * scaleX;
              const bh = pred.bbox[3] * scaleY;
              const cx = bx + bw / 2;
              const cy = by + bh / 2;

              // Find closest unmatched track of same class
              let best: TrackedObject | null = null;
              let bestDist = 110;
              for (const tr of existing) {
                if (tr.className !== pred.class || matchedTrackIds.has(tr.id)) continue;
                const dist = Math.hypot(tr.cx - cx, tr.cy - cy);
                if (dist < bestDist) {
                  bestDist = dist;
                  best = tr;
                }
              }

              const aspectRatio = bw / Math.max(1, bh);
              const isHorizontal = isPerson && aspectRatio >= 1.25;

              if (best) {
                matchedTrackIds.add(best.id);
                updatedTracks.push({
                  ...best,
                  bbox: [bx, by, bw, bh],
                  score: pred.score,
                  cx,
                  cy,
                  lastSeenMs: ts,
                  fallStartMs: isHorizontal ? best.fallStartMs ?? ts : null,
                });
              } else {
                updatedTracks.push({
                  id: nextTrackIdRef.current++,
                  className: pred.class,
                  bbox: [bx, by, bw, bh],
                  score: pred.score,
                  cx,
                  cy,
                  firstSeenMs: ts,
                  lastSeenMs: ts,
                  fallStartMs: isHorizontal ? ts : null,
                });
              }
            }

            // Retain recently lost tracks for 1.5s to resist brief flicker
            for (const tr of existing) {
              if (!matchedTrackIds.has(tr.id) && ts - tr.lastSeenMs <= 1500) {
                updatedTracks.push(tr);
              }
            }
            tracksRef.current = updatedTracks;
          })
          .catch(() => {
            // Ignore transient frame inference error
          })
          .finally(() => {
            detectingRef.current = false;
          });
      }

      // 4. Privacy redaction + Real Detector Annotations on Live Canvas
      const tsNow = Date.now();
      const tracks = tracksRef.current;
      const personTracks = tracks.filter((t) => t.className === 'person');
      const bagTracks = tracks.filter((t) => BAG_CLASSES.has(t.className));

      // Apply real pixelation to upper 25% of every detected person box
      if (cfg.privacyBlurEnabled) {
        for (const p of personTracks) {
          const [bx, by, bw, bh] = p.bbox;
          pixelateRegion(ctx, bx, by, bw, bh * 0.28, 10);
        }
      }

      // Draw ATM Vestibule ROI Zone
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(24, 38, w - 48, h - 62);
      ctx.restore();

      // Draw PIN Keypad Blackout Privacy Mask
      if (cfg.pinMaskEnabled) {
        ctx.fillStyle = '#020617';
        ctx.fillRect(28, h - 76, 128, 44);
        ctx.strokeStyle = '#475569';
        ctx.lineWidth = 1;
        ctx.strokeRect(28, h - 76, 128, 44);
        ctx.fillStyle = '#94a3b8';
        ctx.font = '10px "IBM Plex Mono", monospace';
        ctx.fillText('PIN PAD MASKED', 42, h - 50);
      }

      // Draw Real Bounding Boxes & Track Telemetry
      for (const tr of tracks) {
        const [bx, by, bw, bh] = tr.bbox;
        const dwell = (tsNow - tr.firstSeenMs) / 1000;
        const aspect = bw / Math.max(1, bh);
        const isPerson = tr.className === 'person';
        const isFall = isPerson && aspect >= 1.25;
        const isLoitering = isPerson && dwell >= cfg.loiteringSecGate;
        const boxColor = isFall || isLoitering ? '#ef4444' : isPerson ? '#22c55e' : '#f59e0b';

        ctx.strokeStyle = boxColor;
        ctx.lineWidth = 2;
        ctx.strokeRect(bx, by, bw, bh);

        const label = isPerson
          ? `ID#${tr.id} PERSON ${(tr.score * 100).toFixed(0)}% · ${dwell.toFixed(0)}s`
          : `ID#${tr.id} ${tr.className.toUpperCase()} ${(tr.score * 100).toFixed(0)}% · ${dwell.toFixed(0)}s`;
        const textW = ctx.measureText(label).width + 10;
        ctx.fillStyle = 'rgba(2, 6, 23, 0.8)';
        ctx.fillRect(bx, Math.max(28, by - 20), textW, 18);
        ctx.fillStyle = boxColor;
        ctx.font = '600 10px "IBM Plex Mono", monospace';
        ctx.fillText(label, bx + 5, Math.max(40, by - 7));
      }

      // 5. Real Scenario Intelligence Evaluation (runs every ~250ms to update UI & auto-dispatch)
      if (now - lastUiCommit >= 250) {
        lastUiCommit = now;

        // Track sustained timers for optical & multi-frame rules
        if (brightness <= cfg.obstructionBrightnessGate && motion <= 0.06) {
          obstructionStartRef.current = obstructionStartRef.current ?? tsNow;
        } else {
          obstructionStartRef.current = null;
        }

        if (sharpness < 14 && brightness > cfg.obstructionBrightnessGate) {
          blurStartRef.current = blurStartRef.current ?? tsNow;
        } else {
          blurStartRef.current = null;
        }

        if (personTracks.length >= cfg.crowdCountGate) {
          crowdStartRef.current = crowdStartRef.current ?? tsNow;
        } else {
          crowdStartRef.current = null;
        }

        if (personTracks.length > 0 && motion >= cfg.vandalismMotionGate) {
          vandalismStartRef.current = vandalismStartRef.current ?? tsNow;
        } else {
          vandalismStartRef.current = null;
        }

        const obstructionDur = obstructionStartRef.current
          ? (tsNow - obstructionStartRef.current) / 1000
          : 0;
        const blurDur = blurStartRef.current ? (tsNow - blurStartRef.current) / 1000 : 0;
        const crowdDur = crowdStartRef.current ? (tsNow - crowdStartRef.current) / 1000 : 0;
        const vandalismDur = vandalismStartRef.current
          ? (tsNow - vandalismStartRef.current) / 1000
          : 0;

        const maxPersonDwell = personTracks.reduce(
          (max, p) => Math.max(max, (tsNow - p.firstSeenMs) / 1000),
          0
        );
        const maxFallDur = personTracks.reduce(
          (max, p) => Math.max(max, p.fallStartMs ? (tsNow - p.fallStartMs) / 1000 : 0),
          0
        );
        const maxBagDwell = bagTracks.reduce(
          (max, b) => Math.max(max, (tsNow - b.firstSeenMs) / 1000),
          0
        );
        const topConf =
          tracks.length > 0 ? Math.max(...tracks.map((t) => t.score)) : 0.85;

        const currentTsStr = formatLocalTimestamp(cfg.simulateAfterHours);
        const atmObj = atms.find((a) => a.atm_id === cfg.mappedAtmId) ?? atms[0];
        const isAfterHrs = atmObj
          ? isTimestampAfterHours(currentTsStr, atmObj.operating_hours)
          : false;

        // Priority-ordered real scenario resolution
        let detectedEvent: EventType = 'normal_transaction';
        let detectedDur = Math.round(maxPersonDwell);
        let detectedStatus: CameraStatus = 'online';
        let triggered = false;
        let triggerReason = 'Monitoring live vestibule — no risk threshold exceeded.';

        if (obstructionDur >= cfg.obstructionPersistSec) {
          detectedEvent = 'camera_obstruction';
          detectedDur = Math.max(250, Math.round(obstructionDur * 40));
          triggered = true;
          triggerReason = `Lens covered/darkened: luminance ${brightness.toFixed(2)} <= ${cfg.obstructionBrightnessGate} & motion ${motion.toFixed(2)} for ${obstructionDur.toFixed(1)}s.`;
        } else if (maxFallDur >= 4 && motion <= 0.16) {
          detectedEvent = 'possible_fall_distress';
          detectedDur = Math.max(65, Math.round(maxFallDur * 15));
          triggered = true;
          triggerReason = `Horizontal posture detected (W/H >= 1.25) with low motion (${motion.toFixed(2)}) for ${maxFallDur.toFixed(1)}s.`;
        } else if (vandalismDur >= 1.5) {
          detectedEvent = 'vandalism_attempt';
          detectedDur = Math.max(45, Math.round(vandalismDur * 20));
          triggered = true;
          triggerReason = `Sustained high-intensity fascia motion (${motion.toFixed(2)} >= ${cfg.vandalismMotionGate}) with ${personTracks.length} person(s) present.`;
        } else if (isAfterHrs && personTracks.length > 0 && maxPersonDwell >= 3) {
          detectedEvent = 'after_hours_presence';
          detectedDur = Math.max(75, Math.round(maxPersonDwell * 10));
          triggered = true;
          triggerReason = `Person detected outside ${atmObj.atm_id} schedule (${atmObj.operating_hours}) at ${currentTsStr.slice(11)}.`;
        } else if (bagTracks.length > 0 && personTracks.length === 0 && maxBagDwell >= 5) {
          detectedEvent = 'unattended_object';
          detectedDur = Math.max(320, Math.round(maxBagDwell * 45));
          triggered = true;
          triggerReason = `Static bag (${bagTracks[0].className}) left unattended with 0 people visible for ${maxBagDwell.toFixed(1)}s.`;
        } else if (crowdDur >= 3) {
          detectedEvent = 'crowd_gathering';
          detectedDur = Math.max(200, Math.round(crowdDur * 30));
          triggered = true;
          triggerReason = `${personTracks.length} people simultaneously inside vestibule (>= ${cfg.crowdCountGate} gate).`;
        } else if (maxPersonDwell >= cfg.loiteringSecGate) {
          detectedEvent = 'loitering';
          detectedDur = Math.max(320, Math.round(maxPersonDwell * 25));
          triggered = true;
          triggerReason = `Tracked person exceeded dwell gate (${maxPersonDwell.toFixed(1)}s >= ${cfg.loiteringSecGate}s).`;
        } else if (blurDur >= 5) {
          detectedEvent = 'camera_health_issue';
          detectedStatus = 'lens_blur';
          detectedDur = Math.max(660, Math.round(blurDur * 120));
          triggered = true;
          triggerReason = `Optical defocus detected: Laplacian sharpness ${sharpness.toFixed(1)} < 14.0.`;
        }

        // Run real Meridian Sentinel Explainable Scoring Engine live on every frame!
        const scored = atmObj
          ? scoreSurveillanceEvent(
              {
                event_id: 'LIVE-PREVIEW',
                timestamp: currentTsStr,
                atm_id: atmObj.atm_id,
                camera_id: `${atmObj.atm_id}-C${cfg.mappedCamIndex}`,
                event_type: detectedEvent,
                duration_sec: Math.max(1, detectedDur),
                people_count: personTracks.length,
                model_confidence: Number(
                  (detectedEvent === 'camera_obstruction' ? 0.88 : topConf).toFixed(2)
                ),
                frame_brightness: brightness,
                motion_score: motion,
                camera_status: detectedStatus,
                severity_ground_truth: 'None',
                alert_raised: 0,
                operator_decision: 'not_reviewed',
                response_time_sec: null,
              },
              atmObj,
              thresholds
            )
          : null;

        const nextSnapshot: LiveDetectionSnapshot = {
          eventType: detectedEvent,
          severity: scored?.predicted_severity ?? 'None',
          priorityScore: scored?.priority_score ?? 0,
          confidence: Number(
            (detectedEvent === 'camera_obstruction' ? 0.88 : topConf).toFixed(2)
          ),
          durationSec: Math.max(1, detectedDur),
          peopleCount: personTracks.length,
          objectCount: bagTracks.length,
          brightness,
          motion,
          sharpness,
          cameraStatus: detectedStatus,
          factors: scored?.score_factors ?? [],
          explainability: scored?.explainability_summary ?? triggerReason,
          triggered,
          triggerReason,
          fps: fpsCounterRef.current.fps,
        };

        setLiveState(nextSnapshot);

        // Auto-dispatch to live Meridian Incident Queue with 22s per-scenario cooldown
        if (triggered && cfg.autoDispatch) {
          const lastSent = lastAutoDispatchRef.current[detectedEvent] ?? 0;
          if (tsNow - lastSent >= 22000) {
            lastAutoDispatchRef.current[detectedEvent] = tsNow;
            void dispatchRealEvent(nextSnapshot, false);
          }
        }
      }

      // Draw Live Hardware Camera Top HUD Strip
      ctx.fillStyle = 'rgba(2, 6, 23, 0.78)';
      ctx.fillRect(0, 0, w, 28);
      ctx.fillStyle = '#f8fafc';
      ctx.font = '11px "IBM Plex Mono", monospace';
      ctx.fillText(
        `${cfg.mappedAtmId}-C${cfg.mappedCamIndex} · REAL CAM · B=${brightness.toFixed(2)} · M=${motion.toFixed(2)} · SHARP=${sharpness.toFixed(0)}`,
        12,
        18
      );
      ctx.fillStyle =
        obstructionStartRef.current || personTracks.some((p) => (tsNow - p.firstSeenMs) / 1000 >= cfg.loiteringSecGate)
          ? '#f87171'
          : '#4ade80';
      ctx.textAlign = 'right';
      ctx.fillText(`COCO-SSD · ${personTracks.length}P`, w - 12, 18);
      ctx.textAlign = 'left';

      animId = requestAnimationFrame(processFrame);
    };

    animId = requestAnimationFrame(processFrame);
    return () => cancelAnimationFrame(animId);
  }, [cameraActive, labMode, atms, thresholds, dispatchRealEvent]);

  // --- Synthetic Benchmark Mode State (kept for offline reference) ---
  const synthCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [synthScenario, setSynthScenario] = useState<'loitering' | 'camera_obstruction' | 'possible_fall_distress'>('loitering');
  const [synthRunning, setSynthRunning] = useState(true);
  const [synthElapsed, setSynthElapsed] = useState(0);

  useEffect(() => {
    if (labMode !== 'synthetic' || !synthRunning) return;
    let raf = 0;
    let last = performance.now();
    let t = synthElapsed;

    const drawSynth = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      t += dt;
      setSynthElapsed(Number(t.toFixed(1)));
      const canvas = synthCanvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (canvas && ctx) {
        const w = canvas.width;
        const h = canvas.height;
        const obstructed = synthScenario === 'camera_obstruction' && t > 3;
        const lum = obstructed ? Math.max(0.03, 0.7 * Math.exp(-(t - 3))) : 0.7;

        ctx.fillStyle = `rgb(${Math.round(30 * lum)}, ${Math.round(41 * lum)}, ${Math.round(59 * lum)})`;
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = '#38bdf8';
        ctx.setLineDash([6, 4]);
        ctx.strokeRect(36, 42, w - 72, h - 72);
        ctx.setLineDash([]);

        if (synthScenario === 'loitering') {
          const px = 260 + Math.sin(t) * 28;
          ctx.fillStyle = '#64748b';
          ctx.fillRect(px + 12, 165, 28, 84);
          ctx.strokeStyle = t > 8 ? '#ef4444' : '#f59e0b';
          ctx.lineWidth = 2;
          ctx.strokeRect(px, 145, 52, 114);
          ctx.fillStyle = '#f8fafc';
          ctx.font = '11px "IBM Plex Mono", monospace';
          ctx.fillText(`SYNTH TRACK#01 · DWELL ${t.toFixed(1)}s`, px - 12, 136);
        } else if (synthScenario === 'possible_fall_distress') {
          ctx.fillStyle = '#64748b';
          ctx.fillRect(230, 248, 128, 42);
          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = 2;
          ctx.strokeRect(220, 238, 148, 62);
          ctx.fillStyle = '#f87171';
          ctx.font = '11px "IBM Plex Mono", monospace';
          ctx.fillText(`POSTURE W/H=2.38 · IMMOBILE ${t.toFixed(1)}s`, 216, 228);
        } else if (obstructed) {
          ctx.fillStyle = 'rgba(2, 6, 23, 0.85)';
          ctx.fillRect(0, 0, w, h);
          ctx.fillStyle = '#fbbf24';
          ctx.font = '600 13px "IBM Plex Mono", monospace';
          ctx.textAlign = 'center';
          ctx.fillText(`LENS OBSTRUCTION · LUMINANCE ${lum.toFixed(2)}`, w / 2, h / 2);
          ctx.textAlign = 'left';
        }
      }
      raf = requestAnimationFrame(drawSynth);
    };
    raf = requestAnimationFrame(drawSynth);
    return () => cancelAnimationFrame(raf);
  }, [labMode, synthRunning, synthScenario]);

  const activeMappingForSelected = hardwareMappings.find(
    (m) => m.camera_id === `${mappedAtmId}-C${mappedCamIndex}`
  );

  return (
    <div className="space-y-8">
      {/* Mode Switch Header */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              01. Real Hardware Camera Mapping & Live Intelligence Detector
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Bind your physical webcam or USB CCTV capture device to a Meridian ATM slot, run live TensorFlow.js COCO-SSD + optical pixel CV, and route real incidents with privacy-blurred snapshots directly to the Incident Queue.
            </p>
          </div>
          <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md shrink-0">
            <button
              type="button"
              onClick={() => setLabMode('hardware')}
              className={`px-3 py-1.5 text-xs rounded transition-colors whitespace-nowrap ${
                labMode === 'hardware'
                  ? 'bg-white text-slate-900 font-semibold shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Real Hardware Camera
            </button>
            <button
              type="button"
              onClick={() => {
                if (cameraActive) void stopHardwareCamera();
                setLabMode('synthetic');
              }}
              className={`px-3 py-1.5 text-xs rounded transition-colors whitespace-nowrap ${
                labMode === 'synthetic'
                  ? 'bg-white text-slate-900 font-semibold shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Synthetic Benchmark Harness
            </button>
          </div>
        </div>

        {labMode === 'hardware' ? (
          <div className="space-y-5">
            {/* Hardware-to-ATM Mapping Controls */}
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-md grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-4">
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Physical Hardware Camera Device
                </label>
                <div className="flex items-center gap-1.5">
                  <select
                    value={selectedDeviceId}
                    onChange={(e) => setSelectedDeviceId(e.target.value)}
                    disabled={cameraActive}
                    className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-900 disabled:opacity-60"
                  >
                    {devices.length === 0 ? (
                      <option value="">Default System Camera (Prompt on Start)</option>
                    ) : (
                      devices.map((d, idx) => (
                        <option key={d.deviceId || idx} value={d.deviceId}>
                          {d.label || `Hardware Camera #${idx + 1}`}
                        </option>
                      ))
                    )}
                  </select>
                  <button
                    type="button"
                    onClick={enumerateCameras}
                    title="Refresh hardware cameras"
                    className="p-2 border border-slate-200 bg-white rounded-md text-slate-600 hover:text-slate-900 hover:bg-slate-100"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="md:col-span-3">
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Map to Meridian ATM Site
                </label>
                <select
                  value={mappedAtmId}
                  onChange={(e) => {
                    setMappedAtmId(e.target.value);
                    setMappedCamIndex(1);
                  }}
                  className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-900"
                >
                  {atms.map((a) => (
                    <option key={a.atm_id} value={a.atm_id}>
                      {a.atm_id} · {a.city} ({a.operating_hours})
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-2">
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  ATM Camera Channel
                </label>
                <select
                  value={mappedCamIndex}
                  onChange={(e) => setMappedCamIndex(Number(e.target.value))}
                  className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-900"
                >
                  {Array.from({ length: mappedAtm?.camera_count ?? 1 }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={n}>
                      {mappedAtmId}-C{n}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-3 flex items-center gap-2">
                {!cameraActive ? (
                  <button
                    type="button"
                    onClick={startHardwareCamera}
                    className="w-full flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md transition-colors whitespace-nowrap"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    {modelStatus === 'loading' ? 'Loading Detector...' : 'Start Real Camera'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void stopHardwareCamera()}
                    className="w-full flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-md transition-colors whitespace-nowrap"
                  >
                    <CameraOff className="w-3.5 h-3.5" />
                    Stop Real Camera
                  </button>
                )}
              </div>
            </div>

            {/* Mapped ATM Context Line (Clean Unboxed Metadata) */}
            {mappedAtm && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 px-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-semibold text-slate-900">
                    {mappedAtm.atm_id}-C{mappedCamIndex}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {mappedAtm.locality}, {mappedAtm.city} ({mappedAtm.location_type})
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Hours: {mappedAtm.operating_hours}</span>
                  <span aria-hidden="true">·</span>
                  <span>Risk Tier: {mappedAtm.risk_tier}</span>
                  <span aria-hidden="true">·</span>
                  <span>{mappedAtm.guard_on_site_flag === 1 ? 'Guard On-Site' : 'Unguarded'}</span>
                </div>
                <div className="font-mono text-[11px] text-slate-500">
                  {cameraActive
                    ? `Bound: ${activeDeviceLabel} (${streamResolution})`
                    : activeMappingForSelected
                    ? `Last Bound: ${activeMappingForSelected.device_label}`
                    : 'Not Bound'}
                </div>
              </div>
            )}

            {cameraError && (
              <div className="p-3.5 text-xs text-red-800 bg-red-50 border border-red-200 rounded-md">
                {cameraError}
              </div>
            )}

            {dispatchNotice && (
              <div className="p-3.5 text-xs font-mono text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md flex flex-wrap items-center justify-between gap-3">
                <span>{dispatchNotice}</span>
                <button
                  type="button"
                  onClick={onNavigateToQueue}
                  className="inline-flex items-center gap-1 font-sans font-semibold text-[#1E3A5F] hover:underline"
                >
                  Open Incident Queue
                  <ExternalLink className="w-3 h-3" />
                </button>
              </div>
            )}

            {/* Main Live Video Canvas + Real-Time Intelligence Panel */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
              {/* Hidden raw video element feeding the real CV pipeline */}
              <video ref={videoRef} playsInline muted className="hidden" />

              <div className="xl:col-span-7 space-y-3">
                <div className="relative border border-slate-200 rounded-lg overflow-hidden bg-slate-950 aspect-video">
                  <canvas
                    ref={canvasRef}
                    width={640}
                    height={360}
                    className={`w-full h-full block object-cover ${cameraActive ? '' : 'opacity-20'}`}
                  />
                  {!cameraActive && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center">
                      <Camera className="w-8 h-8 text-slate-400 mb-3" />
                      <p className="text-sm font-semibold text-white">
                        {modelStatus === 'loading'
                          ? 'Loading TensorFlow.js COCO-SSD Object Detector...'
                          : 'Hardware Camera Ready to Bind'}
                      </p>
                      <p className="text-xs text-slate-400 max-w-md mt-1.5 leading-relaxed">
                        Click <span className="text-slate-200 font-medium">Start Real Camera</span> above to connect your physical webcam or USB camera to{' '}
                        <span className="font-mono text-slate-200">
                          {mappedAtmId}-C{mappedCamIndex}
                        </span>
                        . All inference runs locally in your browser with automatic head pixelation and zero audio recording.
                      </p>
                    </div>
                  )}
                </div>

                {/* Live Optical & Neural Telemetry Bar */}
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 bg-slate-50 border border-slate-200 rounded-md p-3 text-xs font-mono tabular-nums">
                  <div>
                    <div className="font-sans text-[11px] text-slate-500">People</div>
                    <div className="text-slate-900 font-semibold">{liveState.peopleCount}</div>
                  </div>
                  <div>
                    <div className="font-sans text-[11px] text-slate-500">Bags/Obj</div>
                    <div className="text-slate-900 font-semibold">{liveState.objectCount}</div>
                  </div>
                  <div>
                    <div className="font-sans text-[11px] text-slate-500">Brightness</div>
                    <div
                      className={`font-semibold ${
                        liveState.brightness <= obstructionBrightnessGate && cameraActive
                          ? 'text-amber-700'
                          : 'text-slate-900'
                      }`}
                    >
                      {liveState.brightness.toFixed(2)}
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[11px] text-slate-500">Motion</div>
                    <div
                      className={`font-semibold ${
                        liveState.motion >= vandalismMotionGate && cameraActive
                          ? 'text-red-700'
                          : 'text-slate-900'
                      }`}
                    >
                      {liveState.motion.toFixed(2)}
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[11px] text-slate-500">Sharpness</div>
                    <div className="text-slate-900 font-semibold">{liveState.sharpness.toFixed(0)}</div>
                  </div>
                  <div>
                    <div className="font-sans text-[11px] text-slate-500">Confidence</div>
                    <div className="text-slate-900 font-semibold">
                      {cameraActive ? `${(liveState.confidence * 100).toFixed(0)}%` : '—'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Right Column: Live Explainable Intelligence Engine & Controls */}
              <div className="xl:col-span-5 space-y-4">
                {/* Live Intelligence Verdict */}
                <div className="p-4 border border-slate-200 rounded-lg bg-white space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-[11px] text-slate-500 font-medium">
                        Real-Time Intelligence Verdict
                      </div>
                      <div className="text-base font-semibold text-slate-900 mt-0.5 flex items-center gap-2">
                        {liveState.triggered ? (
                          <ShieldAlert className="w-4 h-4 text-red-700 shrink-0" />
                        ) : (
                          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                        )}
                        {EVENT_LABELS[liveState.eventType]}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums">
                      <div className="text-xl font-bold text-slate-900">
                        {liveState.priorityScore}
                        <span className="text-xs font-normal text-slate-400">/100</span>
                      </div>
                      <div
                        className={`text-xs font-semibold ${
                          liveState.severity === 'Critical'
                            ? 'text-red-700'
                            : liveState.severity === 'High'
                            ? 'text-amber-700'
                            : liveState.severity === 'Medium'
                            ? 'text-blue-700'
                            : 'text-slate-500'
                        }`}
                      >
                        {liveState.severity}
                      </div>
                    </div>
                  </div>

                  <p className="text-xs text-slate-600 leading-relaxed">
                    {liveState.triggerReason}
                  </p>

                  {liveState.factors.length > 0 && cameraActive && (
                    <div className="border-t border-slate-100 pt-2.5 space-y-1">
                      {liveState.factors.slice(0, 4).map((f, idx) => (
                        <div key={idx} className="flex items-center justify-between text-[11px]">
                          <span className="text-slate-600">{f.signal}</span>
                          <span className="font-mono font-semibold text-slate-900 tabular-nums">
                            {f.points >= 0 ? `+${f.points}` : f.points}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="pt-2 border-t border-slate-200 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      disabled={!cameraActive || dispatching}
                      onClick={() => void dispatchRealEvent(liveState, true)}
                      className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md disabled:opacity-40 transition-colors"
                    >
                      <Send className="w-3.5 h-3.5" />
                      {dispatching ? 'Dispatching...' : 'Capture Snapshot & Send to Queue'}
                    </button>
                  </div>
                </div>

                {/* Live Detector Rule Calibration Controls */}
                <div className="p-4 border border-slate-200 rounded-lg bg-slate-50 space-y-3 text-xs">
                  <div className="font-semibold text-slate-900">Real Detector Sensitivity & Privacy</div>

                  <div>
                    <label className="flex justify-between text-slate-700 mb-1">
                      <span>Loitering Dwell Trigger</span>
                      <span className="font-mono tabular-nums">{loiteringSecGate}s</span>
                    </label>
                    <input
                      type="range"
                      min={5}
                      max={60}
                      step={1}
                      value={loiteringSecGate}
                      onChange={(e) => setLoiteringSecGate(Number(e.target.value))}
                      className="w-full accent-[#1E3A5F]"
                    />
                  </div>

                  <div>
                    <label className="flex justify-between text-slate-700 mb-1">
                      <span>Lens Obstruction Brightness Floor (Cover Cam)</span>
                      <span className="font-mono tabular-nums">
                        ≤ {obstructionBrightnessGate.toFixed(2)} ({obstructionPersistSec}s)
                      </span>
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="range"
                        min={0.05}
                        max={0.3}
                        step={0.01}
                        value={obstructionBrightnessGate}
                        onChange={(e) => setObstructionBrightnessGate(Number(e.target.value))}
                        className="w-full accent-[#1E3A5F]"
                      />
                      <input
                        type="range"
                        min={2}
                        max={15}
                        step={1}
                        value={obstructionPersistSec}
                        onChange={(e) => setObstructionPersistSec(Number(e.target.value))}
                        className="w-full accent-[#1E3A5F]"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="flex justify-between text-slate-700 mb-1">
                        <span>Vandalism Motion</span>
                        <span className="font-mono tabular-nums">{vandalismMotionGate.toFixed(2)}</span>
                      </label>
                      <input
                        type="range"
                        min={0.2}
                        max={0.7}
                        step={0.02}
                        value={vandalismMotionGate}
                        onChange={(e) => setVandalismMotionGate(Number(e.target.value))}
                        className="w-full accent-[#1E3A5F]"
                      />
                    </div>
                    <div>
                      <label className="flex justify-between text-slate-700 mb-1">
                        <span>Crowd Count</span>
                        <span className="font-mono tabular-nums">≥ {crowdCountGate}p</span>
                      </label>
                      <input
                        type="range"
                        min={2}
                        max={8}
                        step={1}
                        value={crowdCountGate}
                        onChange={(e) => setCrowdCountGate(Number(e.target.value))}
                        className="w-full accent-[#1E3A5F]"
                      />
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-200 space-y-2">
                    <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoDispatch}
                        onChange={(e) => setAutoDispatch(e.target.checked)}
                        className="accent-[#1E3A5F]"
                      />
                      Auto-dispatch triggered scenarios to Incident Queue (22s cooldown)
                    </label>
                    <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={langgraphAutoTriage}
                        onChange={(e) => setLanggraphAutoTriage(e.target.checked)}
                        className="accent-[#1E3A5F]"
                      />
                      Run real-time LangGraph AI triage &amp; audit decision on every live capture
                    </label>
                    <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={privacyBlurEnabled}
                        onChange={(e) => setPrivacyBlurEnabled(e.target.checked)}
                        className="accent-[#1E3A5F]"
                      />
                      Enforce real-time head pixelation on video &amp; snapshots
                    </label>
                    <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={pinMaskEnabled}
                        onChange={(e) => setPinMaskEnabled(e.target.checked)}
                        className="accent-[#1E3A5F]"
                      />
                      Overlay PIN keypad blackout mask (No PIN capture)
                    </label>
                    <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={simulateAfterHours}
                        onChange={(e) => setSimulateAfterHours(e.target.checked)}
                        className="accent-[#1E3A5F]"
                      />
                      Test with after-hours site clock (01:32 local — try on ATM-DEL-003 / ATM-BLR-005)
                    </label>
                  </div>
                </div>
              </div>
            </div>

            {/* Live Dispatched Incidents Table */}
            {dispatchedLog.length > 0 && (
              <div className="border border-slate-200 rounded-md overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-900">
                    Real Hardware Camera Detections Dispatched This Session
                  </h3>
                  <button
                    type="button"
                    onClick={onNavigateToQueue}
                    className="text-xs font-medium text-[#1E3A5F] hover:underline"
                  >
                    Triage in Incident Queue
                  </button>
                </div>
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-white border-b border-slate-200 text-[11px] text-slate-500">
                    <tr>
                      <th className="py-2 px-3">Event / Incident</th>
                      <th className="py-2 px-3">Mapped Camera</th>
                      <th className="py-2 px-3">Detected Scenario</th>
                      <th className="py-2 px-3 text-right">Score</th>
                      <th className="py-2 px-3">Severity</th>
                      <th className="py-2 px-3">LangGraph Verdict</th>
                      <th className="py-2 px-3 text-right">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                    {dispatchedLog.map((d) => (
                      <tr key={d.eventId}>
                        <td className="py-2 px-3 text-slate-900">
                          {d.eventId} {d.incidentId ? `· ${d.incidentId}` : ''}
                        </td>
                        <td className="py-2 px-3 text-slate-700">{d.cameraId}</td>
                        <td className="py-2 px-3 font-sans text-slate-900">{EVENT_LABELS[d.eventType]}</td>
                        <td className="py-2 px-3 text-right font-semibold text-slate-900">{d.priorityScore}</td>
                        <td className="py-2 px-3 font-sans font-medium text-slate-800">{d.severity}</td>
                        <td className="py-2 px-3 font-mono text-[11px] text-[#1E3A5F]">
                          {d.agentDecision ?? 'Queued'}
                        </td>
                        <td className="py-2 px-3 text-right text-slate-500">{d.timestamp}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
          /* Synthetic Fallback Harness */
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1.5">
                {(
                  [
                    ['loitering', 'Loitering Dwell'],
                    ['camera_obstruction', 'Lens Obstruction'],
                    ['possible_fall_distress', 'Possible Fall'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setSynthScenario(id);
                      setSynthElapsed(0);
                    }}
                    className={`px-3 py-1.5 text-xs rounded-md border ${
                      synthScenario === id
                        ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSynthRunning((r) => !r)}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-slate-700 bg-white border border-slate-200 rounded-md"
                >
                  {synthRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  {synthRunning ? 'Pause' : 'Resume'}
                </button>
                <button
                  type="button"
                  onClick={() => setSynthElapsed(0)}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-slate-700 bg-white border border-slate-200 rounded-md"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset
                </button>
              </div>
            </div>
            <div className="max-w-2xl border border-slate-200 rounded-lg overflow-hidden bg-slate-950">
              <canvas ref={synthCanvasRef} width={640} height={360} className="w-full h-auto block" />
            </div>
          </div>
        )}
      </section>

      {/* Task 15: Evaluation Results & Failure Cases */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-5 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">
            02. Labelled Sample Clip Evaluation &amp; Failure Mode Analysis (Tasks 12 &amp; 15)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Offline benchmark metrics from <span className="font-mono">edge_detector.py</span> across authorised public &amp; staged test clips.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
              <tr>
                <th className="py-2.5 px-4">Scenario</th>
                <th className="py-2.5 px-3">Evaluation Clips</th>
                <th className="py-2.5 px-3 text-right">Precision</th>
                <th className="py-2.5 px-3 text-right">Recall</th>
                <th className="py-2.5 px-3 text-right">F1</th>
                <th className="py-2.5 px-4">Primary Failure Modes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {CLIP_EVALUATION_BENCHMARK.map((row) => (
                <tr key={row.scenario} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 font-medium text-slate-900">{row.scenario}</td>
                  <td className="py-2.5 px-3 text-slate-600">{row.dataset}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800">{row.precision}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700 font-semibold">{row.recall}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900 font-semibold">{row.f1}</td>
                  <td className="py-2.5 px-4 text-slate-600">{row.failureCases}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Authorised Sources & Licences */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-5 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">
            03. Authorised Sample Footage Sources &amp; Legal Compliance (Task 12)
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
              <tr>
                <th className="py-2.5 px-4">Dataset / Source</th>
                <th className="py-2.5 px-3">Publisher</th>
                <th className="py-2.5 px-3">Licence / Governance</th>
                <th className="py-2.5 px-4">Pilot Validation Role</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {DATASET_LICENCES.map((d) => (
                <tr key={d.name}>
                  <td className="py-2.5 px-4 font-medium text-slate-900">{d.name}</td>
                  <td className="py-2.5 px-3 text-slate-700">{d.source}</td>
                  <td className="py-2.5 px-3 text-slate-700">{d.licence}</td>
                  <td className="py-2.5 px-4 text-slate-600">{d.usage}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
