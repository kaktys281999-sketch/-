"use client";

import { AppState } from "@/lib/types";
import { cumulativeSpending } from "@/lib/calc";
import { formatMoney, monthLabel, shiftMonth } from "@/lib/format";

// Главное на «Сводке», лежит на краске. Крупно потрачено, ниже прошлый месяц
// к тому же числу. Площадь под линией закрашена ручкой, это и есть траты,
// прошлый месяц идёт пунктиром. У шарика метка «меньше на …» зелёным словом
// или «больше на …» красным.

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

  // Площадь под линией чуть светлее листа, это и есть потраченное. Прошлый месяц только пунктиром.
  // Больше или меньше прошлого говорит метка у шарика, красным или зелёным словом
  const px = (i: number) => `${((x(i) / W) * 100).toFixed(2)}%`;
  const py = (v: number) => `${((y(v) / H) * 100).toFixed(2)}%`;
  const ploshchad = `polygon(${[
    ...cur.slice(0, lastIdx + 1).map((v, i) => `${px(i)} ${py(v ?? 0)}`),
    `${px(Math.max(lastIdx, 0))} 100%`,
    "0% 100%",
  ].join(",")})`;

  const endX = lastIdx >= 0 ? (x(lastIdx) / W) * 100 : 0;
  const endY = lastIdx >= 0 ? (y(spent) / H) * 100 : 0;
  const prevMonthIdx = Number(prevMonth.slice(5, 7)) - 1;
  const dayNum = lastIdx + 1;

  return (
    <div className="erg-kraska -mx-4 overflow-hidden md:col-span-2 md:mx-0">
      <div className="px-4 pt-4 md:px-6 md:pt-5">
        <div className="flex items-center justify-between">
          <span className="zag">Траты за месяц</span>
          {onOpen && (
            <button type="button" onClick={onOpen} className="slovo text-[14px]">
              Операции
            </button>
          )}
        </div>
        <div className="mt-5">
          <div className="num-gl text-[clamp(54px,16vw,92px)] leading-[0.8]">{formatMoney(spent)}</div>
          <div className="mt-3.5 text-[14px] text-dim">
            {notStarted
              ? `${monthLabel(month)} ещё не начался`
              : hasPrev
                ? `в ${IN_MONTH[prevMonthIdx]} к ${dayNum}-му числу ${formatMoney(prevAtSameDay)}`
                : `в ${IN_MONTH[prevMonthIdx]} трат не было`}
          </div>
        </div>
      </div>

      <div className="relative mt-5 h-[148px] md:h-[190px]">
        {lastIdx > 0 && <div className="shtrih-ploshchad absolute inset-0" style={{ clipPath: ploshchad }} aria-hidden />}
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="absolute inset-0 h-full w-full"
          aria-hidden
        >
          {hasPrev && (
            <path
              d={prevPath}
              fill="none"
              stroke="var(--fin-dim)"
              strokeWidth="2"
              strokeDasharray="2 5"
              vectorEffect="non-scaling-stroke"
            />
          )}
          {lastIdx >= 0 && (
            <path
              d={curPath}
              fill="none"
              stroke="currentColor"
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
              className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent ring-[4px] ring-[var(--fin-card)]"
              style={{ left: `clamp(10px, ${endX}%, calc(100% - 10px))`, top: `${endY}%` }}
            />
            {hasPrev && diff !== 0 && (
              <span
                className={`absolute ${under ? "tag-under" : "tag-over"}`}
                style={{
                  top: `${endY}%`,
                  // метка не вылезает из карточки: у левого края встаёт правее точки,
                  // у правого левее, в середине по центру над ней
                  left: `${endX}%`,
                  transform: `translate(${endX < 6 ? "4px" : endX < 25 ? "-14px" : endX > 70 ? "calc(-100% + 14px)" : "-50%"}, calc(-100% - 15px))`,
                }}
              >
                {under ? "меньше" : "больше"} на {formatMoney(Math.abs(diff))}
              </span>
            )}
          </>
        )}
      </div>

      <div className="flex justify-between px-4 pb-3 pt-2 text-[13px] text-dim md:px-6">
        <span>1</span>
        <span>{Math.ceil(days / 2)}</span>
        <span>{days}</span>
      </div>
    </div>
  );
}
