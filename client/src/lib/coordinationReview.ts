import type { Design } from "../types";
export interface ReviewAction {
  pair:string; revision:number; owner:string; discipline:string; basis:string;
  evidence:string; status:"assigned"|"resolution proposed"|"contact reviewed"; at:string;
}
export function recordAction(design:Design,input:Omit<ReviewAction,"at">):Design {
  const record=design.cad?.analyses?.find(a=>a.id==="cad-mesh-coordination");
  if(!record || record.status!=="current" || input.revision!==record.sourceRevision || design.cad?.revision!==input.revision)
    throw Error("Recalculate coordination before recording a disposition.");
  if(!input.owner.trim()||!input.basis.trim()||!input.discipline.trim()||
    (input.status!=="assigned"&&!input.evidence.trim()))throw Error("Provide ownership, basis and supporting evidence.");
  const [kind,a,b]=JSON.parse(input.pair);
  const clashes=(record.result as {clashes?:{a:string;b:string;kind:string}[]})?.clashes;
  if(!clashes?.some(c=>c.kind===kind && ((c.a===a && c.b===b)||(c.a===b && c.b===a)))) throw Error("Unknown finding.");
  if(input.status==="contact reviewed"&&kind!=="coplanar-contact")throw Error("A conflict cannot be dismissed as a contact.");
  return {...design,cad:{...design.cad,reviewActions:[...design.cad.reviewActions??[],{...input,at:new Date().toISOString()}]}};
}
