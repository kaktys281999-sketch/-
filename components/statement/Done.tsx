"use client";

import { AppState } from "@/lib/types";
import { formatDateShort, formatMoney, plural } from "@/lib/format";
import { currentBalance } from "@/lib/store";
import { Batch, Choices, isAdding, targetOf } from "@/lib/statement/plan";
import { dayDiff } from "@/lib/statement/match";
import { waitingCount } from "@/lib/statement/questions";
import { Card } from "../ui";
import { Changes } from "../Changes";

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
  onQuestions,
  onOpenSettings,
}: {
  state: AppState;
  result: LoadResult;
  onUndo: () => void;
  onQuestions: () => void;
  onShow: () => void;
  onOpenSettings: () => void;
}) {
  const { batch, choices } = result;
  const imports = (state.bankImports ?? []).filter((i) => i.id === result.id || i.batch === result.id);
  const added = imports.reduce((s, i) => s + i.added, 0);
  const waiting = waitingCount(state);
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
      </Card>

      {waiting > 0 && (
        <Card className="!px-0 !py-4">
          <div className="text-[15px] font-semibold">
            {waiting} {plural(waiting, ["операция ждёт", "операции ждут", "операций ждут"])} ответа
          </div>
          <p className="mt-1 text-[13px] leading-snug text-dim">Я не понял, что это, и в доходы и траты не добавил</p>
          <button type="button" onClick={onQuestions} className="k k--i btn-primary mt-3.5 min-h-[52px] w-full text-[16px]">
            Ответить
          </button>
        </Card>
      )}

      <Card className="!px-0 !py-4">
        <div className="zag">Остатки</div>
        <div className="py-1">
          {batch.plans.map((p) => (
            <div key={p.accountId} className="flex items-center justify-between gap-3 py-2.5 text-[15px]">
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
      <button
        type="button"
        onClick={onShow}
        className={waiting > 0 ? "k btn-quiet min-h-[48px] w-full text-[15px]" : "k k--i btn-primary min-h-[52px] w-full text-[16px]"}
      >
        Смотреть операции
      </button>
      <button type="button" onClick={onUndo} className="k btn-quiet min-h-[48px] w-full text-[15px]">
        Отменить загрузку
      </button>
    </div>
  );
}
