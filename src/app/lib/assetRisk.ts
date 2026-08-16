// ─────────────────────────────────────────────────────────────────────────────
// Pipe-level failure risk.
//
// This is what replaced the interpolated field the map inherited from the
// pollen dashboard. Interpolating risk across open ground is physically wrong:
// a distribution system has no water anywhere except inside its pipes, so
// there is no leak risk in the middle of a park with no main under it. Risk is
// an asset property, so it is scored per segment and drawn on the segment.
//
// The model is the standard likelihood × consequence framing used in water
// asset management:
//
//   LIKELIHOOD   material, age, diameter, operating pressure — what makes a
//                main break.
//   CONSEQUENCE  diameter, customers downstream, whether it carries trunk flow
//                — what it costs when it does.
//
// Deterministic and explainable, like the other detectors. Not a trained model.
// ─────────────────────────────────────────────────────────────────────────────

import { PRESSURE_ZONES } from "./austin";
import { PIPES, PIPE_FLOW_GPM, MAX_PIPE_FLOW_GPM, type Pipe, type PipeMaterial } from "./network";

const THIS_YEAR = new Date().getFullYear();

/**
 * Break propensity by material. Cast iron and asbestos cement are the two that
 * keep utilities awake: brittle, and most of it went in the ground before 1980.
 */
const MATERIAL_FRAGILITY: Record<PipeMaterial, number> = {
  "Cast Iron": 0.95,
  "Asbestos Cement": 0.80,
  Concrete: 0.62,
  "Ductile Iron": 0.34,
  PVC: 0.17,
  HDPE: 0.09,
};

/** Expected service life in years, by material. */
const MATERIAL_LIFE: Record<PipeMaterial, number> = {
  "Cast Iron": 75,
  "Asbestos Cement": 60,
  Concrete: 70,
  "Ductile Iron": 90,
  PVC: 100,
  HDPE: 110,
};

export interface RiskDriver {
  label: string;
  value: string;
  /** Contribution to the score, 0–1. */
  weight: number;
}

export interface PipeRisk {
  pipeId: string;
  /** 0–1. */
  likelihood: number;
  /** 0–1. */
  consequence: number;
  /** 0–10, on the same scale as detector findings. */
  score: number;
  /** Share of expected service life consumed, 0–1+. */
  lifeUsed: number;
  drivers: RiskDriver[];
}

function zonePsi(zoneId: string): number {
  return PRESSURE_ZONES.find((z) => z.id === zoneId)?.nominalPsi ?? 65;
}

function computeRisk(p: Pipe): PipeRisk {
  const age = THIS_YEAR - p.installYear;
  const life = MATERIAL_LIFE[p.material];
  const lifeUsed = age / life;

  const fragility = MATERIAL_FRAGILITY[p.material];
  const wear = Math.min(1, lifeUsed);
  // Small-diameter mains break far more often per mile than transmission
  // mains: thinner wall, more joints, more disturbance from traffic and digs.
  const smallBore = 1 - Math.min(1, (p.diameterIn - 6) / 42);
  // Pressure is the load that turns a weakened pipe into a broken one. Sewers
  // are gravity-fed, so pressure does not apply to them.
  const pressure = p.kind === "potable"
    ? Math.max(0, Math.min(1, (zonePsi(p.zoneId) - 55) / 40))
    : 0.2;

  const likelihood = Math.min(1,
    fragility * 0.38 + wear * 0.30 + smallBore * 0.17 + pressure * 0.15);

  const flow = PIPE_FLOW_GPM[p.id] ?? 0;
  const trunk = Math.min(1, flow / (MAX_PIPE_FLOW_GPM * 0.35));
  const bigBore = Math.min(1, (p.diameterIn - 6) / 42);
  const served = Math.min(1, p.downstream / 180);

  const consequence = Math.min(1, trunk * 0.42 + bigBore * 0.30 + served * 0.28);

  // Likelihood dominates, but a trunk main is worth renewing before a branch
  // of the same age — which is the whole point of scoring consequence at all.
  const score = Math.round(Math.min(10, (likelihood * 0.64 + consequence * 0.36) * 11.2) * 10) / 10;

  return {
    pipeId: p.id,
    likelihood,
    consequence,
    score,
    lifeUsed,
    drivers: [
      { label: "Material", value: p.material, weight: fragility },
      { label: "Age", value: `${age} yr of ${life} yr life`, weight: wear },
      { label: "Diameter", value: `${p.diameterIn}″`, weight: p.kind === "potable" ? smallBore : bigBore },
      ...(p.kind === "potable"
        ? [{ label: "Operating pressure", value: `${zonePsi(p.zoneId)} PSI`, weight: pressure }]
        : []),
      { label: "Carried flow", value: `${Math.round(flow).toLocaleString()} GPM`, weight: trunk },
      { label: "Junctions served", value: String(p.downstream), weight: served },
    ],
  };
}

export const PIPE_RISK: Record<string, PipeRisk> = Object.fromEntries(
  PIPES.map((p) => [p.id, computeRisk(p)]),
);

export function riskOf(pipeId: string): number {
  return PIPE_RISK[pipeId]?.score ?? 0;
}

/** Mains carrying the highest risk, for renewal planning. */
export function renewalCandidates(limit = 20, kind?: Pipe["kind"]): { pipe: Pipe; risk: PipeRisk }[] {
  return PIPES
    .filter((p) => !kind || p.kind === kind)
    .map((p) => ({ pipe: p, risk: PIPE_RISK[p.id] }))
    .sort((a, b) => b.risk.score - a.risk.score)
    .slice(0, limit);
}

/** Length-weighted mean risk, so a summary is not skewed by short stubs. */
export function meanRisk(kind?: Pipe["kind"]): number {
  const list = PIPES.filter((p) => !kind || p.kind === kind);
  const total = list.reduce((s, p) => s + p.lengthFt, 0);
  if (!total) return 0;
  return list.reduce((s, p) => s + p.lengthFt * PIPE_RISK[p.id].score, 0) / total;
}

/** Miles of main sitting above a risk threshold — the renewal backlog figure. */
export function milesAboveRisk(threshold: number, kind?: Pipe["kind"]): number {
  return PIPES
    .filter((p) => (!kind || p.kind === kind) && PIPE_RISK[p.id].score >= threshold)
    .reduce((s, p) => s + p.lengthFt, 0) / 5280;
}
