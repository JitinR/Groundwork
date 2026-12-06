import type { CadAnalysisRecord, Design } from "../types";
import { cadLevels, cadObjects } from "./cadModel";
import { analyzeFrame2D, type FrameModel2D } from "./frameAnalysis";
import { resolveDraft } from "./parametric";

export interface CadMemberAnalysisDraft {
  elasticGPa: string;
  axialKN: string;
  transverseKN: string;
  basis: string;
  fixedStart: boolean;
}

export const CAD_MEMBER_LOCAL_TEMPLATE = "linear-cantilever-member-local-v1";

export function readCadMemberAnalysisDraft(record: CadAnalysisRecord | undefined): CadMemberAnalysisDraft | null {
  if (record?.inputs?.template !== CAD_MEMBER_LOCAL_TEMPLATE) return null;
  const saved = record.inputs.authored as Partial<CadMemberAnalysisDraft> | undefined;
  if (typeof saved?.elasticGPa !== "string" || typeof saved.axialKN !== "string" || typeof saved.transverseKN !== "string"
    || typeof saved.basis !== "string" || saved.fixedStart !== true) return null;
  return { elasticGPa: saved.elasticGPa, axialKN: saved.axialKN, transverseKN: saved.transverseKN, basis: saved.basis, fixedStart: true };
}

export function isCurrentCadMemberAnalysis(record: CadAnalysisRecord, draft: CadMemberAnalysisDraft): boolean {
  const saved = readCadMemberAnalysisDraft(record);
  if (!saved || record.status !== "current" || !draft.fixedStart || saved.basis !== draft.basis.trim()) return false;
  return (["elasticGPa", "axialKN", "transverseKN"] as const).every(field => draft[field].trim() !== "" && Number(draft[field]) === Number(saved[field]));
}

/** Solve each selected beam or column directly in its member-local 2D plane. */
export function analyzeCadMember(design: Design, memberId: string | undefined, draft: CadMemberAnalysisDraft): CadAnalysisRecord {
  const selected = cadObjects(design).find(item => item.id === memberId);
  if (!selected || (selected.kind !== "beam" && selected.kind !== "column")) {
    throw new Error("Select a beam or column for this member calculation.");
  }
  const { elasticGPa, axialKN, transverseKN, fixedStart } = draft;
  const basis = draft.basis.trim();
  if (!fixedStart || !basis || [elasticGPa, axialKN, transverseKN].some(value => value.trim() === "" || !Number.isFinite(Number(value)))) {
    throw new Error("Enter E, both loads (including explicit zero), a design basis and confirm the fixed support.");
  }

  const { width, depth, height } = resolveDraft(selected, cadLevels(design));
  const column = selected.kind === "column";
  const round = column && selected.family?.type === "circular-column";
  const length = column ? height : width;
  const transverseDepth = column ? width : height;
  const area = round ? Math.PI * width ** 2 / 4 : depth * transverseDepth;
  const inertia = round ? Math.PI * width ** 4 / 64 : depth * transverseDepth ** 3 / 12;
  const base = `${selected.id}-a`;
  const end = `${selected.id}-b`;
  const model: FrameModel2D = {
    version: 1,
    analysis: "linear",
    nodes: [
      { id: base, xM: 0, yM: 0, restraints: [true, true, true] },
      { id: end, xM: length, yM: 0, restraints: [false, false, false] },
    ],
    members: [{ id: selected.id, start: base, end, areaM2: area, inertiaM4: inertia, elasticModulusPa: Number(elasticGPa) * 1e9 }],
    loadCases: [{ id: "authored-load", nodal: [{ node: end, fxN: Number(axialKN) * 1000, fyN: Number(transverseKN) * 1000, mzNm: 0 }], uniform: [] }],
  };
  const result = analyzeFrame2D(model);
  if (result.results[0]?.status !== "converged") throw new Error("The member calculation did not converge.");

  return {
    id: `member-${selected.id}`,
    sourceObjectIds: [selected.id],
    sourceRevision: design.cad?.revision ?? 0,
    status: "current",
    method: result.method,
    units: "m, N, Pa",
    inputs: { template: CAD_MEMBER_LOCAL_TEMPLATE, model, authored: { elasticGPa, axialKN, transverseKN, basis, fixedStart } },
    assumptions: [
      "Single prismatic elastic member in its local plane",
      "Local X runs from fixed start to free end",
      "Local Y runs up for a beam and opposite to the CAD object's local X for a column",
      "Linear response excludes buckling, yielding, releases, connections, self-weight, out-of-plane effects and code capacities",
    ],
    designBasis: basis,
    result: { ...result },
  };
}
