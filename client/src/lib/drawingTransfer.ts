import type { Design } from "../types";
import { readDrawing } from "./localDrawing";

// Transfer a single drawing. Session state, version history and account details
// are outside this format. The server still validates the complete design.
const format = "groundwork-room-v1";
import { transferLimit as maxBytes } from "./designLimits";
const encoder = new TextEncoder();

async function digest(data: string) {
  const hash = await crypto.subtle.digest("SHA-256", encoder.encode(data));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

function checkRoom(design: Design) {
  if (design.version !== 1 || !design.cad?.authoredRoomShell || design.infra || design.community ||
      !Array.isArray(design.furniture) || !Array.isArray(design.drafts) ||
      ![design.room?.widthMm, design.room?.depthMm].every(n => Number.isInteger(n) && n >= 1000 && n <= 30000)) {
    throw new Error("Choose a room drawing exported from Versions.");
  }
}

export async function transferFile(design: Design) {
  checkRoom(design);
  const raw = JSON.stringify(design);
  readDrawing(raw);
  const content = JSON.stringify({ format, sha256: await digest(raw), design });
  if (encoder.encode(content).length > maxBytes) throw new Error("This drawing exceeds the 3 MB transfer limit.");
  return content;
}

export async function readTransfer(file: Blob): Promise<string> {
  if (!file.size || file.size > maxBytes) throw new Error("Choose a non-empty Groundwork file up to 3 MB.");
  try {
    const data = JSON.parse(await file.text());
    if (data?.format !== format || typeof data.sha256 !== "string" || !data.design) throw new Error();
    const raw = JSON.stringify(data.design);
    if (await digest(raw) !== data.sha256) throw new Error();
    checkRoom(data.design);
    readDrawing(raw);
    return raw;
  } catch {
    throw new Error("Invalid or modified drawing. Download a new transfer file from Versions.");
  }
}
