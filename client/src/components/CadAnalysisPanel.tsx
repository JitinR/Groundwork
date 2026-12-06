import { useState } from "react";
import type { CadAnalysisRecord, Design, DraftElement } from "../types";
import type { FrameAnalysisReport } from "../lib/frameAnalysis";
import { analyzeCadMember, isCurrentCadMemberAnalysis, readCadMemberAnalysisDraft } from "../lib/cadMemberAnalysis";
import { download } from "../lib/download";

interface Props { design: Design; selected: DraftElement | undefined; readOnly: boolean; onRecord: (record: CadAnalysisRecord) => void; }
/** The local member template deliberately requires authored restraints and loads. */
export function CadAnalysisPanel(props: Props) {
  return <SelectedMemberAnalysis key={props.selected?.id} {...props} />;
}

function SelectedMemberAnalysis({ design, selected, readOnly, onRecord }: Props) {
  const record = design.cad?.analyses?.find(item => item.id === `member-${selected?.id}`);
  const [draft, setDraft] = useState(() => readCadMemberAnalysisDraft(record) ?? { elasticGPa: "", axialKN: "", transverseKN: "", basis: "", fixedStart: false });
  const [error, setError] = useState("");
  const supported = selected && ["beam", "column"].includes(selected.kind);
  const run = () => {
    try {
      onRecord(analyzeCadMember(design, selected?.id, draft));
      setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "Calculation failed"); }
  };
  const report = record?.result as unknown as FrameAnalysisReport | undefined;
  const displacement = report?.results?.[0]?.displacements?.[1];
  const moment = report?.results?.[0]?.members?.[0]?.maxMomentNm;
  const versioned = readCadMemberAnalysisDraft(record) !== null;
  const status = record?.status === "current" && !isCurrentCadMemberAnalysis(record, draft) ? "needs-recalculation" : record?.status;
  return <section className="cad-analysis cad-group">
    <div className="cad-section-title"><h3>Geometry → analysis</h3><span className={`cad-validity ${status ?? "incomplete"}`}>{status === "needs-recalculation" ? "Needs recalculation" : status ?? "Inputs required"}</span></div>
    <p className="cad-muted">Selected beam / column → existing elastic frame solver. Other member relationships and national-code compliance require a separately authored model.</p>
    {supported ? <>
      <label className="cad-field">Elastic modulus E <span>GPa</span><input aria-label="Elastic modulus GPa" type="number" min="0.001" value={draft.elasticGPa} onChange={e => setDraft({ ...draft, elasticGPa: e.target.value })} disabled={readOnly} placeholder="Required material input" /></label>
      <div className="cad-field-pair"><label className="cad-field">Axial end load <span>kN</span><input type="number" value={draft.axialKN} onChange={e => setDraft({ ...draft, axialKN: e.target.value })} disabled={readOnly} placeholder="Positive = tension" /></label><label className="cad-field">Transverse end load <span>kN</span><input type="number" value={draft.transverseKN} onChange={e => setDraft({ ...draft, transverseKN: e.target.value })} disabled={readOnly} placeholder="Explicit zero or load" /></label></div>
      <p className="cad-muted">The transverse positive direction is {selected.kind === "column" ? "opposite to the column's local X axis" : "upward"}. Use zero for an unloaded direction.</p>
      <label className="cad-field">Design basis<input value={draft.basis} onChange={e => setDraft({ ...draft, basis: e.target.value })} disabled={readOnly} placeholder="Material source and load case" /></label>
      <label className="cad-check"><input type="checkbox" checked={draft.fixedStart} onChange={e => setDraft({ ...draft, fixedStart: e.target.checked })} disabled={readOnly} />I specify a fixed start and free end</label>
      <button className="cad-button cad-primary" disabled={readOnly} onClick={run}>Calculate selected member</button>
    </> : <p className="cad-issue">Select a beam or column for this supported local-member calculation. Slab, wall and roof structural analysis is unavailable here.</p>}
    {error && <p className="cad-issue" role="alert">{error}</p>}
    {record && <div className="cad-result"><p><strong>{status === "current" ? "Current" : "Historical"} result</strong> · model r{record.sourceRevision}</p><p>{record.designBasis}</p>
      {!versioned && <p className="cad-issue">This result uses the previous analysis axes. Recalculate for member-local loads and displacements.</p>}
      {displacement && moment !== undefined && <dl><dt>{versioned ? "Axial end displacement" : "End displacement X"}</dt><dd>{(displacement.uxM * 1000).toPrecision(5)} mm</dd><dt>{versioned ? "Transverse end displacement" : "End displacement Y"}</dt><dd>{(displacement.uyM * 1000).toPrecision(5)} mm</dd><dt>Maximum moment</dt><dd>{(moment / 1000).toPrecision(5)} kNm</dd></dl>}
      <p className="cad-muted">{record.method} · {record.units}. Results remain unverified engineering outputs. {record.assumptions.join(". ")}.</p>
      <button className="cad-button" onClick={() => download(`groundwork-${record.id}-analysis.json`, JSON.stringify({ ...record, status }, null, 2), "application/json")}>Export inputs and provenance</button>
    </div>}
  </section>;
}
