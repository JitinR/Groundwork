import type { BuildingLevel, Design, DraftElement } from "../types";
import { CAD_MAX_SIZE_M, CAD_MIN_SIZE_M, cadLevels, cadObjects, createCadObject, type CadCommand, type CadKind } from "./cadModel";
import type { CadSystem } from "./cadNetworks";

export type CadView = "top" | "bottom" | "front" | "back" | "left" | "right" | "iso";
export const CAD_VIEWS: [CadView, string][] = [["top", "Plan / top"], ["front", "Front"], ["back", "Back"], ["left", "Left"], ["right", "Right"], ["bottom", "Bottom"], ["iso", "Isometric"]];
export const PLUMBING_SYSTEMS: CadSystem[] = ["cold-water", "hot-water", "sanitary", "vent", "stormwater"];

/** A working plane is an offset from a named level, never an implicit world zero. */
export function workingPlaneElevation(level: BuildingLevel | undefined, plane: { levelId: string; offset: number } | null): number {
  return (level?.elevation ?? 0) + (plane?.levelId === level?.id && Number.isFinite(plane?.offset) ? plane!.offset : 0);
}

export function systemsForDiscipline(discipline: string): CadSystem[] {
  return discipline === "electrical" ? ["electrical"] : discipline === "plumbing" ? PLUMBING_SYSTEMS : discipline === "coordination" ? ["electrical", ...PLUMBING_SYSTEMS, "hvac"] : [];
}

export function systemForDiscipline(discipline: string, previous: CadSystem): CadSystem | undefined {
  const allowed = systemsForDiscipline(discipline);
  return allowed.includes(previous) ? previous : allowed[0];
}

/** All frame members are hosted on the active floor and committed atomically. */
export function starterFrameCommands(level: BuildingLevel, elevation: number): CadCommand[] {
  const members: Array<[CadKind, number, number, number, number, number, number]> = [["slab", 0, 0, 8, 6, .22, -.22], ["column", -3, -2, .4, .4, 3, 0], ["column", 3, -2, .4, .4, 3, 0], ["circular-column", -3, 2, .45, .45, 3, 0], ["column", 3, 2, .4, .4, 3, 0], ["beam", 0, -2, 6.4, .3, .45, 2.55], ["beam", 0, 2, 6.4, .3, .45, 2.55], ["wall", 0, -2.75, 8, .2, 3, 0]];
  return members.map(([kind, x, z, w, d, h, offset]) => {
    const object = createCadObject(kind, level);
    return { type: "create", object: { ...object, x, z, w, d, h, elevationM: elevation + offset, family: { ...object.family, instanceParameters: { baseOffset: elevation + offset - level.elevation } } } };
  });
}

export function canCreateMeasuredRoomPlan(design: Design): boolean {
  return !design.community && !design.infra && cadObjects(design).length === 0;
}

/** Uses the existing room width and depth as the outside faces of the editable concept. */
export function measuredRoomPlanCommand(design: Design, levelId: string, elevation: number, options: { thicknessM?: number; split?: 0 | 0.5 | 0.6; openings?: boolean } = {}): CadCommand {
  if (!canCreateMeasuredRoomPlan(design)) throw new Error("A measured room plan requires an empty room CAD model.");
  const level = cadLevels(design).find(candidate => candidate.id === levelId);
  if (!level || !Number.isFinite(elevation)) throw new Error("Choose a valid working level for the measured room plan.");
  const { widthMm, depthMm, wallHeightMm, wallColor, floorColor } = design.room;
  const width = widthMm / 1000;
  const depth = depthMm / 1000;
  const height = wallHeightMm / 1000;
  const wallThickness = options.thicknessM ?? Math.min(.12, width / 8, depth / 8);
  const split = options.split ?? .5;
  if (![width, depth, height, wallThickness].every(value => Number.isFinite(value) && value >= CAD_MIN_SIZE_M && value <= CAD_MAX_SIZE_M)) {
    throw new Error("Set valid room dimensions in Project modules before creating a measured plan.");
  }
  const slabThickness = .15;
  const innerDepth = depth - 2 * wallThickness;
  const divider = split ? (split - .5) * width : 0;
  const edge = width / 2 - wallThickness;
  const left = split ? edge + divider - wallThickness/2 : 2 * edge;
  const right = split ? edge - divider - wallThickness/2 : 2 * edge;
  if (Math.min(left, right, innerDepth) <= 0) throw new Error("Walls leave no usable floor space.");
  const floorPlanPart = (kind: "wall" | "slab", label: string, dimensions: Pick<DraftElement, "w" | "d" | "h">, base: number) => {
    const object = createCadObject(kind, level);
    const finish = kind === "wall" ? wallColor : floorColor;
    return {
      ...object, ...dimensions, label, elevationM: base,
      color: /^#[a-fA-F0-9]{6}$/.test(finish) ? finish : object.color,
      family: { ...object.family, typeParameters: kind === "wall" ? { height } : undefined, instanceParameters: { baseOffset: base - level.elevation } },
    };
  };
  const wall = (label: string, span: number) => floorPlanPart("wall", label, { w: span, d: wallThickness, h: height }, elevation);
  const opening = (kind: "door" | "window", span: number, offsetM: number): DraftElement["openings"] => {
    if (options.openings === false) return undefined;
    const widthM = kind === "door" ? .9 : 1.2;
    const heightM = kind === "door" ? 2.1 : 1;
    const sillM = kind === "door" ? 0 : .9;
    const edgeClearance = .12;
    if (span < widthM + 2 * edgeClearance || height < sillM + heightM + edgeClearance) return undefined;
    return [{ id: crypto.randomUUID(), kind, offsetM, widthM, heightM, sillM }];
  };
  const objects = [
    floorPlanPart("slab", "Room slab", { w: width, d: depth, h: slabThickness }, elevation - slabThickness),
    { ...wall("North perimeter wall", width), z: -(depth - wallThickness) / 2, openings: opening("window", right, edge - right/2) },
    { ...wall("South perimeter wall", width), z: (depth - wallThickness) / 2, openings: opening("door", left, left/2 - edge) },
    { ...wall("East perimeter wall", innerDepth), x: (width - wallThickness) / 2, rotationDeg: 90 },
    { ...wall("West perimeter wall", innerDepth), x: -(width - wallThickness) / 2, rotationDeg: 90 },
    ...(split ? [{ ...wall("Interior partition", innerDepth), x: divider, rotationDeg: 90, openings: opening("door", innerDepth, 0) }] : []),
  ];
  return { type: "batch", authoredRoomShell: true, expectedRevision: design.cad?.revision ?? 0, commands: objects.map(object => ({ type: "create", object })) };
}
