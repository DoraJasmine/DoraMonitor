import React from "react";
import { fmtPct } from "@/format";

/**
 * T3Code 式分段条(学习 UsageShareBar):纯 flexbox,`flex: value 1 0`
 * 按值占比分宽,条本体 aria-hidden,图例在下方承载全部数字。
 */

export function ShareBar({ label, segments, format, aside }) {
  const visible = (segments || []).filter((s) => s.value > 0);
  const total = visible.reduce((a, s) => a + s.value, 0);
  if (!visible.length || total <= 0) return null;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <span className="t-label">{label}</span>
        {aside}
      </div>
      <div aria-hidden className="flex h-2 gap-px overflow-hidden rounded-full">
        {visible.map((s) => (
          <div
            key={s.label}
            className="first:rounded-l-full last:rounded-r-full"
            style={{ flex: `${s.value} 1 0`, backgroundColor: s.color }}
            title={`${s.label} · ${format(s.value)} · ${fmtPct(s.value / total)}`}
          />
        ))}
      </div>
      <ul aria-label={label} className="flex flex-wrap gap-x-4 gap-y-1">
        {visible.map((s) => (
          <li key={s.label} className="flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: s.color }} />
            <span className="t-body">{s.label}</span>
            <span className="num t-body text-foreground/70">{format(s.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
