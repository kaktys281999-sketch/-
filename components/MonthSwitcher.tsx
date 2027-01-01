"use client";

import { monthKey, monthLabel, shiftMonth } from "@/lib/format";

// Месяц крупным словом слева, стрелки клавишами справа. Из другого месяца
// обратно возвращает «к сегодня».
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
    <div className="flex items-center gap-1.5 pt-1">
      <button
        type="button"
        onClick={() => onChange(shiftMonth(value, -1))}
        className="k btn-tint odin order-2"
        aria-label="Предыдущий месяц"
      >
        ‹
      </button>
      <button
        type="button"
        onClick={() => !isCurrent && onChange(current)}
        disabled={isCurrent}
        className="order-1 mr-auto text-left font-display text-[27px] font-extrabold leading-[1.1] tracking-[-0.03em] disabled:cursor-default"
        title={isCurrent ? undefined : "К текущему месяцу"}
      >
        {monthLabel(value)}
        {!isCurrent && <span className="slovo ml-3 whitespace-nowrap font-sans text-[14px] tracking-normal">к сегодня</span>}
      </button>
      <button
        type="button"
        onClick={() => onChange(shiftMonth(value, 1))}
        className="k btn-tint odin order-3"
        aria-label="Следующий месяц"
      >
        ›
      </button>
    </div>
  );
}
