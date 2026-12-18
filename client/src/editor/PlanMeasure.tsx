import { useRef, useState, type PointerEvent } from "react";
import { planDistance, type PlanPoint } from "../lib/planMeasure";

type Mark = { u: number; v: number; ground: PlanPoint };
type Point = { u: number; v: number };
const center = { u: 0.5, v: 0.5 };

// The overlay owns the pointer while measuring so orbit and drafting cannot also start.
export function PlanMeasure({ project }: { project: (point: Point) => PlanPoint | null }) {
  const [start, setStart] = useState<Mark>();
  const [end, setEnd] = useState<Mark>();
  const [cursor, setCursor] = useState(center);
  const [missed, setMissed] = useState(false);
  const press = useRef<{ id: number; x: number; y: number; second: boolean } | null>(null);
  const clear = () => { press.current = null; setStart(undefined); setEnd(undefined); setMissed(false); };
  const point = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return { u: (e.clientX-box.left)/box.width, v: (e.clientY-box.top)/box.height };
  };
  const mark = (pos: Point, second: boolean) => {
    const ground = project(pos);
    setCursor(pos);
    setMissed(!ground);
    if (!ground) return;
    if (second) setEnd({ ...pos, ground });
    else { setStart({ ...pos, ground }); setEnd(undefined); }
  };
  const dragged = (e: PointerEvent<SVGSVGElement>) => {
    const p = press.current;
    return p && p.id === e.pointerId && (p.second || Math.hypot(p.x-e.clientX,p.y-e.clientY) >= 3);
  };
  return <div className="absolute inset-0 z-10">
    <svg aria-label="Measure horizontal distance. Use arrows to move and Enter to set each point. Escape clears." tabIndex={0}
      className="h-full w-full cursor-crosshair touch-none focus-visible:outline-2 focus-visible:outline-emerald-300"
      onPointerDown={e => {
        if (e.button !== 0 || !e.isPrimary) return;
        e.currentTarget.focus({preventScroll:true});
        e.currentTarget.setPointerCapture(e.pointerId);
        const second = !!start && !end;
        press.current = {id:e.pointerId,x:e.clientX,y:e.clientY,second};
        mark(point(e),second);
      }}
      onPointerMove={e => { if (start && dragged(e)) mark(point(e),true); }}
      onPointerUp={e => {
        if (press.current?.id !== e.pointerId) return;
        if (start && dragged(e)) mark(point(e),true);
        press.current = null;
      }}
      onPointerCancel={clear}
      onKeyDown={e => {
        if (!["Escape","Enter","ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key)) return;
        e.preventDefault(); e.stopPropagation();
        if (e.key === "Escape") return clear();
        if (e.key === "Enter") return mark(cursor, !!start && !end);
        const step = e.shiftKey ? .05 : .005;
        const clamp = (v: number) => Math.max(0,Math.min(1,v));
        setCursor(p => ({u:clamp(p.u + (e.key==="ArrowRight"?step:e.key==="ArrowLeft"?-step:0)),
          v:clamp(p.v + (e.key==="ArrowDown"?step:e.key==="ArrowUp"?-step:0))}));
      }}>
      {start && end && <line x1={start.u*100+"%"} y1={start.v*100+"%"} x2={end.u*100+"%"} y2={end.v*100+"%"} stroke="#ffe992" strokeWidth="3" />}
      {[start,end,cursor].map((p,i)=>p && <circle key={i} cx={p.u*100+"%"} cy={p.v*100+"%"} r={i===2?7:4} fill={i===2?"none":"#ffe992"} stroke={i===2?"white":"black"} />)}
    </svg>
    <div className="pointer-events-none absolute left-2 top-12 flex max-w-[94%] gap-2 rounded-lg bg-slate-950/95 px-3 py-2 text-xs text-white">
      <output aria-live="polite">{missed ? "Choose a point below the horizon" : start && end ?
        `Horizontal distance ${planDistance(start.ground,end.ground).toFixed(3)} m` :
        start ? "Choose the end point" : "Plan distance · drag or choose two points"}</output>
      <button className="pointer-events-auto underline" onClick={clear}>Clear</button>
    </div>
  </div>;
}
