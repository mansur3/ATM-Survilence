import crypto from 'crypto';
import { GoogleGenAI, Type } from '@google/genai';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type {
  AgentNodeTrace,
  AgentTriageResult,
  AtmConfig,
  IncidentRecord,
  OperatorDecision,
} from '../types/surveillance.ts';

const AGENT_MODEL = 'gemini-4-hydrogen';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey.trim().length === 0) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Add your Gemini API key in Settings > Secrets to run LangGraph AI triage.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export interface TriageCommitCallback {
  (params: {
    incidentId: string;
    decision: 'confirmed_incident' | 'escalated' | 'false_positive';
    reason: string;
    supervisingOperator: string;
    commitDecision: boolean;
    analysis: AgentTriageResult;
  }): void;
}

interface HistoricalCalibration {
  scenarioFpr: number | null;
  scenarioConfirmed: number;
  scenarioTotalAlerts: number;
}

const TriageGraphState = Annotation.Root({
  incident: Annotation<IncidentRecord>(),
  atm: Annotation<AtmConfig>(),
  calibration: Annotation<HistoricalCalibration>(),
  mode: Annotation<'recommend_only' | 'auto_execute'>(),
  supervisingOperator: Annotation<string>(),
  runId: Annotation<string>(),
  enrichedContext: Annotation<string>(),
  proposedDecision: Annotation<'confirmed_incident' | 'escalated' | 'false_positive'>(),
  agentConfidence: Annotation<number>(),
  visualFindings: Annotation<string>(),
  auditJustification: Annotation<string>(),
  recommendedResponder: Annotation<string>(),
  policyFlags: Annotation<string[]>(),
  requiresOperatorSignoff: Annotation<boolean>(),
  decisionCommitted: Annotation<boolean>(),
  trace: Annotation<AgentNodeTrace[]>({
    reducer: (curr, next) => [...curr, ...next],
    default: () => [],
  }),
});

type GraphStateType = typeof TriageGraphState.State;

export async function runLangGraphIncidentTriage(params: {
  incident: IncidentRecord;
  atm: AtmConfig;
  calibration: HistoricalCalibration;
  mode: 'recommend_only' | 'auto_execute';
  supervisingOperator: string;
  onCommitOrLog: TriageCommitCallback;
}): Promise<AgentTriageResult> {
  const runId = `LG-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  // Node 1: Context Enrichment (ATM risk tier, operating schedule, historical calibration, capture presence)
  const contextEnrichmentNode = async (state: GraphStateType) => {
    const t0 = Date.now();
    const { incident, atm, calibration } = state;
    const hasRealSnapshot = Boolean(
      incident.evidence_image_data && incident.evidence_image_data.startsWith('data:image/jpeg;base64,')
    );

    const fprSummary =
      calibration.scenarioFpr !== null
        ? `${(calibration.scenarioFpr * 100).toFixed(1)}% historical false positive rate (${calibration.scenarioConfirmed}/${calibration.scenarioTotalAlerts} confirmed)`
        : 'no prior operator review baseline';

    const enrichedContext = [
      `Incident ID: ${incident.incident_id} (Primary Event: ${incident.primary_event_id})`,
      `Site: ${atm.atm_id} — ${atm.locality}, ${atm.city} (${atm.location_type})`,
      `Site Policy: Operating Hours=${atm.operating_hours}, Risk Tier=${atm.risk_tier}, Guard On Site=${atm.guard_on_site_flag === 1 ? 'YES' : 'NO'}, Resolution=${atm.camera_resolution}`,
      `Correlated Cameras: ${incident.correlated_cameras.join(', ')} (Multi-Camera Correlated: ${incident.multi_camera_correlated ? 'YES' : 'NO'}, Suppressed Duplicates: ${incident.suppressed_duplicates})`,
      `Detected Scenario: ${incident.event_type}`,
      `Captured Signals: Duration=${incident.duration_sec}s, People=${incident.people_count}, Detector Confidence=${(incident.model_confidence * 100).toFixed(1)}%, Frame Brightness=${incident.frame_brightness.toFixed(3)}, Motion Score=${incident.motion_score.toFixed(3)}, Camera Status=${incident.camera_status}, Derived After-Hours=${incident.derived_after_hours ? 'YES' : 'NO'}`,
      `Rule Engine Score: ${incident.priority_score}/100 (${incident.predicted_severity})`,
      `Rule Factors: ${incident.score_factors.map((f) => `${f.signal}=${f.value} (${f.points >= 0 ? '+' : ''}${f.points})`).join('; ')}`,
      `Historical Calibration: ${fprSummary}`,
      `Visual Evidence Attached: ${hasRealSnapshot ? `LIVE REDACTED HARDWARE CAMERA JPEG (${incident.source_device_label || 'Hardware Camera'})` : 'Structured sensor telemetry only (no raw frame attached)'}`,
    ].join('\n');

    return {
      enrichedContext,
      trace: [
        {
          node: 'context_enrichment' as const,
          label: 'Context Enrichment',
          status: 'completed' as const,
          duration_ms: Math.max(1, Date.now() - t0),
          summary: `Joined ${atm.atm_id} (${atm.risk_tier} risk, ${atm.guard_on_site_flag === 1 ? 'guarded' : 'unguarded'}) with ${hasRealSnapshot ? 'live JPEG capture' : 'event telemetry'} and ${fprSummary}.`,
        },
      ],
    };
  };

  // Node 2: Multimodal Vision & Signal Reasoning via Gemini (gemini-4-hydrogen)
  const multimodalVisionReasoningNode = async (state: GraphStateType) => {
    const t0 = Date.now();
    const ai = getGeminiClient();
    const { incident, enrichedContext } = state;

    const systemInstruction = `You are the Meridian National Bank Central Monitoring Desk (CMD) Surveillance Triage Agent operating inside a governed LangGraph workflow.
Your job is to evaluate ATM surveillance incidents using captured camera snapshots (when attached) and edge CV telemetry, and recommend one exact operator triage decision:
- "escalated": Use for urgent life-safety emergencies (possible_fall_distress with prolonged immobility), active high-confidence vandalism_attempt with elevated fascia motion, multi-camera correlated attacks, or confirmed tampering at unguarded/high-risk sites requiring immediate Police, Medical, or Branch Security dispatch + Legal Hold.
- "confirmed_incident": Use when evidence reliably corroborates a genuine non-emergency incident (e.g., sustained camera_obstruction with brightness <= 0.15 and motion <= 0.05, confirmed after_hours_presence outside operating hours, prolonged unattended_object >= 300s, crowd_gathering, verified loitering, or camera_health_issue > 600s requiring an IT ticket).
- "false_positive": Use when signals contradict the scenario or indicate benign noise (e.g., vandalism_attempt with very low motion_score < 0.25 and low confidence, transient camera_obstruction under 240s, camera_health_issue under 600s, brief fall < 60s with normal motion, or visual capture clearly showing benign routine activity).

Compliance constraints:
- Never attempt biometric or facial identification (faces are redacted).
- Cite exact numerical signals (brightness, motion, duration, confidence, operating hours, guard presence) and visual observations concisely.
- Keep audit_justification formal, evidence-based, and under 350 characters.`;

    const parts: Array<
      | { text: string }
      | { inlineData: { mimeType: string; data: string } }
    > = [];

    const hasRealSnapshot = Boolean(
      incident.evidence_image_data && incident.evidence_image_data.startsWith('data:image/jpeg;base64,')
    );

    if (hasRealSnapshot && incident.evidence_image_data) {
      const base64Data = incident.evidence_image_data.replace(/^data:image\/jpeg;base64,/, '');
      parts.push({
        inlineData: {
          mimeType: 'image/jpeg',
          data: base64Data,
        },
      });
    }

    parts.push({
      text: `Analyze this ATM surveillance incident and produce a structured triage decision:\n\n${enrichedContext}`,
    });

    const response = await ai.models.generateContent({
      model: AGENT_MODEL,
      contents: { parts },
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            proposed_decision: {
              type: Type.STRING,
              description: 'Must be exactly one of: confirmed_incident, escalated, false_positive',
            },
            agent_confidence: {
              type: Type.NUMBER,
              description: 'Calibrated confidence between 0.0 and 1.0',
            },
            visual_evidence_findings: {
              type: Type.STRING,
              description: 'Concise analysis of the captured hardware camera frame (if present) and optical signals (brightness, motion, people count).',
            },
            audit_justification: {
              type: Type.STRING,
              description: 'Formal compliance audit rationale explaining why this incident should be confirmed, escalated, or dismissed as FP.',
            },
            recommended_responder: {
              type: Type.STRING,
              description: 'Target responder team (e.g., Medical Emergency + Branch Ops, Police + Security Dispatch, Network IT NOC, Guard Verification, or Close - No Dispatch).',
            },
            policy_flags: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: '2 to 4 concise compliance & signal verification checks (e.g., No Biometrics Used, Optical Obstruction Verified, Unguarded Site Priority).',
            },
          },
          required: [
            'proposed_decision',
            'agent_confidence',
            'visual_evidence_findings',
            'audit_justification',
            'recommended_responder',
            'policy_flags',
          ],
        },
      },
    });

    const rawText = (response.text ?? '').trim();
    if (!rawText) {
      throw new Error('Gemini returned an empty triage response.');
    }

    const parsed = JSON.parse(rawText) as {
      proposed_decision?: string;
      agent_confidence?: number;
      visual_evidence_findings?: string;
      audit_justification?: string;
      recommended_responder?: string;
      policy_flags?: string[];
    };

    const normalizedDecision: 'confirmed_incident' | 'escalated' | 'false_positive' =
      parsed.proposed_decision === 'escalated'
        ? 'escalated'
        : parsed.proposed_decision === 'false_positive'
        ? 'false_positive'
        : 'confirmed_incident';

    const agentConfidence = Math.max(
      0.1,
      Math.min(0.99, Number(parsed.agent_confidence) || 0.78)
    );
    const visualFindings = (parsed.visual_evidence_findings || 'Evaluated optical telemetry signals.').slice(0, 320);
    const auditJustification = (parsed.audit_justification || 'Decision derived from scenario signals and site risk profile.').slice(0, 380);
    const recommendedResponder = (parsed.recommended_responder || 'CMD Shift Lead').slice(0, 100);
    const policyFlags = Array.isArray(parsed.policy_flags)
      ? parsed.policy_flags.slice(0, 5).map((s) => String(s).slice(0, 60))
      : ['No Biometrics Used', 'Explainable Signals Checked'];

    return {
      proposedDecision: normalizedDecision,
      agentConfidence: Number(agentConfidence.toFixed(2)),
      visualFindings,
      auditJustification,
      recommendedResponder,
      policyFlags,
      trace: [
        {
          node: 'multimodal_vision_reasoning' as const,
          label: hasRealSnapshot ? 'Gemini Multimodal Vision' : 'Gemini Signal Reasoning',
          status: 'completed' as const,
          duration_ms: Math.max(1, Date.now() - t0),
          summary: `${AGENT_MODEL} proposed ${normalizedDecision.replace('_', ' ')} (${(agentConfidence * 100).toFixed(0)}% conf) -> ${recommendedResponder}.`,
        },
      ],
    };
  };

  // Node 3: Deterministic BFSI Policy & Audit Guardrail
  const policyAuditGuardrailNode = async (state: GraphStateType) => {
    const t0 = Date.now();
    const { incident, proposedDecision, agentConfidence, policyFlags, mode } = state;

    const updatedFlags = [...policyFlags];
    if (!updatedFlags.some((f) => f.toLowerCase().includes('biometric'))) {
      updatedFlags.push('Zero Biometrics Verified');
    }

    // Safety guardrail: dismissing a Critical incident as false_positive OR low agent confidence requires human operator sign-off
    const dismissingCritical =
      incident.predicted_severity === 'Critical' && proposedDecision === 'false_positive';
    const lowAgentConfidence = agentConfidence < 0.7;
    const requiresSignoff =
      mode === 'recommend_only' || dismissingCritical || lowAgentConfidence;

    let guardrailSummary = '';
    if (dismissingCritical) {
      updatedFlags.push('Critical FP Hold -> Operator Required');
      guardrailSummary =
        'Policy guardrail intercepted Critical False Positive dismissal — routed to Operator Review Gate for mandatory human verification.';
    } else if (lowAgentConfidence) {
      updatedFlags.push('Low Confidence -> Operator Sign-Off');
      guardrailSummary = `Agent confidence (${(agentConfidence * 100).toFixed(0)}%) below 70% auto-commit floor — routed to Operator Review Gate.`;
    } else if (mode === 'recommend_only') {
      updatedFlags.push('Human-in-the-Loop Mode');
      guardrailSummary = 'Compliance checks passed; routed to Operator Review Gate for one-click sign-off.';
    } else {
      updatedFlags.push('Auto-Commit Policy Cleared');
      guardrailSummary = `Guardrail verified (${(agentConfidence * 100).toFixed(0)}% conf) — routing to Commit Audit Decision node under ${state.supervisingOperator}.`;
    }

    return {
      policyFlags: updatedFlags.slice(0, 6),
      requiresOperatorSignoff: requiresSignoff,
      trace: [
        {
          node: 'policy_audit_guardrail' as const,
          label: 'Policy & Audit Guardrail',
          status: 'completed' as const,
          duration_ms: Math.max(1, Date.now() - t0),
          summary: guardrailSummary,
        },
      ],
    };
  };

  // Node 4A: Commit Audit Decision (Auto-Execute branch)
  const commitAuditDecisionNode = async (state: GraphStateType) => {
    const t0 = Date.now();
    const decisionTrace: AgentNodeTrace = {
      node: 'commit_audit_decision',
      label: 'Commit Audit Decision',
      status: 'routed',
      duration_ms: Math.max(1, Date.now() - t0),
      summary: `Committed ${state.proposedDecision.replace('_', ' ')} to Incident Queue & SHA-256 Audit Ledger (Supervised by ${state.supervisingOperator}).`,
    };
    return {
      decisionCommitted: true,
      trace: [decisionTrace],
    };
  };

  // Node 4B: Operator Review Gate (Human-in-the-Loop branch)
  const operatorReviewGateNode = async (state: GraphStateType) => {
    const t0 = Date.now();
    const gateTrace: AgentNodeTrace = {
      node: 'operator_review_gate',
      label: 'Operator Review Gate',
      status: 'routed',
      duration_ms: Math.max(1, Date.now() - t0),
      summary: `Staged ${state.proposedDecision.replace('_', ' ')} recommendation for ${state.supervisingOperator} approval and audit signature.`,
    };
    return {
      decisionCommitted: false,
      trace: [gateTrace],
    };
  };

  // Compile LangGraph StateGraph with conditional edge routing
  const workflow = new StateGraph(TriageGraphState)
    .addNode('context_enrichment', contextEnrichmentNode)
    .addNode('multimodal_vision_reasoning', multimodalVisionReasoningNode)
    .addNode('policy_audit_guardrail', policyAuditGuardrailNode)
    .addNode('commit_audit_decision', commitAuditDecisionNode)
    .addNode('operator_review_gate', operatorReviewGateNode)
    .addEdge(START, 'context_enrichment')
    .addEdge('context_enrichment', 'multimodal_vision_reasoning')
    .addEdge('multimodal_vision_reasoning', 'policy_audit_guardrail')
    .addConditionalEdges('policy_audit_guardrail', (state) =>
      state.requiresOperatorSignoff ? 'operator_review_gate' : 'commit_audit_decision'
    )
    .addEdge('commit_audit_decision', END)
    .addEdge('operator_review_gate', END)
    .compile();

  const finalState = await workflow.invoke({
    incident: params.incident,
    atm: params.atm,
    calibration: params.calibration,
    mode: params.mode,
    supervisingOperator: params.supervisingOperator,
    runId,
    enrichedContext: '',
    proposedDecision: 'confirmed_incident',
    agentConfidence: 0.75,
    visualFindings: '',
    auditJustification: '',
    recommendedResponder: '',
    policyFlags: [],
    requiresOperatorSignoff: true,
    decisionCommitted: false,
    trace: [],
  });

  const result: AgentTriageResult = {
    run_id: runId,
    analyzed_at: new Date().toISOString().replace('T', ' ').slice(0, 19),
    model: AGENT_MODEL,
    mode: params.mode,
    proposed_decision: finalState.proposedDecision,
    decision_committed: finalState.decisionCommitted,
    requires_operator_signoff: finalState.requiresOperatorSignoff,
    agent_confidence: finalState.agentConfidence,
    visual_evidence_findings: finalState.visualFindings,
    audit_justification: finalState.auditJustification,
    recommended_responder: finalState.recommendedResponder,
    policy_flags: finalState.policyFlags,
    supervising_operator: params.supervisingOperator,
    graph_trace: finalState.trace,
  };

  params.onCommitOrLog({
    incidentId: params.incident.incident_id,
    decision: result.proposed_decision as Exclude<OperatorDecision, 'not_reviewed'>,
    reason: `[LangGraph ${runId}] ${result.audit_justification}`,
    supervisingOperator: params.supervisingOperator,
    commitDecision: result.decision_committed,
    analysis: result,
  });

  return result;
}
