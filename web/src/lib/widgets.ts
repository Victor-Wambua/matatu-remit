import { h } from './dom.ts';
import { formatKes, shortDay } from './format.ts';

/** A number-plate chip. A plate is yellow on a real vehicle, and the plate is how an owner knows a vehicle. */
export const plate = (text: string): HTMLElement => h('span', { class: 'plate' }, text);

export interface TrendPoint {
  date: string;
  expectedKes: number;
  remittedKes: number;
  deductedKes: number;
  live: boolean;
}

/**
 * Bars of what was remitted each day, with a tick at the target. It is a picture of the table that follows it, so the
 * SVG is hidden from assistive technology and the table (always in the page) carries the same numbers.
 */
export function trendChart(points: readonly TrendPoint[], summary: string): SVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const W = 560;
  const H = 150;
  const pad = { l: 4, r: 4, t: 8, b: 22 };
  const max = Math.max(
    1,
    ...points.map((p) => Math.max(p.expectedKes, p.remittedKes + p.deductedKes)),
  );
  const slot = (W - pad.l - pad.r) / Math.max(1, points.length);
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'trend');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', summary);
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const add = (tag: string, attrs: Record<string, string>) => {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
    return el;
  };
  points.forEach((p, i) => {
    const x = pad.l + i * slot + slot * 0.18;
    const w = slot * 0.64;
    const paid = p.remittedKes + p.deductedKes;
    if (paid > 0)
      add('rect', {
        x: String(x),
        y: String(y(paid)),
        width: String(w),
        height: String(H - pad.b - y(paid)),
        class: p.live ? 'bar bar--live' : 'bar',
      });
    if (p.expectedKes > 0)
      add('line', {
        x1: String(x - 1),
        x2: String(x + w + 1),
        y1: String(y(p.expectedKes)),
        y2: String(y(p.expectedKes)),
        class: 'tick',
      });
    if (i % 2 === 0 || points.length < 8) {
      const t = add('text', {
        x: String(x + w / 2),
        y: String(H - 6),
        'text-anchor': 'middle',
        class: 'axis',
      });
      t.textContent = String(Number(p.date.slice(8)));
    }
  });
  add('line', {
    x1: String(pad.l),
    x2: String(W - pad.r),
    y1: String(H - pad.b),
    y2: String(H - pad.b),
    class: 'base',
  });
  svg.setAttribute('aria-hidden', 'false');
  return svg;
}

export const trendSummary = (points: readonly TrendPoint[]): string => {
  const closed = points.filter((p) => !p.live && p.expectedKes > 0);
  if (!closed.length) return 'Bars of what was remitted each day. No closed days yet.';
  const r = closed.reduce((n, p) => n + p.remittedKes + p.deductedKes, 0);
  const e = closed.reduce((n, p) => n + p.expectedKes, 0);
  return `Bars of what was remitted each day, ticks at the target. Over ${closed.length} closed days, ${formatKes(r)} of ${formatKes(e)} was covered, from ${shortDay(points[0]?.date ?? '')}.`;
};
