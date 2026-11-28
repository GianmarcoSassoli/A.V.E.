"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

export type TrendPoint = {
  sessionId: string;
  scenarioId: string;
  patientName: string;
  createdAt: string;
  score: number;
};

const HEIGHT = 240;
const PAD = { top: 16, right: 20, bottom: 30, left: 40 };
const GRID = [0, 25, 50, 75, 100];

function shortDate(iso: string) {
  return new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

// Total score of every finished session, oldest first, one series. Sessions are
// spaced evenly (practice often happens in bursts on one day), the date is in the
// tooltip and the table. Hover or arrow keys move the crosshair; click opens the report.
export function ScoreTrendChart({ points }: { points: TrendPoint[] }) {
  const router = useRouter();
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const element = wrap.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(280, entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const plotW = width - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const y = (score: number) => PAD.top + plotH - (score / 100) * plotH;
  const path = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.score).toFixed(1)}`).join(" ");

  // Label only the first and last sessions on the x-axis, plus the hovered one in the tooltip.
  const tickIdx = points.length > 1 ? [0, points.length - 1] : [0];

  function nearest(clientX: number) {
    const rect = wrap.current?.getBoundingClientRect();
    if (!rect || points.length === 0) return null;
    const px = clientX - rect.left;
    if (points.length === 1) return 0;
    const i = Math.round(((px - PAD.left) / plotW) * (points.length - 1));
    return Math.min(points.length - 1, Math.max(0, i));
  }

  const open = (i: number) => {
    const p = points[i];
    router.push(`/history/${encodeURIComponent(p.scenarioId)}/${encodeURIComponent(p.sessionId)}`);
  };

  const current = active !== null ? points[active] : null;
  const tipLeft = active !== null ? Math.min(Math.max(x(active), 90), width - 90) : 0;

  return (
    <div
      ref={wrap}
      className="trend-chart"
      tabIndex={0}
      role="img"
      aria-label={`Score over ${points.length} sessions, from ${points[0]?.score} to ${points[points.length - 1]?.score}. Use the arrow keys to step through sessions, Enter to open one.`}
      onPointerMove={(event) => setActive(nearest(event.clientX))}
      onPointerLeave={() => setActive(null)}
      onClick={(event) => {
        const i = nearest(event.clientX);
        if (i !== null) open(i);
      }}
      onFocus={() => setActive((value) => value ?? points.length - 1)}
      onBlur={() => setActive(null)}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight") setActive((v) => Math.min(points.length - 1, (v ?? -1) + 1));
        else if (event.key === "ArrowLeft") setActive((v) => Math.max(0, (v ?? points.length) - 1));
        else if (event.key === "Enter" && active !== null) open(active);
        else return;
        event.preventDefault();
      }}
    >
      <svg width={width} height={HEIGHT} aria-hidden="true">
        {GRID.map((value) => (
          <g key={value}>
            <line
              className={value === 0 ? "trend-baseline" : "trend-grid"}
              x1={PAD.left}
              x2={width - PAD.right}
              y1={y(value)}
              y2={y(value)}
            />
            <text className="trend-axis" x={PAD.left - 10} y={y(value)} dy="0.32em" textAnchor="end">
              {value}
            </text>
          </g>
        ))}
        {tickIdx.map((i) => (
          <text
            key={i}
            className="trend-axis"
            x={x(i)}
            y={HEIGHT - 8}
            textAnchor={points.length === 1 ? "middle" : i === 0 ? "start" : "end"}
          >
            {shortDate(points[i].createdAt)}
          </text>
        ))}

        {active !== null && (
          <line className="trend-crosshair" x1={x(active)} x2={x(active)} y1={PAD.top} y2={PAD.top + plotH} />
        )}
        {points.length > 1 && <path className="trend-line" d={path} />}
        {points.map((p, i) => (
          <circle
            key={p.sessionId}
            className={`trend-dot ${active === i ? "active" : ""}`}
            cx={x(i)}
            cy={y(p.score)}
            r={active === i ? 6 : 4.5}
          />
        ))}
        {/* Direct label on the latest session only. */}
        {points.length > 0 && active === null && (
          <text
            className="trend-label"
            x={x(points.length - 1)}
            y={y(points[points.length - 1].score) - 12}
            textAnchor={points.length === 1 ? "middle" : "end"}
          >
            {points[points.length - 1].score}
          </text>
        )}
      </svg>

      {current && (
        <div className="trend-tooltip" style={{ left: tipLeft }}>
          <strong>
            {current.score}
            <small>/100</small>
          </strong>
          <span>{current.patientName}</span>
          <span className="trend-tooltip-date">{shortDate(current.createdAt)} · click to open</span>
        </div>
      )}
    </div>
  );
}
