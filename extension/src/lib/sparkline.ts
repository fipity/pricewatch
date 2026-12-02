/**
 * A tiny stepped SVG sparkline from [time, cents | null] points. Null (out of
 * stock) breaks the line. The last point is extended to "now".
 */
export function sparkline(points: [string, number | null][], opts: { width?: number; height?: number; days?: number; now?: number } = {}): SVGSVGElement {
  const w = opts.width ?? 96, h = opts.height ?? 28, pad = 3;
  const now = opts.now ?? Date.now();
  const from = now - (opts.days ?? 60) * 86_400_000;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(h));
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('spark');
  const pts = points.map(([t, v]) => [Math.max(new Date(t).getTime(), from), v] as const);
  const values = pts.map(([, v]) => v).filter((v): v is number => v !== null);
  if (!values.length) return svg;
  const min = Math.min(...values), max = Math.max(...values);
  const x = (t: number) => pad + ((t - from) / (now - from)) * (w - 2 * pad);
  const y = (v: number) => (max === min ? h / 2 : pad + (1 - (v - min) / (max - min)) * (h - 2 * pad));
  let d = '';
  pts.forEach(([t, v], i) => {
    const nextT = pts[i + 1]?.[0] ?? now;
    if (v === null) return;
    // flat from this point until the next change, then the step
    d += `M${x(t).toFixed(1)},${y(v).toFixed(1)}H${x(nextT).toFixed(1)}`;
    const nv = pts[i + 1]?.[1];
    if (nv !== undefined && nv !== null) d += `V${y(nv).toFixed(1)}`;
  });
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  const last = pts[pts.length - 1]!;
  if (last[1] !== null) {
    const dot = document.createElementNS(NS, 'circle');
    dot.setAttribute('cx', x(now).toFixed(1)); dot.setAttribute('cy', y(last[1]).toFixed(1)); dot.setAttribute('r', '2');
    svg.append(dot);
  }
  return svg;
}
