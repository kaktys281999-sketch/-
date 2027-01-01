"use client";

import { useState } from "react";
import { AppState } from "@/lib/types";
import { TYPES } from "@/lib/categories";
import { categoryShort } from "@/lib/categoryStyle";
import { addDaysISO, formatDateShort } from "@/lib/format";
import { uid } from "@/lib/store";
import { activeCredits, activeSubscriptions, creditInstallments, debtOutstanding } from "@/lib/calc";
import { debtPerson, NewCredit, Target } from "@/lib/statement/plan";
import { MoveKind } from "@/lib/statement/places";
import { DEBT_TEXT, sameTarget, targetLook } from "./parts";

// О чём спрашиваем: место или человек, направление и размах
export interface Ask {
  label: string; // как показать
  note: string; // что записать в заметку
  kind: MoveKind;
  income: boolean;
  accountId: string;
  count: number;
  kop: number; // сумма всех строк без знака
  first: string;
  suggested?: Target; // что предложило приложение
}

// «Кирилл С.» в долгах просто «Кирилл»
const firstName = (label: string) => label.replace(/ \p{Lu}\.$/u, "");

// Люди с открытыми долгами в нужную сторону
function openPeople(state: AppState, direction: "owed_to_me" | "i_owe"): string[] {
  const names = new Set<string>();
  for (const d of state.debts ?? []) {
    if (!d.deleted && d.direction === direction && debtOutstanding(d) > 0.005 && d.person.trim()) names.add(d.person.trim());
  }
  return [...names];
}

export function TargetPicker({
  state,
  ask,
  value,
  credits,
  lent,
  onPick,
  onCredit,
}: {
  state: AppState;
  ask: Ask;
  value: Target | null;
  credits: NewCredit[];
  // кому решили записать новый долг в этой же загрузке
  lent: { lend: string[]; borrow: string[] };
  onPick: (t: Target) => void;
  onCredit: (draft: NewCredit) => void;
}) {
  const { income } = ask;
  const isCredit = ask.kind === "credit";
  const isPerson = ask.kind === "person";
  const types = TYPES.filter((t) => (income ? t.type === "income" : t.type === "expense_personal" || t.type === "expense_work"));
  const others = state.accounts.filter((a) => a.id !== ask.accountId);
  const subs = income ? [] : activeSubscriptions(state);
  const known = debtPerson(state, { kind: "person", place: "", label: ask.label });
  const person = known ?? firstName(ask.label);
  const [form, setForm] = useState(false);

  const chip = (t: Target, text: string, key: string) => {
    const on = sameTarget(value, t);
    return (
      <button
        key={key}
        type="button"
        onClick={() => onPick(t)}
        aria-pressed={on}
        className={`min-h-[40px] max-w-full truncate px-3.5 text-[14px] font-medium ${on ? "k on chip" : "k chip"}`}
      >
        {text}
      </button>
    );
  };

  // Долги. Возврат предлагаем тем, у кого долг открыт, своего человека первым
  const back = income ? "back" : "repay";
  const people = [...openPeople(state, income ? "owed_to_me" : "i_owe"), ...(income ? lent.lend : lent.borrow)];
  const returning = [...new Set(people)].sort((a, b) => Number(b === person) - Number(a === person));
  // предложенный возврат («Вернул долг, Мама») всегда первым и на виду
  const hinted = ask.suggested?.kind === "debt" && ask.suggested.act === back ? ask.suggested.person : null;
  const debtChips = [
    ...(isPerson && hinted && hinted !== person
      ? [chip({ kind: "debt", act: back, person: hinted }, `${DEBT_TEXT[back]}, ${hinted}`, "hinted")]
      : []),
    ...(isPerson && returning.length && !returning.includes(person) ? [] : returning.slice(0, isPerson ? 1 : 4)).map((p) =>
      chip({ kind: "debt", act: back, person: p }, `${DEBT_TEXT[back]}, ${p}`, `back-${p}`)
    ),
    chip({ kind: "debt", act: income ? "borrow" : "lend", person }, income ? "Занял" : "Дал в долг", "debt-new"),
  ];
  const moreDebt = isPerson
    ? returning
        .filter((p) => p !== person && p !== hinted)
        .slice(0, 4)
        .map((p) => chip({ kind: "debt", act: back, person: p }, `${DEBT_TEXT[back]}, ${p}`, `more-${p}`))
    : [];

  const creditChips = income
    ? [chip({ kind: "op", type: "credit_loan", category: "Получен кредит", note: "" }, "Получен кредит", "loan-in")]
    : [
        ...activeCredits(state)
          .filter((c) => creditInstallments(c).paidCount < c.count)
          .map((c) => chip({ kind: "credit", creditId: c.id }, c.name, c.id)),
        ...credits.map((c) => chip({ kind: "credit", creditId: c.id }, c.name, c.id)),
        <button
          key="new-credit"
          type="button"
          onClick={() => setForm((v) => !v)}
          aria-expanded={form}
          className="k btn-tint min-h-[40px] px-3.5 text-[14px]"
        >
          Новый кредит
        </button>,
      ];

  const categories = types.flatMap((t) =>
    t.categories.map((c) =>
      chip({ kind: "op", type: t.type as "income", category: c.name, note: ask.note }, categoryShort(c.name), c.name)
    )
  );

  // Обычное на виду, редкое по нажатию: все варианты разом занимали весь экран
  const rare =
    value !== null &&
    (value.kind === "transfer" || value.kind === "skip" || value.kind === "sub" || (value.kind === "credit" && !isCredit) || (value.kind === "debt" && !isPerson));
  const [more, setMore] = useState(rare);
  const row = "flex flex-wrap gap-2";
  return (
    <div className="space-y-2.5">
      {isPerson && <div className={row}>{debtChips}</div>}
      <div className={row}>
        {isCredit ? creditChips : categories}
        {!more && (
          <button type="button" onClick={() => setMore(true)} className="btn-ghost !min-h-[40px] px-3 text-[14px]">
            Другое
          </button>
        )}
      </div>
      {form && (
        <CreditForm
          ask={ask}
          state={state}
          accountName={state.accounts.find((a) => a.id === ask.accountId)?.name ?? ""}
          onSave={(d) => {
            setForm(false);
            onCredit(d);
          }}
        />
      )}
      {more && (
        <>
          {isCredit && <div className={row}>{categories}</div>}
          <div className={row}>
            {isPerson ? moreDebt : debtChips}
            {!isCredit && creditChips}
            {chip({ kind: "skip" }, "Не учитывать", "skip")}
          </div>
          {!income && subs.length > 0 && (
            <>
              <div className="text-[12px] text-dim">Подписка или аренда</div>
              <div className={row}>
                {subs.map((r) => chip({ kind: "sub", ruleId: r.id }, r.title || r.category, `sub-${r.id}`))}
              </div>
            </>
          )}
          <div className="text-[12px] text-dim">{income ? "Перевод со своего счёта" : "Перевод на свой счёт"}</div>
          <div className={row}>{others.map((a) => chip({ kind: "transfer", otherId: a.id, note: "" }, a.name, a.id))}</div>
        </>
      )}
    </div>
  );
}

// Кредит, которого в приложении ещё нет: платёж и день известны из выписки,
// спросить надо только, сколько осталось
function CreditForm({ ask, state, accountName, onSave }: { ask: Ask; state: AppState; accountName: string; onSave: (d: NewCredit) => void }) {
  const [name, setName] = useState(accountName ? `Кредит, ${accountName}` : "Кредит");
  const [payment, setPayment] = useState(String(Math.round(ask.kop / ask.count) / 100).replace(".", ","));
  const [left, setLeft] = useState("");
  const [error, setError] = useState("");
  const num = (s: string) => Math.abs(Number(s.replace(/\s/g, "").replace(",", ".")));
  function save() {
    const sum = num(payment);
    const more = Math.round(num(left));
    if (!sum) return setError("Введите размер платежа");
    if (!left.trim() || Number.isNaN(more) || more > 600) return setError("Введите, сколько платежей осталось");
    onSave({
      id: uid(),
      name: name.trim() || "Кредит",
      payment: Math.round(sum * 100) / 100,
      count: ask.count + more,
      first: ask.first,
      accountId: ask.accountId,
      ...loanBefore(state, ask.first),
    });
  }
  const field = "field mt-1 min-h-[44px] w-full !bg-[var(--fin-card)] px-3 text-[16px]";
  return (
    <div className="space-y-2.5 border-t border-line pt-3">
      <label className="block text-[13px] text-dim">
        Название
        <input value={name} onChange={(e) => setName(e.target.value)} className={field} />
      </label>
      <div className="grid grid-cols-2 gap-2.5">
        <label className="block text-[13px] text-dim">
          Платёж в месяц
          <input value={payment} onChange={(e) => setPayment(e.target.value)} inputMode="decimal" className={field} />
        </label>
        <label className="block text-[13px] text-dim">
          Осталось платежей
          <input value={left} onChange={(e) => setLeft(e.target.value)} inputMode="numeric" placeholder="10" className={field} />
        </label>
      </div>
      <p className="text-[12px] leading-snug text-dim">
        {ask.count > 1 ? `Платежи из выписки, ${ask.count}, лягут в этот кредит` : "Платёж из выписки ляжет в этот кредит"}, первый
        был {formatDateShort(ask.first)}
      </p>
      {error && (
        <p role="alert" className="text-[13px] text-neg">
          {error}
        </p>
      )}
      <button type="button" onClick={save} className="k k--i btn-primary min-h-[44px] w-full text-[15px]">
        Завести кредит
      </button>
    </div>
  );
}

// Сколько дали на руки. Деньги пришли не раньше чем за полтора месяца до первого
// платежа, и такой приход один, значит, это он. Иначе переплату не посчитать
function loanBefore(state: AppState, first: string): { received?: number } {
  const given = state.operations.filter(
    (o) => !o.deleted && o.type === "credit_loan" && o.category === "Получен кредит" && o.date <= first && o.date >= addDaysISO(first, -45)
  );
  return given.length === 1 ? { received: given[0].amount } : {};
}
