"use client";

import { useMemo, useState } from "react";
import { AppState } from "@/lib/types";
import { formatDateShort, formatMoney, monthKeyFromISO, shiftMonth } from "@/lib/format";
import { useStore } from "@/lib/store";
import { Change, findChanges } from "@/lib/statement/changes";
import { Card } from "./ui";

const CHANGES_SHOWN = 6;

// От чего владелец отказался, на этом устройстве больше не предлагаем
const HIDDEN_KEY = "finance-changes-hidden-v1";
function loadHidden(): string[] {
  try {
    const list: unknown = JSON.parse(window.localStorage.getItem(HIDDEN_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

// Подписки, аренда и другие ежемесячные платежи, которые видно по выпискам. Каждое
// предложение принимается одним нажатием, без нажатия ничего не меняется
export function Changes({ state, title = "Что поменялось" }: { state: AppState; title?: string }) {
  const { updateRecurring, addRecurring } = useStore();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set(loadHidden()));
  const [all, setAll] = useState(false);
  const changes = useMemo(() => findChanges(state), [state]).filter((c) => !hidden.has(c.key));
  const [settled, setSettled] = useState(0);
  if (!changes.length && !settled) return null;
  const shown = all ? changes : changes.slice(0, CHANGES_SHOWN);
  const hide = (key: string) => setHidden((h) => new Set([...h, key]));
  const refuse = (key: string) => {
    hide(key);
    try {
      window.localStorage.setItem(HIDDEN_KEY, JSON.stringify([...new Set([...loadHidden(), key])].slice(-200)));
    } catch {
      // хранилище недоступно, спросим ещё раз в другой день
    }
  };

  function accept(c: Change) {
    if (c.kind === "price") updateRecurring(c.ruleId, { amount: c.now });
    else if (c.kind === "gone") updateRecurring(c.ruleId, { active: false });
    else {
      addRecurring({
        title: c.title,
        type: c.type,
        category: c.category,
        amount: c.amount,
        accountId: c.accountId,
        dayOfMonth: c.day,
        // последний платёж уже записан обычной тратой, правило со следующего
        startMonth: shiftMonth(monthKeyFromISO(c.last), 1),
        note: "",
        kind: "subscription",
        active: true,
      });
    }
    hide(c.key);
    setSettled((n) => n + 1);
  }

  return (
    <Card className="!px-0 !pb-2 !pt-4">
      <div className="zag px-5 pb-1">{title}</div>
      <p className="px-5 pb-1.5 text-[13px] leading-snug text-dim">
        {changes.length ? "Ежемесячные платежи из выписок. Без нажатия всё останется как было" : "Всё разобрано"}
      </p>
      {shown.map((c) => (
        <div key={c.key} className="flex items-center gap-3 px-5 py-2.5">
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[16px] font-bold tracking-[-0.01em]">{c.title}</span>
            <span className="block text-[13px] leading-snug text-dim">{changeText(c)}</span>
          </span>
          <button type="button" onClick={() => accept(c)} className="k btn-tint min-h-[40px] shrink-0 px-3.5 text-[14px]">
            {c.kind === "price" ? "Обновить" : c.kind === "gone" ? "Отключить" : "Добавить"}
          </button>
          <button
            type="button"
            onClick={() => refuse(c.key)}
            aria-label={`Оставить как есть, ${c.title}`}
            className="-mr-2 flex h-10 w-8 shrink-0 items-center justify-center text-[15px] text-dim"
          >
            ×
          </button>
        </div>
      ))}
      {!all && changes.length > CHANGES_SHOWN && (
        <button type="button" onClick={() => setAll(true)} className="btn-ghost w-full text-[15px]">
          Ещё {changes.length - CHANGES_SHOWN}
        </button>
      )}
    </Card>
  );
}

function changeText(c: Change): string {
  if (c.kind === "price") {
    return `в плане ${formatMoney(c.was)}, выходит ${formatMoney(c.now)}`;
  }
  if (c.kind === "gone") {
    return `${formatMoney(c.amount)}, ${c.last ? `не видно с ${formatDateShort(c.last)}` : "в выписках не видно"}`;
  }
  const when = c.title.toLowerCase().startsWith("налог") ? `до ${c.day} числа` : `около ${c.day} числа`;
  return `${c.about ? "обычно " : ""}${formatMoney(c.amount)}, ${when}${c.about ? ", суммы разные" : ""}`;
}
