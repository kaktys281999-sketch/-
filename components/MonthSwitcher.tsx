"use client";

import { monthKey, monthLabel, shiftMonth } from "@/lib/format";

export function MonthSwitcher({
  value,
  onChange,
}: {
  value: string;
  onChange: (key: string) => void;
}) {
  const current = monthKey(new Date());
  const isCurrent = value === current;
  return (
    <div className="card flex items-center justify-between p-1">
      <button
        type="button"
        onClick={() => onChange(shiftMonth(value, -1))}
        className="flex h-11 w-12 items-center justify-center rounded-control text-xl text-accent-text active:bg-bg"
        aria-label="Предыдущий месяц"
      >
        ‹
      </button>
      <button
        type="button"
        onClick={() => !isCurrent && onChange(current)}
        disabled={isCurrent}
        className="font-display text-[16px] font-bold tracking-[-0.01em] disabled:cursor-default"
        title={isCurrent ? undefined : "К текущему месяцу"}
      >
        {monthLabel(value)}
        {!isCurrent && <span className="ml-1.5 font-sans text-[12px] font-semibold text-accent-text">сегодня</span>}
      </button>
      <button
        type="button"
        onClick={() => onChange(shiftMonth(value, 1))}
        className="flex h-11 w-12 items-center justify-center rounded-control text-xl text-accent-text active:bg-bg"
        aria-label="Следующий месяц"
      >
        ›
      </button>
    </div>
  );
}
