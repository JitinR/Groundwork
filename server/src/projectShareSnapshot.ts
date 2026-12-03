import { MASTER_KEY, PREVIOUS_MASTER_KEY } from "./config.js";
import { decryptAesGcm, deriveVaultKey, encryptAesGcm } from "./crypto.js";

const vaultKey = deriveVaultKey(MASTER_KEY);
const previousVaultKey = PREVIOUS_MASTER_KEY ? deriveVaultKey(PREVIOUS_MASTER_KEY) : null;

interface ShareSnapshot {
  name: string;
  projectType: string;
  widthMm: number;
  depthMm: number;
  createdAt: number;
  updatedAt: number;
  hasPhoto: boolean;
  design: unknown;
}

interface ShareSnapshotIdentity {
  projectId: string;
  linkId: string;
  revision: number;
}

function snapshotContext({ projectId, linkId, revision }: ShareSnapshotIdentity): string {
  return `groundwork:share:${projectId}:${linkId}:${revision}`;
}

export function hasSavedReviewDesign(design: unknown): boolean {
  return design !== null && typeof design === "object" && !Array.isArray(design) && Object.keys(design).length > 0;
}

export function sealShareSnapshot(snapshot: ShareSnapshot, identity: ShareSnapshotIdentity): string {
  return JSON.stringify(encryptAesGcm(JSON.stringify(snapshot), vaultKey, snapshotContext(identity)));
}

export function openShareSnapshot(sealed: string, identity: ShareSnapshotIdentity): ShareSnapshot {
  const payload = JSON.parse(sealed) as Parameters<typeof decryptAesGcm>[0];
  const context = snapshotContext(identity);
  let plaintext: string;
  try {
    plaintext = decryptAesGcm(payload, vaultKey, context);
  } catch (error) {
    if (!previousVaultKey) throw error;
    plaintext = decryptAesGcm(payload, previousVaultKey, context);
  }
  return JSON.parse(plaintext) as ShareSnapshot;
}
