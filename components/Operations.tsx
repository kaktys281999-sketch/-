"use client";

import { useEffect, useMemo, useState } from "react";
import { useStore, operationDelta } from "@/lib/store";
import { UndoToast } from "./Toast";
import { Operation } from "@/lib/types";
import {
  formatMoney,
  formatDateLong,
  monthKeyFromISO,
  monthLabel,
} from "@/lib/format";
import { Card, Money, SearchField } from "./ui";
import { OperationForm } from "./OperationForm";
import { categoryStyle, categoryShort } from "@/lib/categoryStyle";
import { lastImport } from "@/lib/statement/apply";
import { AppState } from "@/lib/types";

export function Operations({
  month,
  search,
  onOpenStatement,
}: {
  month: string;
  onOpenStatement?: () => void;
  // внешний запрос поиска (например, из «Куда уходят деньги») с seq для повторов
  search?: { q: string; seq: number };
}) {
  const { state, updateOperation, deleteOperation, restoreOperation } =
    useStore();
  const [filter, setFilter] = useState<string>("");
  const [typeFilter, setTypeFilter] = useState<
    "all" | "income" | "expense" | "transfer"
  >("all");
  const [query, setQuery] = useState<string>("");
  const [editing, setEditing] = useState<Operation | null>(null);
  // id недавно удалённой операции — для снэкбара «Отменить»
  const [undoId, setUndoId] = useState<string | null>(null);

  // Подхватываем внешний запрос поиска (seq меняется даже при том же тексте)
  useEffect(() => {
    if (search) {
      setQuery(search.q);
      setFilter("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search?.seq]);

  // автоскрытие снэкбара через 6 секунд
  useEffect(() => {
    if (!undoId) return;
    const t = setTimeout(() => setUndoId(null), 6000);
    return () => clearTimeout(t);
  }, [undoId]);

  function handleDelete(id: string) {
    deleteOperation(id);
    setEditing(null);
    setUndoId(id);
  }

  const q = query.trim().toLowerCase();

  // Операции месяца (без учёта фильтра) — для расчёта доступных категорий
  const monthAll = useMemo(
    () =>
      state.operations.filter(
        (o) => !o.deleted && monthKeyFromISO(o.date) === month
      ),
    [state.operations, month]
  );

  // При поиске ищем по всем месяцам, иначе — только текущий
  const baseOps = useMemo(
    () => (q ? state.operations.filter((o) => !o.deleted) : monthAll),
    [q, state.operations, monthAll]
  );

  // Категории, которые реально встречаются (для чипов)
  const presentCategories = useMemo(() => {
    const seen = new Set<string>();
    const order: string[] = [];
    for (const o of baseOps) {
      if (o.type === "transfer" || !o.category) continue;
      if (!seen.has(o.category)) {
        seen.add(o.category);
        order.push(o.category);
      }
    }
    return order;
  }, [baseOps]);

  const monthOps = useMemo(() => {
    const accName = (id: string) =>
      state.accounts.find((a) => a.id === id)?.name.toLowerCase() ?? "";
    const qNum = q.replace(/\s/g, "");
    const isNum = /^\d+$/.test(qNum);
    const typeOk = (o: Operation) =>
      typeFilter === "all" ||
      (typeFilter === "income" && o.type === "income") ||
      (typeFilter === "expense" &&
        (o.type === "expense_personal" || o.type === "expense_work")) ||
      (typeFilter === "transfer" && o.type === "transfer");
    return baseOps
      .filter(typeOk)
      .filter((o) => (filter ? o.category === filter : true))
      .filter((o) => {
        if (!q) return true;
        return (
          o.category.toLowerCase().includes(q) ||
          (o.note ?? "").toLowerCase().includes(q) ||
          accName(o.accountId).includes(q) ||
          (o.type === "transfer" && accName(o.toAccountId ?? "").includes(q)) ||
          (o.type === "transfer" && "перевод".includes(q)) ||
          (isNum && String(Math.round(o.amount)).startsWith(qNum))
        );
      })
      // внутри дня по времени из выписки, записи без времени идут после
      .sort((a, b) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : (b.time ?? "").localeCompare(a.time ?? "")));
  }, [baseOps, filter, typeFilter, q, state.accounts]);

  // Группировка по дням
  const byDay = useMemo(() => {
    const map = new Map<string, Operation[]>();
    for (const op of monthOps) {
      const arr = map.get(op.date) ?? [];
      arr.push(op);
      map.set(op.date, arr);
    }
    return Array.from(map.entries());
  }, [monthOps]);

  const accountName = (id: string) =>
    state.accounts.find((a) => a.id === id)?.name ?? "без счёта";

  // Итог расходов за день
  const dayExpense = (ops: Operation[]) =>
    ops
      .filter((o) => o.type === "expense_personal" || o.type === "expense_work")
      .reduce((sum, o) => sum + o.amount, 0);

  if (editing) {
    return (
      <div className="space-y-3">
        <h2 className="px-1 text-xl font-bold tracking-tight">
          Редактировать операцию
        </h2>
        <Card>
          <OperationForm
            key={editing.id}
            initial={editing}
            submitLabel="Сохранить"
            onCancel={() => setEditing(null)}
            onSubmit={(op) => {
              updateOperation(editing.id, op);
              setEditing(null);
            }}
          />
        </Card>
        <Card className="!p-0">
          <button
            type="button"
            onClick={() => handleDelete(editing.id)}
            className="text-error w-full min-h-[52px] rounded-block text-center text-[16px] font-semibold active:bg-bg"
          >
            Удалить операцию
          </button>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Поиск */}
      <SearchField
        value={query}
        onChange={setQuery}
        placeholder="Категория, заметка, сумма…"
      />

      {!q && onOpenStatement && <StatementRow state={state} onOpen={onOpenStatement} />}

      {q &&
        (() => {
          const spent = monthOps
            .filter((o) => o.type === "expense_personal" || o.type === "expense_work")
            .reduce((s, o) => s + o.amount, 0);
          const income = monthOps
            .filter((o) => o.type === "income")
            .reduce((s, o) => s + o.amount, 0);
          return (
            <div className="px-1 text-[13px] text-dim">
              По всем месяцам, найдено {monthOps.length}
              {spent > 0 && (
                <>
                  {" · расход "}
                  <span className="font-medium tabular-nums text-ink">
                    {formatMoney(spent)}
                  </span>
                </>
              )}
              {income > 0 && (
                <>
                  {" · доход "}
                  <span className="font-medium tabular-nums text-accent-text">
                    {formatMoney(income)}
                  </span>
                </>
              )}
            </div>
          );
        })()}

      {/* Фильтр по типу */}
      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <Chip active={typeFilter === "all"} onClick={() => { setTypeFilter("all"); setFilter(""); }}>
          Все
        </Chip>
        <Chip active={typeFilter === "income"} onClick={() => { setTypeFilter("income"); setFilter(""); }}>
          Доходы
        </Chip>
        <Chip active={typeFilter === "expense"} onClick={() => { setTypeFilter("expense"); setFilter(""); }}>
          Расходы
        </Chip>
        <Chip active={typeFilter === "transfer"} onClick={() => { setTypeFilter("transfer"); setFilter(""); }}>
          Переводы
        </Chip>
      </div>

      {/* Чипы-фильтры по категориям */}
      {typeFilter !== "transfer" && presentCategories.length > 0 && (
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <Chip active={filter === ""} onClick={() => setFilter("")}>
            Все
          </Chip>
          {presentCategories.map((c) => (
            <Chip key={c} active={filter === c} onClick={() => setFilter(c)}>
              <span aria-hidden>{categoryStyle(c).emoji}</span> {categoryShort(c)}
            </Chip>
          ))}
        </div>
      )}

      {byDay.length === 0 && (
        <Card>
          <p className="py-8 text-center text-[15px] text-dim">
            {q ? "Ничего не найдено" : "Операций за этот месяц нет"}
          </p>
        </Card>
      )}

      <div className="md:columns-2 md:gap-4">
      {byDay.map(([date, ops]) => {
        const expense = dayExpense(ops);
        return (
          <div key={date} className="mb-3 break-inside-avoid md:mb-4">
            <div className="mb-1.5 flex items-center justify-between px-1">
              <span className="label">
                {formatDateLong(date)}
              </span>
              {expense > 0 && (
                <span className="text-[13px] tabular-nums text-dim">
                  −{formatMoney(expense)}
                </span>
              )}
            </div>
            <Card className="!px-0 !py-1.5">
              {ops.map((op) => (
                <button
                  key={op.id}
                  type="button"
                  onClick={() => setEditing(op)}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-left active:bg-inset"
                  style={{ ["--cat" as string]: categoryStyle(op.category, op.type).color }}
                >
                  <span aria-hidden className="cat-tile h-10 w-10 shrink-0 text-[19px]">
                    {categoryStyle(op.category, op.type).emoji}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-medium">
                      {op.type === "transfer" ? "Перевод" : op.note || categoryShort(op.category)}
                    </div>
                    <div className="truncate text-[13px] text-dim">
                      {op.type === "transfer" ? (
                        <>
                          {accountName(op.accountId)} → {accountName(op.toAccountId ?? "")}
                          {op.note ? ` · ${op.note}` : ""}
                        </>
                      ) : (
                        <>
                          <span className="cat-text font-medium">{categoryShort(op.category)}</span>
                          {" · "}
                          {accountName(op.accountId)}
                        </>
                      )}
                    </div>
                  </div>
                  {op.type === "transfer" ? (
                    <span className="shrink-0 text-[15px] font-semibold tabular-nums text-dim">
                      {formatMoney(op.amount)}
                    </span>
                  ) : (
                    <Money
                      value={operationDelta(op)}
                      showPlus
                      colorPositive
                      colorNegative={false}
                      className="shrink-0 text-[15px] font-semibold tabular-nums"
                    />
                  )}
                </button>
              ))}
            </Card>
          </div>
        );
      })}
      </div>

      {undoId && (
        <UndoToast
          message="Операция удалена"
          onAction={() => {
            restoreOperation(undoId);
            setUndoId(null);
          }}
          onClose={() => setUndoId(null)}
        />
      )}
    </div>
  );
}

// Вход в загрузку выписки: строка с эмодзи, как операции ниже
function StatementRow({ state, onOpen }: { state: AppState; onOpen: () => void }) {
  const last = lastImport(state);
  return (
    <button type="button" onClick={onOpen} className="card flex w-full items-center gap-3 px-4 py-2.5 text-left">
      <span aria-hidden className="cat-tile h-10 w-10 shrink-0 text-[19px]" style={{ ["--cat" as string]: "#5B8CFF" }}>
        🧾
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium">Загрузить выписки банков</span>
        <span className="block truncate text-[13px] text-dim">
          {last ? `загружено по ${formatDateLong(last.to)}` : "траты разложатся сами"}
        </span>
      </span>
      <span aria-hidden className="shrink-0 text-dim">
        ›
      </span>
    </button>
  );
}

function Chip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`shrink-0 whitespace-nowrap px-3.5 py-1.5 text-[14px] font-medium ${
        active
          ? "chip-on"
          : "chip"
      }`}
    >
      {children}
    </button>
  );
}
