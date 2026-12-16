import { cadLevels, cadObjects, executeCadCommand, validateDocument } from "./cadModel";
import { measuredRoomPlanCommand } from "./cadWorkspaceContext";
import { defaultDesign, type Design } from "../types";

export const drawingKey = "groundwork.local-studio.v1";
export const versionPrefix = drawingKey + ".version.";
type Store = Pick<Storage, "getItem" | "setItem" | "key" | "length">;
export type LocalVersion = { name: string; createdAt: number; design: Design };

// Stored guest drawings always started with the measured CAD room. Earlier
// versions lacked the flag and would also export a second nominal envelope.
function upgradeGuest(design: Design) {
  if (design.cad && design.cad.authoredRoomShell === undefined) design.cad.authoredRoomShell = true;
  return design;
}

export function readDrawing(raw: string): Design {
  const design: Design = JSON.parse(raw);
  validateDocument(design);
  return upgradeGuest(design);
}

export function openDrawing(storage: () => Store) {
  let problem = "";
  try {
    const stored = storage().getItem(drawingKey);
    if (stored !== null) return { design: readDrawing(stored), stored, problem };
  } catch {
    problem = "Cannot open the browser drawing. The existing copy has been left untouched.";
  }
  const empty = defaultDesign();
  const level = cadLevels(empty)[0];
  const design = executeCadCommand(empty, measuredRoomPlanCommand(empty, level.id, level.elevation));
  return { design, stored: null, problem };
}

// Serialize the compare and write across tabs on browsers with Web Locks.
// Older browsers still reject a changed copy observed at save time.
export async function saveDrawing(storage: Store, design: Design, expected: string | null, locks?: Pick<LockManager, "request">) {
  validateDocument(design);
  const next = JSON.stringify(design);
  function write() {
    if (storage.getItem(drawingKey) !== expected) return null;
    storage.setItem(drawingKey, next);
    return next;
  }
  return locks ? locks.request(drawingKey, write) : write();
}

// Keep one independently named recovery slot per editing session. A rolling
// copy never updates the primary drawing, a manual version, or another tab.
export function recoverySlot() {
  const key = versionPrefix + "recovery." + crypto.randomUUID();
  let written: string | null = null;
  return {
    key,
    write(storage: Store, design: Design) {
      validateDocument(design);
      if (storage.getItem(key) !== written) throw new Error("Recovery copy changed or was removed. Enable recovery again to start a new copy.");
      const raw = JSON.stringify({ name: "Automatic recovery", createdAt: Date.now(), design });
      storage.setItem(key, raw);
      written = raw;
    },
  };
}

export function keepVersion(storage: Store, design: Design, name: string) {
  validateDocument(design);
  const title = name.trim();
  if (!title || title.length > 60) throw new Error("Enter a name of up to 60 characters.");
  const key = versionPrefix + crypto.randomUUID();
  const value = JSON.stringify({ name: title, createdAt: Date.now(), design });
  storage.setItem(key, value);
  return key;
}

export function listVersions(storage: Store) {
  const versions: (LocalVersion & { key: string })[] = [];
  let skipped = 0;
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(versionPrefix)) continue;
    try {
      const item: LocalVersion = JSON.parse(storage.getItem(key) ?? "null");
      if (typeof item.name !== "string" || !Number.isSafeInteger(item.createdAt)) throw new Error();
      validateDocument(item.design);
      versions.push({ ...item, key, design: upgradeGuest(item.design) });
    } catch { skipped++; }
  }
  return { versions: versions.sort((a, b) => b.createdAt - a.createdAt), skipped };
}

// Compare authored occurrences by identity. A renamed object is an edit, not a replacement.
export function compareDrawing(before: Design, after: Design) {
  const index = (design: Design) => new Map(cadObjects(design).map(item => [item.id, JSON.stringify(item)]));
  const base = index(before), current = index(after);
  let added = 0, changed = 0, removed = 0;
  for (const [id, value] of current) {
    if (!base.has(id)) added++;
    else if (base.get(id) !== value) changed++;
  }
  for (const id of base.keys()) if (!current.has(id)) removed++;
  return { added, changed, removed };
}
