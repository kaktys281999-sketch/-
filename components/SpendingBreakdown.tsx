"use client";

import { useState } from "react";
import { AppState } from "@/lib/types";
import { monthKeyFromISO, formatMoney } from "@/lib/format";
import { categoryBudget, categoryNotesBreakdown } from "@/lib/store";
import { categoryShort } from "@/lib/categoryStyle";

// Расходы по категориям за месяц (личное + рабочее). У каждой слово, сумма
// и полоса, закрашенная на долю лимита или всех трат. Превышен лимит, полоса красная.
function expensesByCategory(state: AppState, month: string) {
  const map = new Map<string, number>();
  for (const op of state.operations) {
    if (op.deleted) continue;
    if (monthKeyFromISO(op.date) !== month) continue;
    if (op.type !== "expense_personal" && op.type !== "expense_work") continue;
    map.set(op.category, (map.get(op.category) ?? 0) + op.amount);
  }
  const rows = Array.from(map.entries())
    .map(([category, amount]) => ({ category, amount }))
    .sort((a, b) => b.amount - a.amount);
  const total = rows.reduce((s, r) => s + r.amount, 0);
  return { rows, total };
}

export function SpendingBreakdown({
  state,
  month,
  onOpenNote,
}: {
  state: AppState;
  month: string;
  onOpenNote?: (note: string) => void;
}) {
  const { rows, total } = expensesByCategory(state, month);
  const [expanded, setExpanded] = useState<string | null>(null);

  return (
    <div className="card pb-3">
      <div className="flex items-center justify-between gap-3 px-5 pb-2 pt-4">
        <span className="zag">Расходы по категориям</span>
        {total > 0 && <span className="text-[15px] font-medium tabular-nums text-dim">{formatMoney(total)}</span>}
      </div>
      {rows.length === 0 ? (
        <p className="px-5 py-3 text-center text-sm text-dim">Расходов в этом месяце пока нет</p>
      ) : (
        <div className="space-y-2.5">
          {rows.map((r) => {
            const b = categoryBudget(state, r.category, month);
            const hasBudget = b.base > 0;
            const over = hasBudget && b.spent > b.effective;
            // ширина: к доступному лимиту (если задан) иначе доля от общих расходов
            const fill = hasBudget
              ? Math.min(100, b.effective > 0 ? (b.spent / b.effective) * 100 : 100)
              : total > 0
                ? (r.amount / total) * 100
                : 0;
            const isOpen = expanded === r.category;
            const share = Math.round(total > 0 ? (r.amount / total) * 100 : 0);
            return (
              <div key={r.category} className="px-5 py-1.5">
                <button
                  type="button"
                  onClick={() => setExpanded(isOpen ? null : r.category)}
                  className="flex w-full items-center gap-3 text-left"
                  aria-expanded={isOpen}
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="cat-text truncate text-[16px]">{categoryShort(r.category)}</span>
                      <span className="shrink-0 text-[16px] font-bold tabular-nums">{formatMoney(r.amount)}</span>
                    </span>
                    <span className={`polosa mt-1.5 ${over ? "text-neg" : ""}`}>
                      <i style={{ width: `${fill}%` }} />
                    </span>
                    <span className="mt-1.5 flex justify-between text-[13px] text-dim">
                      {hasBudget ? (
                        <>
                          <span className={b.rollover && b.carry !== 0 ? (b.carry > 0 ? "text-pos" : "text-neg") : ""}>
                            {b.rollover && b.carry !== 0
                              ? b.carry > 0
                                ? `+${formatMoney(b.carry)} перенос`
                                : `${formatMoney(b.carry)} перерасход`
                              : `лимит ${formatMoney(b.effective)}${r.amount - b.spent > 0.5 ? ", платежи отдельно" : ""}`}
                          </span>
                          <span className={over ? "font-medium text-neg" : ""}>
                            {over ? `превышен на ${formatMoney(b.spent - b.effective)}` : `осталось ${formatMoney(b.remaining)}`}
                          </span>
                        </>
                      ) : (
                        <>
                          <span>{share}% расходов</span>
                          <span>{isOpen ? "свернуть" : "по заметкам"}</span>
                        </>
                      )}
                    </span>
                  </span>
                </button>
                {isOpen && (
                  <div className="mt-2.5 space-y-2 border-t border-line pt-2.5">
                    {categoryNotesBreakdown(state, r.category, month).map((n) => {
                      const noted = n.label !== "(без заметки)";
                      return (
                        <div key={n.label} className="flex items-center justify-between gap-2 text-[14px]">
                          <button
                            type="button"
                            disabled={!noted || !onOpenNote}
                            onClick={() => noted && onOpenNote?.(n.label)}
                            className={`min-w-0 truncate text-left ${noted && onOpenNote ? "slovo" : "text-dim"}`}
                          >
                            {n.label}
                            <span className="text-dim"> · {n.count}×</span>
                          </button>
                          <span className="shrink-0 tabular-nums text-dim">{formatMoney(n.total)}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
