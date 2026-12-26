"use client";

import { AppState } from "@/lib/types";
import { monthSummary } from "@/lib/store";
import { shiftMonth, monthShortLabel, formatMoney } from "@/lib/format";

// Динамика доход/расход за последние 6 месяцев (заканчивая выбранным)
export function MonthlyTrend({
  state,
  month,
  onSelectMonth,
}: {
  state: AppState;
  month: string;
  onSelectMonth?: (key: string) => void;
}) {
  const months = Array.from({ length: 6 }, (_, i) => shiftMonth(month, i - 5));
  const data = months.map((m) => ({ key: m, ...monthSummary(state, m) }));
  const max = Math.max(1, ...data.map((d) => Math.max(d.income, d.expense)));

  return (
    <div className="card px-5 pb-4 pt-4">
      <div className="mb-3 flex items-center justify-between">
        <span className="zag">Динамика по месяцам</span>
        <div className="flex items-center gap-3 text-[13px] text-dim">
          <span className="flex items-center gap-1">
            <span className="h-2.5 w-2.5 bg-pos-fill" />
            Доход
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2.5 w-2.5 bg-accent" />
            Расход
          </span>
        </div>
      </div>
      <div className="flex items-end justify-between gap-1.5">
        {data.map((d) => {
          const active = d.key === month;
          return (
            <button
              key={d.key}
              type="button"
              onClick={() => onSelectMonth?.(d.key)}
              className="group flex flex-1 flex-col items-center gap-1.5"
            >
              <div className="flex h-32 w-full items-end justify-center gap-[4px]">
                <Bar value={d.income} max={max} className="text-pos" />
                <Bar value={d.expense} max={max} className="" />
              </div>
              <span
                className={`px-1.5 pb-0.5 text-[13px] ${active ? "tab-on" : "text-dim"}`}
              >
                {monthShortLabel(d.key)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Bar({
  value,
  max,
  className,
}: {
  value: number;
  max: number;
  className: string;
}) {
  // минимальная видимая высота для ненулевых значений
  const pct = value > 0 ? Math.max(6, (value / max) * 100) : 0;
  return (
    <div
      title={formatMoney(value)}
      className={`stolbik w-[34%] max-w-[26px] ${className}`}
      style={{ height: `${pct}%` }}
    />
  );
}
