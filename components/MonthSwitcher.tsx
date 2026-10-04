"use client";

import { monthKey, monthLabel, shiftMonth } from "@/lib/format";

// Переключатель месяца компактной пилюлей, как контролы Copilot: стрелки по
// краям, месяц посередине, «к текущему» тоном под ним.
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
    <div className="flex items-center justify-center gap-1">
      <button
        type="button"
        onClick={() => onChange(shiftMonth(value, -1))}
        className="flex h-10 w-10 items-center justify-center rounded-full text-xl text-dim active:bg-inset"
        aria-label="Предыдущий месяц"
      >
        ‹
      </button>
      <button
        type="button"
        onClick={() => !isCurrent && onChange(current)}
        disabled={isCurrent}
        className="tab-on min-h-[40px] px-5 font-display text-[16px] font-bold tracking-[-0.01em] disabled:cursor-default"
        title={isCurrent ? undefined : "К текущему месяцу"}
      >
        {monthLabel(value)}
        {!isCurrent && <span className="ml-2 font-sans text-[12px] font-semibold text-accent-text">к сегодня</span>}
      </button>
      <button
        type="button"
        onClick={() => onChange(shiftMonth(value, 1))}
        className="flex h-10 w-10 items-center justify-center rounded-full text-xl text-dim active:bg-inset"
        aria-label="Следующий месяц"
      >
        ›
      </button>
    </div>
  );
}
