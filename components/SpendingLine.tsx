"use client";

import { AppState } from "@/lib/types";
import { cumulativeSpending } from "@/lib/calc";
import { formatMoney, monthLabel, shiftMonth } from "@/lib/format";

// Главная карточка «Сводки», как Monthly spending в Copilot Money: крупно
// потрачено, ниже прошлый месяц к тому же числу, линия накопленных трат против
// прошлого месяца пунктиром. Пока тратите меньше, чем к этому дню в прошлом
// месяце, линия зелёная, больше красная. В конце метка «меньше на …» или
// «больше на …» (у Copilot «$125 under»).

const W = 320;
const H = 132;
const PAD_TOP = 26; // место под метку над концом линии
const PAD_BOTTOM = 6;

// предлог и падеж месяца для подписи «в сентябре»
const IN_MONTH = [
  "январе", "феврале", "марте", "апреле", "мае", "июне",
  "июле", "августе", "сентябре", "октябре", "ноябре", "декабре",
];

export function SpendingLine({
  state,
  month,
  today,
  onOpen,
}: {
  state: AppState;
  month: string;
  today: string;
  onOpen?: () => void;
}) {
  const cur = cumulativeSpending(state, month, today);
  const prevMonth = shiftMonth(month, -1);
  const prevFull = cumulativeSpending(state, prevMonth, today).map((v) => v ?? 0);
  const days = cur.length;
  // прошлый месяц на шкале этого: день i, а короче месяц, держим последнее значение
  const prev = Array.from({ length: days }, (_, i) => prevFull[Math.min(i, prevFull.length - 1)] ?? 0);

  const lastIdx = cur.reduce<number>((last, v, i) => (v === null ? last : i), -1);
  const spent = lastIdx >= 0 ? (cur[lastIdx] as number) : 0;
  const prevAtSameDay = lastIdx >= 0 ? prev[lastIdx] : 0;
  const prevTotal = prevFull[prevFull.length - 1] ?? 0;
  const hasPrev = prevTotal > 0;
  const diff = spent - prevAtSameDay;
  const under = diff <= 0;
  const notStarted = lastIdx < 0;

  const max = Math.max(1, ...prev, ...cur.map((v) => v ?? 0)) * 1.08;
  const x = (i: number) => (days <= 1 ? 0 : (i / (days - 1)) * W);
  const y = (v: number) => PAD_TOP + (1 - v / max) * (H - PAD_TOP - PAD_BOTTOM);

  const prevPath = prev.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  const curPath = cur
    .slice(0, lastIdx + 1)
    .map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v ?? 0).toFixed(1)}`)
    .join(" ");

  // Цвет линии по дням: в пределах прошлого месяца зелёный, сверх него красный.
  // Без прошлого месяца сравнивать не с чем, линия синяя.
  const stops = cur.slice(0, lastIdx + 1).map((v, i) => ({
    offset: lastIdx > 0 ? i / lastIdx : 0,
    color: !hasPrev
      ? "var(--fin-accent-text)"
      : (v ?? 0) <= prev[i]
        ? "var(--fin-pos-fill)"
        : "var(--fin-neg-fill)",
  }));
  const endColor = stops.length ? stops[stops.length - 1].color : "var(--fin-accent-text)";
  const gradId = `spend-${month}`;

  const endX = lastIdx >= 0 ? (x(lastIdx) / W) * 100 : 0;
  const endY = lastIdx >= 0 ? (y(spent) / H) * 100 : 0;
  const prevMonthIdx = Number(prevMonth.slice(5, 7)) - 1;
  const dayNum = lastIdx + 1;

  return (
    <div className="card overflow-hidden md:col-span-2">
      <div className="px-5 pt-5">
        <div className="flex items-center justify-between">
          <span className="text-[15px] font-semibold">Траты за месяц</span>
          {onOpen && (
            <button type="button" onClick={onOpen} className="text-[15px] font-medium text-dim">
              Операции ›
            </button>
          )}
        </div>
        <div className="mt-4 text-center">
          <div className="num text-[40px] leading-none">{formatMoney(spent)}</div>
          <div className="mt-2 text-[14px] text-dim">
            {notStarted
              ? `${monthLabel(month)} ещё не начался`
              : hasPrev
                ? `в ${IN_MONTH[prevMonthIdx]} к ${dayNum}-му числу ${formatMoney(prevAtSameDay)}`
                : `в ${IN_MONTH[prevMonthIdx]} трат не было`}
          </div>
        </div>
      </div>

      <div className="relative mx-4 mt-2 h-[132px]">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="absolute inset-0 h-full w-full"
          aria-hidden
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2={x(Math.max(lastIdx, 0))} y2="0" gradientUnits="userSpaceOnUse">
              {stops.map((s, i) => (
                <stop key={i} offset={s.offset} stopColor={s.color} />
              ))}
            </linearGradient>
          </defs>
          {hasPrev && (
            <path
              d={prevPath}
              fill="none"
              stroke="var(--fin-dim)"
              strokeOpacity="0.55"
              strokeWidth="1.5"
              strokeDasharray="3 4"
              vectorEffect="non-scaling-stroke"
            />
          )}
          {lastIdx >= 0 && (
            <path
              d={curPath}
              fill="none"
              stroke={lastIdx > 0 ? `url(#${gradId})` : endColor}
              strokeWidth="2.5"
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>

        {lastIdx >= 0 && (
          <>
            <span
              className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full ring-[3px] ring-[var(--fin-card)]"
              style={{ left: `${endX}%`, top: `${endY}%`, background: endColor }}
            />
            {hasPrev && diff !== 0 && (
              <span
                className={`absolute ${under ? "tag-under" : "tag-over"}`}
                style={{
                  top: `${endY}%`,
                  // метка не вылезает из карточки: у левого края встаёт правее точки,
                  // у правого левее, в середине по центру над ней
                  left: `${endX}%`,
                  transform: `translate(${endX < 25 ? "-14px" : endX > 70 ? "calc(-100% + 14px)" : "-50%"}, calc(-100% - 12px))`,
                }}
              >
                {under ? "меньше" : "больше"} на {formatMoney(Math.abs(diff))}
              </span>
            )}
          </>
        )}
      </div>

      <div className="flex justify-between px-4 pb-4 pt-1 font-mono text-[10px] text-dim">
        <span>1</span>
        <span>{Math.ceil(days / 2)}</span>
        <span>{days}</span>
      </div>
    </div>
  );
}
