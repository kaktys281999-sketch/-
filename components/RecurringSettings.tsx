"use client";

import { useState } from "react";
import { useStore } from "@/lib/store";
import { OpType } from "@/lib/types";
import { TYPES, getTypeDef } from "@/lib/categories";
import { formatMoney, monthKey } from "@/lib/format";
import { Card } from "./ui";

// Типы для регулярных операций. Кредиты/займы исключаем, перевод тоже: у правила
// нет счёта-получателя, и «перевод» без него каждый месяц списывал бы деньги в
// никуда. Раньше «Перевод» здесь был, и выбор его ещё и ронял форму.
// В три колонки на телефоне полное «Личный расход» не помещается
const SHORT_TYPE_LABEL: Partial<Record<OpType, string>> = {
  expense_personal: "Личное",
  expense_work: "Рабочее",
};

const REC_TYPES = TYPES.filter(
  (t) => t.type !== "credit_loan" && t.type !== "transfer"
);

function SettingsTitle({ children }: { children: React.ReactNode }) {
  return (
    <div className="mb-1.5 label">
      {children}
    </div>
  );
}

export function RecurringSettings({ fieldCls }: { fieldCls: string }) {
  const { state, updateRecurring, deleteRecurring } = useStore();
  const [adding, setAdding] = useState(false);

  // только авто-правила (подписки управляются на своей вкладке)
  const rules = (state.recurring ?? []).filter(
    (r) => !r.deleted && r.kind !== "subscription"
  );
  const accountName = (id: string) =>
    state.accounts.find((a) => a.id === id)?.name ?? "без счёта";

  return (
    <div>
      <SettingsTitle>Регулярные операции</SettingsTitle>

      {rules.length > 0 && (
        <Card className="!p-0">
          {rules.map((r, i) => (
            <div
              key={r.id}
              className={`flex items-center gap-3 px-4 py-2.5 ${
                i > 0 ? "border-t border-line" : ""
              } ${r.active === false ? "opacity-50" : ""}`}
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-[16px] font-bold tracking-[-0.01em]">
                  {r.title || r.category}
                </div>
                <div className="truncate text-[13px] text-dim">
                  {formatMoney(r.amount)} · каждое {r.dayOfMonth} число ·{" "}
                  {accountName(r.accountId)}
                </div>
              </div>
              <input
                type="checkbox"
                checked={r.active !== false}
                onChange={(e) =>
                  updateRecurring(r.id, { active: e.target.checked })
                }
                className="k-kletka"
                aria-label="Включено"
              />
              <button
                type="button"
                onClick={() => {
                  if (confirm("Удалить регулярное правило? Уже созданные операции останутся.")) {
                    deleteRecurring(r.id);
                  }
                }}
                aria-label="Удалить"
                className="shrink-0 text-dim"
              >
                ×
              </button>
            </div>
          ))}
        </Card>
      )}

      {adding ? (
        <RecurringForm
          fieldCls={fieldCls}
          onClose={() => setAdding(false)}
        />
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="k btn-tint mt-2 w-full text-[15px]"
        >
          + Добавить регулярную операцию
        </button>
      )}

      <p className="mt-1.5 text-[13px] text-dim">
        Создаётся автоматически каждый месяц в указанное число (начиная с текущего
        месяца).
      </p>
    </div>
  );
}

function RecurringForm({
  fieldCls,
  onClose,
}: {
  fieldCls: string;
  onClose: () => void;
}) {
  const { state, addRecurring } = useStore();
  const defaultAccount =
    (state.primaryAccountId &&
    state.accounts.some((a) => a.id === state.primaryAccountId)
      ? state.primaryAccountId
      : state.accounts[0]?.id) ?? "";

  const [type, setType] = useState<OpType>("expense_personal");
  const [category, setCategory] = useState(
    getTypeDef("expense_personal").categories[0].name
  );
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const [day, setDay] = useState("1");
  const [accountId, setAccountId] = useState(defaultAccount);
  const [error, setError] = useState("");

  const typeDef = getTypeDef(type);
  const num = (s: string) => Math.abs(Number(s.replace(/\s/g, "").replace(",", ".")));

  function changeType(t: OpType) {
    setType(t);
    setCategory(getTypeDef(t).categories[0]?.name ?? "");
  }

  function submit() {
    const sum = num(amount);
    const d = Math.round(num(day));
    if (!sum) return setError("Введите сумму");
    if (!d || d < 1 || d > 31) return setError("Число месяца от 1 до 31");
    addRecurring({
      title: title.trim() || category,
      type,
      category,
      amount: sum,
      accountId,
      dayOfMonth: d,
      startMonth: monthKey(new Date()),
      note: "",
      kind: "auto",
      active: true,
    });
    onClose();
  }

  const chip = (active: boolean) =>
    `px-3 py-1.5 text-[13px] font-medium transition ${
      active
        ? "k on chip"
        : "k chip"
    }`;

  return (
    <Card className="mt-2">
      <div className="space-y-3">
        <div className="grid grid-cols-3 gap-2">
          {REC_TYPES.map((t) => (
            <button
              key={t.type}
              type="button"
              onClick={() => changeType(t.type)}
              className={`px-2 py-2 text-[13px] font-medium ${
                type === t.type
                  ? "k on chip"
                  : "k chip"
              }`}
            >
              {SHORT_TYPE_LABEL[t.type] ?? t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-2">
          {typeDef.categories.map((c) => (
            <button
              key={c.name}
              type="button"
              onClick={() => setCategory(c.name)}
              className={chip(category === c.name)}
            >
              {c.name}
            </button>
          ))}
        </div>

        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Название (необязательно)"
          className={fieldCls}
        />

        <div className="flex gap-3">
          <div className="flex-1">
            <label className="mb-1 block text-sm text-ink-2">
              Сумма, ₽
            </label>
            <input
              type="number"
              inputMode="decimal"
              min="0"
              value={amount}
              onChange={(e) => {
                if (error) setError("");
                setAmount(e.target.value);
              }}
              onWheel={(e) => e.currentTarget.blur()}
              placeholder="0"
              className={fieldCls}
            />
          </div>
          <div className="flex-1">
            <label className="mb-1 block text-sm text-ink-2">
              Число месяца
            </label>
            <input
              type="number"
              inputMode="numeric"
              min="1"
              max="31"
              value={day}
              onChange={(e) => {
                if (error) setError("");
                setDay(e.target.value);
              }}
              onWheel={(e) => e.currentTarget.blur()}
              className={fieldCls}
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {state.accounts.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setAccountId(a.id)}
              className={chip(accountId === a.id)}
            >
              {a.name}
            </button>
          ))}
        </div>

        {error && (
          <p className="text-error text-[13px] font-medium">
            {error}
          </p>
        )}

        <div className="flex gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="k btn-quiet flex-1 text-[15px]"
          >
            Отмена
          </button>
          <button
            type="button"
            onClick={submit}
            className="k k--i btn-primary flex-[2] text-[15px]"
          >
            Добавить
          </button>
        </div>
      </div>
    </Card>
  );
}
