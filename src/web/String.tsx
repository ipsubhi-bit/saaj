import { useEffect, useRef } from "react";

/** The seek bar is a string: still when paused, humming while music plays, and plucked when you move it. */
export function SeekString({ get, duration, playing, onSeek, disabled }: { get: () => number; duration: number; playing: boolean; onSeek: (ms: number) => void; disabled?: boolean }) {
  const box = useRef<HTMLDivElement>(null), rest = useRef<SVGPathElement>(null), done = useRef<SVGPathElement>(null), knob = useRef<HTMLSpanElement>(null), input = useRef<HTMLInputElement>(null), times = useRef<HTMLDivElement>(null);
  const live = useRef({ get, duration, playing }), drag = useRef<number | null>(null), pluck = useRef(0);
  live.current = { get, duration, playing };
  useEffect(() => {
    let raf = 0, amp = 0, shown = "";
    const calm = matchMedia("(prefers-reduced-motion: reduce)");
    const draw = (t: number) => {
      raf = requestAnimationFrame(draw);
      const { get, duration, playing } = live.current, w = box.current?.clientWidth ?? 0;
      if (!w) return;
      const ms = drag.current ?? get(), f = duration ? Math.min(1, ms / duration) : 0, x = f * w;
      pluck.current *= 0.94; amp += ((calm.matches ? 0 : playing ? 3.2 : 0) - amp) * 0.06;
      const path = (a: number, b: number) => {
        const len = b - a, n = Math.max(2, Math.round(len / 5)); let d = "";
        for (let i = 0; i <= n; i++) {
          const u = i / n, px = a + len * u, env = Math.sin(Math.PI * u);
          const y = 16 + env * ((amp + pluck.current) * Math.sin(t / 60) * Math.sin(Math.PI * u * Math.max(1, Math.round(len / 90))) + amp * 0.35 * Math.sin(t / 37 + u * 21));
          d += `${i ? "L" : "M"}${px.toFixed(1)} ${y.toFixed(2)}`;
        }
        return d;
      };
      done.current?.setAttribute("d", path(0, Math.max(x, 0.1))); rest.current?.setAttribute("d", `M${x} 16L${w} 16`);
      if (knob.current) knob.current.style.transform = `translateX(${x}px)`;
      const label = `${clock(ms)}|${clock(duration)}`;
      if (label !== shown) { shown = label; const [a, b] = times.current!.children; a.textContent = clock(ms); b.textContent = duration ? clock(duration) : "–:––"; if (input.current && drag.current === null) { input.current.value = String(ms); input.current.setAttribute("aria-valuetext", `${clock(ms)} of ${clock(duration)}`); } }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);
  const commit = () => { if (drag.current !== null) { onSeek(drag.current); pluck.current = 9; drag.current = null; } };
  return (
    <div className="seek">
      <div className="seek-box" ref={box}>
        <svg aria-hidden="true"><defs><linearGradient id="string" gradientUnits="userSpaceOnUse" x1="0" x2="100%"><stop stopColor="#fdb45a" /><stop offset=".5" stopColor="#ea7a7c" /><stop offset="1" stopColor="#7d95ff" /></linearGradient></defs><path ref={rest} className="s-rest" /><path ref={done} className="s-done" /></svg><span ref={knob} className="s-knob" />
        <input ref={input} type="range" min={0} max={duration || 1} step={1000} defaultValue={0} disabled={disabled || !duration} aria-label="Position in song" onChange={(e) => { drag.current = Number(e.target.value); }} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
      </div>
      <div className="times" ref={times}><span>0:00</span><span>–:––</span></div>
    </div>
  );
}
export const clock = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
