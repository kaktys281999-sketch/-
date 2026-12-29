"use client";

import { useMemo, useState } from "react";
import { AppState } from "@/lib/types";
import { formatDateShort, formatMoney, plural, shiftMonth, monthKeyFromISO } from "@/lib/format";
import { currentBalance, useStore } from "@/lib/store";
import { Batch, Choices, isAdding, targetOf } from "@/lib/statement/plan";
import { Change, findChanges } from "@/lib/statement/changes";
import { dayDiff } from "@/lib/statement/match";
import { Card } from "../ui";

export interface LoadResult {
  id: string;
  batch: Batch;
  choices: Choices;
}

export function Done({
  state,
  result,
  onUndo,
  onShow,
  onOpenSettings,
}: {
  state: AppState;
  result: LoadResult;
  onUndo: () => void;
  onShow: () => void;
  onOpenSettings: () => void;
}) {
  const { batch, choices } = result;
  const imports = (state.bankImports ?? []).filter((i) => i.id === result.id || i.batch === result.id);
  const added = imports.reduce((s, i) => s + i.added, 0);
  // Счета, куда уходили переводы, а выписки по ним нет: наличные, Сплит. Их
  // траты никто не показал, остаток надо сверить руками
  const loaded = new Set(batch.plans.map((p) => p.accountId));
  const last = batch.plans.map((p) => p.statement.to).sort().slice(-1)[0];
  const touched = new Set<string>();
  for (const r of batch.plans.flatMap((p) => p.rows)) {
    if (!isAdding(r, choices)) continue;
    const t = targetOf(r, choices);
    if (t.kind === "transfer" && !loaded.has(t.otherId)) touched.add(t.otherId);
  }
  const names = state.accounts.filter((a) => touched.has(a.id)).map((a) => a.name);

  return (
    <div className="space-y-4">
      <Card className="!px-0 !py-4">
        <span className="badge badge-pos">Готово</span>
        <div className="mt-3 flex items-baseline gap-2">
          <span className="num text-[40px] leading-none">{added}</span>
          <span className="text-[16px] text-ink-2">
            {plural(added, ["операция добавлена", "операции добавлены", "операций добавлено"])}
          </span>
        </div>
        <div className="mt-4 border-t border-line py-1">
          {batch.plans.map((p) => (
            <div key={p.accountId} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-[15px]">
              <span className="min-w-0">
                <span className="block truncate">{state.accounts.find((a) => a.id === p.accountId)?.name}</span>
                <span className="block text-[13px] text-dim">
                  {p.statement.closingKop === null
                    ? choices.balances?.[p.accountId]
                      ? "с ваших слов"
                      : `по операциям на ${formatDateShort(p.statement.to)}`
                    : dayDiff(last, p.statement.to) > 2
                      ? `сошлось на ${formatDateShort(p.statement.to)}, дальше выписки нет`
                      : `как в банке на ${formatDateShort(p.statement.to)}`}
                </span>
              </span>
              <span className="shrink-0 text-[17px] font-extrabold tracking-[-0.02em]">{formatMoney(currentBalance(state, p.accountId))}</span>
            </div>
          ))}
        </div>
      </Card>

      <Changes state={state} />

      {names.length > 0 && (
        <div className="uved flex items-center justify-between gap-3 px-4 py-3.5">
          <span className="min-w-0 text-[13px] leading-snug text-ink">
            <span className="block font-semibold">Сверьте остаток руками</span>
            <span className="block text-ink-2">
              {names.join(", ")}. Туда уходили переводы, а траты с них выписки не видят
            </span>
          </span>
          <button type="button" onClick={onOpenSettings} className="k btn-tint min-h-[40px] shrink-0 px-3.5 text-[14px]">
            Сверить
          </button>
        </div>
      )}
      <button type="button" onClick={onShow} className="k k--i btn-primary min-h-[52px] w-full text-[16px]">
        Смотреть операции
      </button>
      <button type="button" onClick={onUndo} className="k btn-quiet min-h-[48px] w-full text-[15px]">
        Отменить загрузку
      </button>
    </div>
  );
}

const CHANGES_SHOWN = 6;

// Подписки и аренда, которые за это время изменились. Каждое предложение
// принимается одним нажатием, без нажатия ничего не меняется
function Changes({ state }: { state: AppState }) {
  const { updateRecurring, addRecurring } = useStore();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [all, setAll] = useState(false);
  const changes = useMemo(() => findChanges(state), [state]).filter((c) => !hidden.has(c.key));
  const [settled, setSettled] = useState(0);
  if (!changes.length && !settled) return null;
  const shown = all ? changes : changes.slice(0, CHANGES_SHOWN);
  const hide = (key: string) => setHidden((h) => new Set([...h, key]));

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
      <div className="px-5 pb-1 text-[15px] font-semibold">Что поменялось</div>
      <p className="px-5 pb-1.5 text-[13px] leading-snug text-dim">
        {changes.length ? "По подпискам и ежемесячным платежам. Без нажатия всё останется как было" : "Всё разобрано"}
      </p>
      {shown.map((c) => (
        <div key={c.key} className="flex items-center gap-3 px-5 py-2.5">
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-medium">{c.title}</span>
            <span className="block text-[13px] leading-snug text-dim">{changeText(c)}</span>
          </span>
          <button type="button" onClick={() => accept(c)} className="k btn-tint min-h-[40px] shrink-0 px-3.5 text-[14px]">
            {c.kind === "price" ? "Обновить" : c.kind === "gone" ? "Отключить" : "В подписки"}
          </button>
          <button
            type="button"
            onClick={() => hide(c.key)}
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
    return `было ${formatMoney(c.was)}, теперь ${formatMoney(c.now)}`;
  }
  if (c.kind === "gone") {
    return `${formatMoney(c.amount)}, ${c.last ? `не видно с ${formatDateShort(c.last)}` : "в выписках не видно"}`;
  }
  return `${formatMoney(c.amount)}, ${c.months} ${plural(c.months, ["месяц", "месяца", "месяцев"])} подряд, около ${c.day} числа`;
}
