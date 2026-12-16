import type { Design } from "../types";
import { validateDocument } from "./cadModel";

const bytes = (s: string) => new TextEncoder().encode(s).byteLength;
import { maxDesignNodes, maxDesignDepth, saveLimit } from "./designLimits";
export { saveLimit };
export const recoveryLimit = 32_000_000;
const format = "groundwork-design-recovery-v1";

export function saveProblem(design: Design, requestBytes: number) {
  if (requestBytes > saveLimit) return "Save exceeds 4 MB including request metadata.";
  const stack: [unknown,number][] = [[design,0]];
  let count = 0;
  while (stack.length) {
    const [node,depth] = stack.pop()!;
    if (++count > maxDesignNodes || depth > maxDesignDepth) return "Design exceeds the server complexity limit.";
    if (node && typeof node === "object") {
      const children = Object.values(node);
      if (children.length + stack.length + count > maxDesignNodes) return "Design exceeds the server complexity limit.";
      for (const child of children) stack.push([child,depth+1]);
    }
  }
  return "";
}

export function capacity(design: Design, patch?: object, draft?: object) {
  const raw = JSON.stringify(design);
  const request = bytes(JSON.stringify({...patch,designData:raw}));
  return {request, problem:saveProblem(JSON.parse(raw),request),
    transfer:bytes(JSON.stringify({format:"groundwork-room-v1",sha256:"0".repeat(64),design})),
    draftChars:draft ? JSON.stringify(draft).length : null};
}

async function sha(raw:string) {
  const hash = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,"0")).join("");
}

export async function recoveryFile(design: Design) {
  validateDocument(design);
  const raw=JSON.stringify(design);
  const content=JSON.stringify({format,sha256:await sha(raw),design:JSON.parse(raw)});
  if(bytes(content)>recoveryLimit) throw Error("This design exceeds the 32 MB recovery limit. Keep this tab open.");
  return content;
}

export async function readRecovery(file: Blob):Promise<Design>{
  if (!file.size || file.size>recoveryLimit) throw Error("Select a recovery file up to 32 MB.");
  const data=JSON.parse(await file.text());
  if(data?.format!==format || !data.design || data.sha256!==await sha(JSON.stringify(data.design)))
    throw Error("Invalid or damaged recovery file.");
  validateDocument(data.design);
  const {widthMm,depthMm,wallHeightMm}=data.design.room;
  if(![widthMm,depthMm,wallHeightMm].every(n=>Number.isFinite(n)&&n>0))
    throw Error("Invalid room dimensions.");
  return data.design;
}
