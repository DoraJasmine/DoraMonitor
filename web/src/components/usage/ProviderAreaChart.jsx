import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { fmtTokensCompact, fmtMoney } from "@/format";
import { cn } from "@/lib/utils";
import { nearestIndex } from "@/components/chart-geometry.mjs";
import { ProviderMark } from "@/components/usage/ProviderMark";

/**
 * T3Code 风格的按提供方叠加面积图(学习 pingdotgg/t3code UsageProviderChart):
 * - 各系列从 0 起叠加渲染(非堆叠),半透明填充 + 2px 描边,按总量降序 z-order;
 * - Fritsch–Carlson 单调三次插值,控制点取水平跨度 1/3;
 * - y 轴 nice 刻度(1/2/5×10^n),x 轴只标首/中/尾;
 * - ResizeObserver 量取绘图区实际像素后按真实尺寸绘制(Linear/Vercel 系
 *   dashboard 的标准做法):线条、圆点、虚线全部 1:1,无 viewBox 拉伸形变;
 *   刻度文字保持在 HTML 层;
 * - hover 竖向参考线 + 翻面 tooltip + 数据点标记。
 */

const GUTTER_W = 52; // y 刻度槽宽(px)
const X_STRIP_H = 22; // x 标签条高(px)
const TOP_HEADROOM = 12; // 顶部留白(px)
const EDGE_INSET = 2; // 左右出血内缩(px)

/** Monotone cubic path (Fritsch–Carlson tangents, sign-change zeroing). */
function monotonePath(points) {
  const n = points.length;
  if (!n) return "";
  if (n === 1) return `M ${points[0].x} ${points[0].y}`;
  const dx = n > 1 ? points[1].x - points[0].x : 1;
  const slopes = [];
  for (let i = 0; i < n - 1; i++) {
    // 均匀 x 间距:斜率 = 像素增量 / dx,供 c = p ± (m·dx)/3 使用
    slopes.push((points[i + 1].y - points[i].y) / dx);
  }
  const tangents = new Array(n);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (slopes[i - 1] * slopes[i] <= 0) {
      tangents[i] = 0;
    } else {
      // Fritsch–Carlson: 谐波均值并限制幅值,防过冲
      const w1 = 2 * dx + dx;
      const w2 = dx + 2 * dx;
      tangents[i] = (w1 + w2) / (w1 / slopes[i - 1] + w2 / slopes[i]);
      const m = Math.min(Math.abs(slopes[i - 1]), Math.abs(slopes[i])) * 3;
      if (Math.abs(tangents[i]) > m) tangents[i] = Math.sign(tangents[i]) * m;
    }
  }
  if (Math.abs(tangents[0]) > Math.abs(slopes[0]) * 3) tangents[0] = slopes[0] * 3;
  if (Math.abs(tangents[n - 1]) > Math.abs(slopes[n - 2]) * 3) tangents[n - 1] = slopes[n - 2] * 3;

  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 0; i < n - 1; i++) {
    const p1 = points[i];
    const p2 = points[i + 1];
    const c1x = p1.x + dx / 3;
    const c1y = p1.y + (tangents[i] * dx) / 3;
    const c2x = p2.x - dx / 3;
    const c2y = p2.y - (tangents[i + 1] * dx) / 3;
    d += ` C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return d;
}

function monotoneArea(points, baselineY) {
  if (!points.length) return "";
  return `${monotonePath(points)} L ${points[points.length - 1].x} ${baselineY} L ${points[0].x} ${baselineY} Z`;
}

/** y 轴 nice 刻度:步长取 1/2/5×10^n,覆盖 max 且刻度数 ≤ 5。 */
function niceTicks(maxVal) {
  if (!(maxVal > 0)) return [0, 1];
  const raw = maxVal / 4;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  const ticks = [];
  for (let v = 0; v <= maxVal * 1.0001 + step * 0.001; v += step) {
    ticks.push(v);
  }
  return ticks;
}

export function ProviderAreaChart({ labels, series, metric = "tokens", t, resolution = "day", loading }) {
  const plotRef = useRef(null);
  const [size, setSize] = useState(null);
  const [hover, setHover] = useState(null);

  // 绘图区实际像素:ResizeObserver 量多大画多大(1:1,无线条/圆点形变)
  useLayoutEffect(() => {
    const el = plotRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0].contentRect;
      setSize((prev) =>
        prev && prev.w === rect.width && prev.h === rect.height
          ? prev
          : { w: rect.width, h: rect.height }
      );
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const n = (labels || []).length;
  const fmtValue = metric === "cost" ? (v) => fmtMoney(v, {}) : fmtTokensCompact;

  const visibleSeries = useMemo(() => series || [], [series]);

  // 按总量降序 → z-order(总量大的垫底,小的画在上面)
  const ordered = useMemo(
    () =>
      visibleSeries
        .map((s) => ({ ...s, total: (s.values || []).reduce((a, b) => a + (b || 0), 0) }))
        .sort((a, b) => b.total - a.total),
    [visibleSeries]
  );

  const maxVal = useMemo(() => {
    let m = 0;
    for (const s of visibleSeries) {
      for (const v of s.values || []) m = Math.max(m, v || 0);
    }
    return m;
  }, [visibleSeries]);

  const W = size ? Math.max(80, Math.round(size.w)) : 0;
  const H = size ? Math.max(60, Math.round(size.h)) : 0;

  const geometry = useMemo(() => {
    if (!W || !H) return null;
    const xAt = (i) => (n <= 1 ? W / 2 : EDGE_INSET + (i / (n - 1)) * (W - 2 * EDGE_INSET));
    const yAt = (v) => H - (v / maxVal) * (H - TOP_HEADROOM);
    const xs = (labels || []).map((_, i) => xAt(i));
    const paths = ordered.map((s) => {
      const pts = (s.values || []).map((v, i) => ({ x: xAt(i), y: yAt(v || 0) }));
      return { line: monotonePath(pts), area: monotoneArea(pts, H) };
    });
    return { xAt, yAt, xs, paths };
  }, [W, H, n, maxVal, labels, ordered]);

  const ticks = useMemo(() => niceTicks(maxVal), [maxVal]);

  const pointerIndex = (e) => {
    if (!geometry) return null;
    const el = plotRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    if (x < -12 || x > rect.width + 12) return null;
    return nearestIndex(x, geometry.xs);
  };

  const hi = hover != null ? hover : null;
  const tooltipLeftPx = hi != null && geometry ? geometry.xs[hi] : null;
  const flip = tooltipLeftPx != null && tooltipLeftPx > 260;
  const tipRows = hi != null
    ? ordered
        .filter((s) => (s.values || [])[hi])
        .map((s) => ({ key: s.key, label: s.label, color: s.color, value: s.values[hi] }))
        .sort((a, b) => b.value - a.value)
    : [];
  const tipTotal = tipRows.reduce((a, r) => a + r.value, 0);

  const onKeyDown = (e) => {
    if (!n) return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      setHover((h) => (h == null ? n - 1 : Math.max(0, h - 1)));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      setHover((h) => (h == null ? 0 : Math.min(n - 1, h + 1)));
    } else if (e.key === "Home") {
      e.preventDefault();
      setHover(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setHover(n - 1);
    } else if (e.key === "Escape") {
      setHover(null);
    }
  };

  const metricLabel = metric === "cost"
    ? resolution === "hour" ? t("homeHourlyCostTitle") : t("homeDailyCostTitle")
    : resolution === "hour" ? t("homeHourlyTokensTitle") : t("homeDailyTokensTitle");

  const empty = !n || !visibleSeries.length;
  const xLabelIndexes = empty ? [] : [0, Math.floor((n - 1) / 2), n - 1].filter((v, i, a) => a.indexOf(v) === i);

  return (
    <div
      className={cn(
        "relative flex min-h-[280px] w-full flex-1 select-none transition-opacity duration-200",
        loading && "pointer-events-none opacity-40"
      )}
      tabIndex={0}
      role="group"
      aria-label={metricLabel}
      onPointerMove={(e) => setHover(pointerIndex(e))}
      onPointerLeave={() => setHover(null)}
      onKeyDown={onKeyDown}
    >
      {/* y 刻度槽(HTML 文字) */}
      <div className="pointer-events-none relative shrink-0" style={{ width: GUTTER_W }}>
        {geometry
          ? ticks.map((v) => (
              <span
                key={v}
                className="t-caption absolute right-2 -translate-y-1/2 whitespace-nowrap tabular-nums"
                style={{ top: geometry.yAt(v) }}
              >
                {metric === "cost" ? fmtMoney(v, {}) : fmtTokensCompact(v)}
              </span>
            ))
          : null}
      </div>

      {/* 绘图区 + x 标签条 + tooltip — 空态也保留骨架,plotRef 必须始终挂载,
          否则数据晚到时 ResizeObserver 永远绑不上 */}
      <div className="relative flex min-w-0 flex-1 flex-col">
        <div ref={plotRef} className="relative min-h-0 flex-1">
          {empty ? (
            <div className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
              {t("noData")}
            </div>
          ) : geometry ? (
            <svg width={W} height={H} className="absolute inset-0" role="img" aria-label={metricLabel}>
              {/* y grid */}
              {ticks.map((v) => (
                <line
                  key={v}
                  x1={0}
                  x2={W}
                  y1={geometry.yAt(v)}
                  y2={geometry.yAt(v)}
                  stroke="currentColor"
                  className="text-border/40"
                  strokeWidth={1}
                />
              ))}

              {/* hovered vertical guideline (under curves) */}
              {hi != null && (
                <line
                  x1={geometry.xs[hi]}
                  x2={geometry.xs[hi]}
                  y1={TOP_HEADROOM}
                  y2={H}
                  stroke="currentColor"
                  className="text-muted-foreground/40"
                  strokeWidth={1}
                  strokeDasharray="3 3"
                />
              )}

              {/* overlaid provider areas — z-ordered by total desc */}
              {ordered.map((s, i) => (
                <g key={s.key} opacity={s.total > 0 ? 1 : 0.25}>
                  <path d={geometry.paths[i].area} fill={s.color} fillOpacity={0.12} />
                  <path
                    d={geometry.paths[i].line}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                </g>
              ))}

              {/* hover point markers */}
              {hi != null &&
                ordered.map((s) => {
                  const v = (s.values || [])[hi] || 0;
                  if (!v) return null;
                  return (
                    <circle
                      key={s.key}
                      cx={geometry.xs[hi]}
                      cy={geometry.yAt(v)}
                      r={4}
                      fill={s.color}
                      stroke="var(--background)"
                      strokeWidth={1.5}
                    />
                  );
                })}
            </svg>
          ) : null}
        </div>

        {/* x 标签条 */}
        <div className="pointer-events-none relative shrink-0" style={{ height: X_STRIP_H }}>
          {geometry
            ? xLabelIndexes.map((i) => (
                <span
                  key={i}
                  className="t-caption absolute whitespace-nowrap tabular-nums"
                  style={{
                    left: `${(geometry.xAt(i) / W) * 100}%`,
                    top: 4,
                    transform: i === 0 ? "translateX(2px)" : i === n - 1 ? "translateX(calc(-100% - 2px))" : "translateX(-50%)",
                  }}
                >
                  {(labels || [])[i]}
                </span>
              ))
            : null}
        </div>

        {/* tooltip */}
        {hi != null && geometry && tooltipLeftPx != null && (
          <div
            className="pointer-events-none absolute top-2 z-10 min-w-[180px] rounded-lg border border-border bg-popover/95 px-3 py-2 shadow-panel backdrop-blur"
            style={{ left: tooltipLeftPx, transform: flip ? "translateX(calc(-100% - 14px))" : "translateX(14px)" }}
          >
            <div className="t-caption mb-1">{(labels || [])[hi]}</div>
            {tipRows.map((r) => (
              <div key={r.key} className="flex items-center justify-between gap-3 py-0.5">
                <span className="flex min-w-0 items-center gap-1.5">
                  <ProviderMark tool={r.key} label={r.label} color={r.color} size={14} />
                  <span className="t-body truncate">{r.label}</span>
                </span>
                <span className="num t-label">{fmtValue(r.value)}</span>
              </div>
            ))}
            {tipRows.length > 1 && (
              <div className="mt-1 flex items-center justify-between gap-3 border-t border-border/60 pt-1">
                <span className="t-caption">{t("homeTotal")}</span>
                <span className="num t-label">{fmtValue(tipTotal)}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* sr-only data table mirror — div 裁剪,防止 table 最小宽度撑破横向布局 */}
      <div className="sr-only">
        <table>
          <caption>{metricLabel}</caption>
          <thead>
            <tr>
              <th scope="col">{t("homeProvider")}</th>
              {(labels || []).map((l) => (
                <th key={l} scope="col">{l}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleSeries.map((s) => (
              <tr key={s.key}>
                <th scope="row">{s.label}</th>
                {(s.values || []).map((v, i) => (
                  <td key={i}>{fmtValue(v)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
