import type { Design, MepDesign, RoomConfig } from "../types";

export function roomInputs(room: RoomConfig) {
  return { areaM2: room.widthMm * room.depthMm / 1e6, ceilingHeightM: room.wallHeightMm / 1000 };
}

export function usesRoom(mep?: MepDesign) {
  return mep?.planningSource === "room" || (!mep?.planningSource && !mep?.planning);
}

// Keep persisted calculations tied to the model, even when the MEP tab is closed.
export function syncRoomPlanning(design: Design): Design {
  const mep = design.mep;
  if (design.infra || design.community || !mep?.planning || !usesRoom(mep)) return design;
  const inputs = roomInputs(design.room);
  if (mep.planning.areaM2 === inputs.areaM2 && mep.planning.ceilingHeightM === inputs.ceilingHeightM) return design;
  return { ...design, mep: { ...mep, planning: { ...mep.planning, ...inputs } } };
}
