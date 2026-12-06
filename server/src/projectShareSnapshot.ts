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
  issueManifestSha256?: string;
}

export interface ShareSnapshotIdentity {
  projectId: string;
  linkId: string;
  revision: number;
  organizationId?: string;
}

function snapshotContext({ projectId, linkId, revision, organizationId }: ShareSnapshotIdentity): string {
  const context = `groundwork:share:${projectId}:${linkId}:${revision}`;
  return organizationId === undefined ? context : `${context}:organization:${organizationId}`;
}

export function hasSavedReviewDesign(design: unknown): boolean {
  return isRecord(design) && Object.keys(design).length > 0;
}

const communityTypes = new Set(["residential", "villa-community", "townhouse", "commercial"]);
const requiredInfraFields: Record<string, string[]> = {
  highway: ["lanes", "laneWidthM", "medianM", "shoulderM", "pavementThicknessMm", "embankmentHeightM", "culverts", "interchanges", "terrainRoughnessM"],
  airport: ["runways", "runwayLengthM", "runwayWidthM", "runwayHeadingDeg", "taxiways", "apronDepthM", "terminalAreaM2", "stands"],
  ports: ["berths", "berthLengthM", "draftM", "quayWidthM", "breakwaterLengthM", "containerYardM2", "cranes", "warehouses", "channelDepthM"],
  dams: ["heightM", "crestLengthM", "crestWidthM", "upstreamSlope", "downstreamSlope", "freeboardM", "reservoirAreaM2", "spillwayCapacityCumec", "spillwayGates", "gateWidthM", "gateHeightM", "groutCurtainDepthM"],
};
const draftKinds = new Set(["line", "polyline", "arc", "spline", "rectangle", "circle", "dimension", "wall", "slab", "column", "beam", "roof"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPositive(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function hasNumbers(value: unknown, keys: string[]): boolean {
  return isRecord(value) && keys.every(key => typeof value[key] === "number" && Number.isFinite(value[key]));
}

function hasNumericItems(value: unknown, keys: string[]): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.every(item => isRecord(item) && typeof item.id === "string" && hasNumbers(item, keys));
}

/** Require the saved inputs needed for a recipient preview, in addition to any generic JSON save validation. */
export function isReviewableSavedDesign(design: unknown, projectType: string): boolean {
  if (!isRecord(design)) return false;
  const cadSource = isRecord(design.community) ? design.community : isRecord(design.infra) ? design.infra : design;
  if (isRecord(design.cad) && Array.isArray(cadSource.drafts) && cadSource.drafts.length > 0) {
    return hasNumericItems(cadSource.drafts, ["x", "z", "w", "d", "rotationDeg"])
      && cadSource.drafts.every(item => typeof item.kind === "string" && draftKinds.has(item.kind));
  }

  const modelType = projectType === "roadways" ? "highway" : projectType === "spillways" ? "dams" : projectType;
  if (Object.hasOwn(requiredInfraFields, modelType)) {
    const infra = design.infra;
    return isRecord(infra) && infra.kind === modelType && hasNumbers(infra[modelType], requiredInfraFields[modelType])
      && (infra.facilities === undefined || Array.isArray(infra.facilities)) && (infra.drafts === undefined || Array.isArray(infra.drafts));
  }
  if (communityTypes.has(modelType)) {
    const community = design.community;
    return isRecord(community) && isRecord(community.land) && isPositive(community.land.width) && isPositive(community.land.depth)
      && ["m", "ft", "yd"].includes(String(community.land.unit)) && isRecord(community.parking)
      && ["none", "surface", "underground"].includes(String(community.parking.mode))
      && hasNumericItems(community.towers, ["x", "z", "floors", "unitsPerFloor", "unitWidth", "unitDepth", "floorHeight"])
      && hasNumericItems(community.amenities, ["x", "z", "rotY", "w", "d", "h"])
      && hasNumericItems(community.exteriors, ["x", "y", "w", "h"])
      && hasNumericItems(community.interiors, ["floor", "x", "z", "w", "d"])
      && (community.parking.mode !== "underground" || hasNumbers(community.parking.underground, ["levels", "floorHeight", "foundationDepth", "rampWidth", "rampLength"]));
  }
  const room = design.room;
  return isRecord(room) && isPositive(room.widthMm) && isPositive(room.depthMm) && isPositive(room.wallHeightMm)
    && typeof room.floorColor === "string" && typeof room.wallColor === "string"
    && hasNumericItems(design.furniture, ["x", "z", "rotationDeg", "scale"])
    && design.furniture.every(item => typeof item.type === "string" && typeof item.color === "string")
    && (design.curtains == null || hasNumbers(design.curtains, ["heightPercent", "widthPercentPerPanel"]));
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
