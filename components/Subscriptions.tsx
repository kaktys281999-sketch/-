"use client";

import { useMemo, useState } from "react";
import {
  useStore,
  subscriptionStatuses,
  subscriptionRules,
  isSubscriptionPaid,
  paymentCalendar,
} from "@/lib/store";
import { OpType, RecurringRule } from "@/lib/types";
import { TYPES, getTypeDef } from "@/lib/categories";
import {
  formatMoney,
  formatDateShort,
  monthKey,
  monthKeyFromISO,
  monthLabel,
  plural,
  shiftMonth,
  todayISO,
} from "@/lib/format";
import { MonthlyPayment, monthlyPayments, usualSpending, UsualSpend } from "@/lib/monthly";
import { categoryShort } from "@/lib/categoryStyle";
import { Changes } from "./Changes";
import { Card, NumberInput } from "./ui";
import { RecurringSettings } from "./RecurringSettings";

// Категории-расходы (личное + рабочее) и их тип
const EXPENSE_CATS: { name: string; type: OpType }[] = TYPES.filter(
  (t) => t.type === "expense_personal" || t.type === "expense_work"
).flatMap((t) => t.categories.map((c) => ({ name: c.name, type: t.type })));

function typeForCategory(cat: string): OpType {
  return EXPENSE_CATS.find((c) => c.name === cat)?.type ?? "expense_personal";
}

type SubItem = {
  rule: RecurringRule;
  active: boolean;
  paid: boolean;
  due: boolean;
  upcoming: boolean;
};

// Вкладка «Каждый месяц»: всё, что придётся заплатить, и сколько обычно уходит на
// остальное. Раньше это были «Подписки», а кредиты и аренду приходилось держать в голове
export function Subscriptions({ onOpenCredits }: { onOpenCredits?: () => void }) {
  const { state } = useStore();
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [mode, setMode] = useState<"subscriptions" | "recurring">(
    "subscriptions"
  );

  const month = monthKey(new Date());
  const today = todayISO();

  const statuses = useMemo(
    () => subscriptionStatuses(state, month, today),
    [state, month, today]
  );

  // Открыть можно любую подписку, в т.ч. выключенную (чтобы снова включить)
  const openRule = openId
    ? subscriptionRules(state).find((r) => r.id === openId) ?? null
    : null;

  const accountName = (id: string) =>
    state.accounts.find((a) => a.id === id)?.name ?? "без счёта";

  if (adding) {
    return <SubForm onClose={() => setAdding(false)} />;
  }
  if (openRule) {
    return <SubDetail rule={openRule} onClose={() => setOpenId(null)} />;
  }

  // Список всех подписок (включая выключенные — они показываются приглушённо).
  // Статус оплаты берём из активных, для выключенных считаем напрямую.
  const statusById = new Map(statuses.map((s) => [s.rule.id, s]));
  const items: SubItem[] = subscriptionRules(state).map((r) => {
    const st = statusById.get(r.id);
    return {
      rule: r,
      active: r.active !== false,
      paid: st ? st.paid : isSubscriptionPaid(state, r.id, month),
      due: st ? st.due : false,
      upcoming: st ? st.upcoming : false,
    };
  });
  const order = (s: SubItem) =>
    !s.active ? 3 : s.due ? 0 : s.upcoming ? 1 : 2;
  const sorted = items.sort(
    (a, b) =>
      order(a) - order(b) || a.rule.dayOfMonth - b.rule.dayOfMonth
  );

  const fieldCls =
    "field w-full min-h-[44px] px-3.5 py-2.5";

  return (
    <div className="space-y-4">
      {mode === "recurring" && (
        <button type="button" onClick={() => setMode("subscriptions")} className="slovo text-[15px]">
          ‹ Назад
        </button>
      )}

      {mode === "recurring" ? (
        <RecurringSettings fieldCls={fieldCls} />
      ) : (
        <SubsContent
          items={sorted}
          month={month}
          today={today}
          accountName={accountName}
          onAdd={() => setAdding(true)}
          onOpen={(id) => setOpenId(id)}
          onOpenCredits={onOpenCredits}
          onAuto={() => setMode("recurring")}
        />
      )}
    </div>
  );
}

function SubsContent({
  items,
  month,
  today,
  accountName,
  onAdd,
  onOpen,
  onOpenCredits,
  onAuto,
}: {
  items: SubItem[];
  month: string;
  today: string;
  accountName: (id: string) => string;
  onAdd: () => void;
  onOpen: (id: string) => void;
  onOpenCredits?: () => void;
  onAuto: () => void;
}) {
  const { state } = useStore();
  const payments = useMemo(() => monthlyPayments(state, month), [state, month]);
  const usual = useMemo(() => usualSpending(state, month), [state, month]);
  const sum = (list: { amount: number }[]) => list.reduce((s, x) => s + x.amount, 0);
  const credits = payments.filter((p) => p.kind === "credit");
  const total = sum(payments);
  // неоплаченное сверху, дальше по дням месяца
  const rows = [
    ...items.map((s) => ({ key: s.rule.id, day: s.rule.dayOfMonth, rank: !s.active ? 2 : s.paid ? 1 : 0, sub: s, credit: undefined })),
    ...credits.map((c) => ({ key: c.key, day: c.day, rank: c.paid ? 1 : 0, sub: undefined, credit: c })),
  ].sort((a, b) => a.rank - b.rank || a.day - b.day);
  const left = paymentCalendar(state, month, today).filter((i) => !i.paid && !i.manualAmount && i.kind !== "debt");
  return (
    <div className="space-y-4">
      <div className="card pb-4 pt-4">
        <div className="px-5 text-[13px] text-dim">Платежи каждый месяц</div>
        <div className="num mt-2 px-5 text-[clamp(34px,11vw,60px)] leading-[0.85]">{formatMoney(total)}</div>
        <div className="mt-3 px-5 text-[14px] leading-snug text-dim">
          {left.length
            ? `В ${IN_MONTH[Number(month.slice(5)) - 1]} осталось ${formatMoney(sum(left))}, ${left.length} ${plural(left.length, ["платёж", "платежа", "платежей"])}`
            : `За ${monthLabel(month).split(" ")[0].toLowerCase()} всё оплачено`}
        </div>
      </div>

      <Changes state={state} title="Нашёл в выписках" />

      {/* Платежи */}
      <div className="card pb-2">
        <div className="flex items-center justify-between gap-3 px-5 pb-2 pt-4">
          <span className="zag">Платежи</span>
          <button type="button" onClick={onAdd} className="slovo text-[14px]">
            Добавить
          </button>
        </div>
        {items.length + credits.length === 0 && (
          <p className="px-5 py-6 text-center text-[15px] text-dim">Добавьте аренду, связь, подписки, всё, что платите каждый месяц</p>
        )}
        {rows.map((r) => {
          if (r.credit) return <CreditRow key={r.key} c={r.credit} onOpen={onOpenCredits} />;
          const s = r.sub!;
          return (
            <div key={r.key} className={`flex items-center gap-3 px-5 py-2.5 ${s.active ? "" : "opacity-50"}`}>
              <button type="button" onClick={() => onOpen(s.rule.id)} className="min-w-0 flex-1 text-left">
                <span className="block truncate text-[16px] font-bold tracking-[-0.01em]">{s.rule.title || s.rule.category}</span>
                <span className="block truncate text-[13px] text-dim">
                  {formatMoney(s.rule.amount)}, {s.rule.dayOfMonth} числа, {accountName(s.rule.accountId)}
                </span>
              </button>
              {!s.active ? (
                <span className="shrink-0 text-[13px] text-dim">выключена</span>
              ) : s.paid ? (
                <span className="badge badge-pos shrink-0">оплачено</span>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpen(s.rule.id)}
                  className={`min-h-[36px] shrink-0 px-3.5 text-[14px] ${s.due ? "k btn-tint" : "btn-ghost"}`}
                >
                  Оплатить
                </button>
              )}
            </div>
          );
        })}
        <div className="px-5 pb-2 pt-2.5">
          <button type="button" onClick={onAuto} className="slovo text-[14px]">
            Что записывается само
          </button>
        </div>
      </div>

      {usual.length > 0 && <Usual list={usual} payments={total} />}
    </div>
  );
}

const IN_MONTH = ["январе", "феврале", "марте", "апреле", "мае", "июне", "июле", "августе", "сентябре", "октябре", "ноябре", "декабре"];

function CreditRow({ c, onOpen }: { c: MonthlyPayment; onOpen?: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex w-full items-center gap-3 px-5 py-2.5 text-left active:bg-inset">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[16px] font-bold tracking-[-0.01em]">{c.title}</span>
        <span className="block truncate text-[13px] text-dim">
          {formatMoney(c.amount)}, {c.day} числа, ещё {c.left} {plural(c.left ?? 0, ["платёж", "платежа", "платежей"])}
        </span>
      </span>
      {c.paid ? <span className="badge badge-pos shrink-0">оплачено</span> : <span className="shrink-0 text-[13px] text-dim">кредит</span>}
    </button>
  );
}

// Еда, транспорт и прочее: сколько уходит обычно и сколько на это отвести. Отведённое это
// месячный лимит категории, «Сводка» показывает, сколько от него осталось
function Usual({ list, payments }: { list: UsualSpend[]; payments: number }) {
  const { state, setBudget } = useStore();
  const limit = (c: string) => state.budgets?.[c] ?? 0;
  const empty = list.filter((u) => !limit(u.category));
  const total = list.reduce((s, u) => s + (limit(u.category) || u.amount), 0);
  // до пятисот вверх: план не должен ломаться от одной лишней покупки
  const round = (x: number) => Math.ceil(x / 500) * 500;
  return (
    <div className="card pb-4">
      <div className="px-5 pb-1 pt-4">
        <span className="zag">Обычные траты</span>
        <p className="mt-1 text-[13px] leading-snug text-dim">В среднем за три последних месяца. Справа, сколько отвести на месяц</p>
      </div>
      {list.map((u) => (
        <label key={u.category} className="flex items-center gap-3 px-5 py-2">
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[16px] font-bold tracking-[-0.01em]">{categoryShort(u.category)}</span>
            <span className="block text-[13px] text-dim">обычно {formatMoney(u.amount)}</span>
          </span>
          <NumberInput
            value={limit(u.category)}
            onCommit={(n) => setBudget(u.category, Math.max(0, n))}
            blankZero
            className="field min-h-[40px] w-[104px] px-2.5 text-right text-[16px]"
          />
        </label>
      ))}
      {empty.length > 0 && (
        <div className="px-5 pt-3">
          <button
            type="button"
            onClick={() => empty.forEach((u) => setBudget(u.category, round(u.amount)))}
            className="k btn-tint min-h-[44px] w-full text-[15px]"
          >
            Взять обычные за план
          </button>
        </div>
      )}
      <div className="mx-5 mt-4 flex items-baseline justify-between gap-3 border-t border-line pt-3">
        <span className="text-[15px] font-semibold">Всего на месяц</span>
        <span className="tnum text-[20px] font-extrabold tracking-[-0.02em]">{formatMoney(total + payments)}</span>
      </div>
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <div className="mb-1.5 label">
      {children}
    </div>
  );
}

// ===== Форма добавления подписки =====

function SubForm({ onClose }: { onClose: () => void }) {
  const { state, addRecurring } = useStore();
  const defaultAccount =
    (state.primaryAccountId &&
    state.accounts.some((a) => a.id === state.primaryAccountId)
      ? state.primaryAccountId
      : state.accounts[0]?.id) ?? "";

  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("Мобильный / подписки");
  const [amount, setAmount] = useState("");
  const [day, setDay] = useState("1");
  const [accountId, setAccountId] = useState(defaultAccount);
  const [error, setError] = useState("");
  // null — решает автоматика (нашли ли похожую трату в этом месяце)
  const [paidOverride, setPaidOverride] = useState<boolean | null>(null);

  const fieldCls =
    "field w-full min-h-[44px] px-3.5 py-2.5";
  const labelCls =
    "block label mb-2";
  const num = (s: string) => Math.abs(Number(s.replace(/\s/g, "").replace(",", ".")));

  // Подписка, заведённая после своего числа, сразу считалась просроченной за
  // текущий месяц, хотя обычно за него уже заплачено обычной тратой. Нажатие
  // «Оплатить» записывало вторую такую же. Поэтому спрашиваем, а если в этом
  // месяце уже есть похожая трата, по умолчанию начинаем со следующего месяца.
  const today = todayISO();
  const thisMonth = monthKeyFromISO(today);
  const dayNum = Math.round(num(day));
  const alreadyDue = dayNum >= 1 && dayNum <= Number(today.slice(8, 10));
  const titleKey = title.trim().toLowerCase();
  const similarThisMonth = state.operations.some(
    (o) =>
      !o.deleted &&
      (o.type === "expense_personal" || o.type === "expense_work") &&
      monthKeyFromISO(o.date) === thisMonth &&
      o.category === category &&
      ((titleKey !== "" && (o.note || "").trim().toLowerCase() === titleKey) ||
        (num(amount) > 0 && o.amount === num(amount)))
  );
  const paidThisMonth = alreadyDue && (paidOverride ?? similarThisMonth);

  function submit() {
    const sum = num(amount);
    const d = Math.round(num(day));
    if (!sum) return setError("Введите сумму");
    if (!d || d < 1 || d > 31) return setError("Число месяца от 1 до 31");
    addRecurring({
      title: title.trim() || category,
      type: typeForCategory(category),
      category,
      amount: sum,
      accountId,
      dayOfMonth: d,
      startMonth: paidThisMonth ? shiftMonth(thisMonth, 1) : thisMonth,
      note: title.trim(),
      kind: "subscription",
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
    <div className="space-y-3">
      <h2 className="zag">Новый ежемесячный платёж</h2>
      <Card>
        <div className="space-y-4">
          <div>
            <label className={labelCls}>Название</label>
            <input
              type="text"
              value={title}
              autoFocus
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Квартира, связь, подписка"
              className={fieldCls}
            />
          </div>

          <div>
            <label className={labelCls}>Категория</label>
            <div className="flex flex-wrap gap-2">
              {EXPENSE_CATS.map((c) => (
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
          </div>

          <div className="flex gap-3">
            <div className="flex-1">
              <label className={labelCls}>Сумма, ₽</label>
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
              <label className={labelCls}>Число месяца</label>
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

          <div>
            <label className={labelCls}>Счёт</label>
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
          </div>

          {alreadyDue && (
            <label className="flex items-start gap-2.5 text-[14px]">
              <input
                type="checkbox"
                checked={paidThisMonth}
                onChange={(e) => setPaidOverride(e.target.checked)}
                className="k-kletka"
              />
              <span>
                За {monthLabel(thisMonth).toLowerCase()} уже оплачено, начать
                со следующего месяца
                {similarThisMonth && (
                  <span className="block text-[13px] text-dim">
                    В этом месяце уже есть похожая трата
                  </span>
                )}
              </span>
            </label>
          )}

          {error && (
            <p className="text-error text-[13px] font-medium">
              {error}
            </p>
          )}

          <div className="flex gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="k btn-quiet flex-1 min-h-[52px] text-[16px]"
            >
              Отмена
            </button>
            <button
              type="button"
              onClick={submit}
              className="k k--i btn-primary flex-[2] min-h-[52px] text-[16px]"
            >
              Сохранить
            </button>
          </div>
        </div>
      </Card>
    </div>
  );
}

// ===== Оплата за месяц =====

// Месяц можно сменить: аренду за ноябрь вспоминают и в январе. Раньше отметить получалось
// только нынешний, и прошедший оставался дырой в истории
function PayCard({ rule, month, onMonth }: { rule: RecurringRule; month: string; onMonth: (m: string) => void }) {
  const { state, paySubscription, unpaySubscription } = useStore();
  const now = monthKey(new Date());
  const paidOp = state.operations.find((o) => o.id === `rec-${rule.id}-${month}` && !o.deleted);
  // чем платили в последний раз, тем, скорее всего, и теперь
  const lastPaid = state.operations
    .filter((o) => !o.deleted && o.recurringId === rule.id)
    .sort((a, b) => (a.date < b.date ? 1 : -1))[0];
  const due = subscriptionDay(rule, month);
  const [account, setAccount] = useState(paidOp?.accountId ?? lastPaid?.accountId ?? rule.accountId);
  const [amount, setAmount] = useState(String(paidOp?.amount ?? rule.amount));
  // прошедший месяц платили в свой срок, нынешний и будущий сегодня
  const [date, setDate] = useState(paidOp?.date ?? (month < now ? due : todayISO()));
  const [error, setError] = useState(false);
  const first = rule.startMonth && rule.startMonth < now ? rule.startMonth : now;

  function pay() {
    const sum = Math.abs(Number(amount.replace(/\s/g, "").replace(",", ".")));
    if (!sum || Number.isNaN(sum)) return setError(true);
    paySubscription(rule.id, { amount: sum, accountId: account, date, month });
    setError(false);
  }

  const arrow = "k chip odin text-[16px]";
  return (
    <Card>
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[16px] font-bold tracking-[-0.01em]">{monthLabel(month)}</div>
          <div className={`text-[13px] ${paidOp ? "text-pos" : "text-dim"}`}>
            {paidOp ? `оплачено ${formatDateShort(paidOp.date)}` : month < now ? "не отмечено" : "ещё не оплачено"}
          </div>
        </div>
        <div className="flex shrink-0 gap-1.5">
          <button type="button" disabled={month <= first} onClick={() => onMonth(shiftMonth(month, -1))} aria-label="Прошлый месяц" className={arrow}>
            ‹
          </button>
          <button type="button" disabled={month > now} onClick={() => onMonth(shiftMonth(month, 1))} aria-label="Следующий месяц" className={arrow}>
            ›
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <label className="block text-[13px] text-dim">
          Сколько, ₽
          <input
            type="number"
            inputMode="decimal"
            min="0"
            value={amount}
            onChange={(e) => {
              if (error) setError(false);
              setAmount(e.target.value);
            }}
            onWheel={(e) => e.currentTarget.blur()}
            className="field mt-1 min-h-[44px] w-full px-3 text-[16px]"
          />
        </label>
        <label className="block text-[13px] text-dim">
          Когда
          <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className="field mt-1 min-h-[44px] w-full px-3 text-[16px]" />
        </label>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {state.accounts.map((a) => (
          <button
            key={a.id}
            type="button"
            onClick={() => setAccount(a.id)}
            aria-pressed={account === a.id}
            className={`px-3 py-1.5 text-[13px] font-medium ${account === a.id ? "k on chip" : "k chip"}`}
          >
            {a.name}
          </button>
        ))}
      </div>

      {error && <p className="mt-2 text-error text-[13px] font-medium">Введите сумму больше нуля</p>}

      <div className="mt-3 flex gap-2.5">
        <button type="button" onClick={pay} className="k k--i btn-primary flex-[2] text-[15px]">
          {paidOp ? "Сохранить" : "Отметить оплату"}
        </button>
        {paidOp && (
          <button type="button" onClick={() => unpaySubscription(rule.id, month)} className="k btn-quiet text-error flex-1 text-[15px]">
            Отменить
          </button>
        )}
      </div>
    </Card>
  );
}

function subscriptionDay(rule: RecurringRule, month: string): string {
  const [y, m] = month.split("-").map(Number);
  const day = Math.min(Math.max(1, rule.dayOfMonth || 1), new Date(y, m, 0).getDate());
  return `${month}-${String(day).padStart(2, "0")}`;
}

// ===== Детали подписки =====

function SubDetail({ rule, onClose }: { rule: RecurringRule; onClose: () => void }) {
  const { state, updateRecurring, deleteRecurring } = useStore();
  const [month, setMonth] = useState(monthKey(new Date()));
  const [editing, setEditing] = useState(false);

  const accountName = (id: string) =>
    state.accounts.find((a) => a.id === id)?.name ?? "без счёта";
  const fieldCls =
    "field w-full min-h-[44px] px-3.5 py-2.5";

  const history = state.operations
    .filter((o) => !o.deleted && o.recurringId === rule.id)
    .sort((a, b) => (a.date < b.date ? 1 : -1));

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={onClose}
          className="slovo text-[15px]"
        >
          ‹ Назад
        </button>
        <button
          type="button"
          onClick={() => setEditing((e) => !e)}
          className="slovo text-[15px]"
        >
          {editing ? "Готово" : "Изменить"}
        </button>
      </div>

      <Card>
        <div className="zag">{rule.title || rule.category}</div>
        <div className="mt-1 text-[34px] font-bold leading-none tracking-tight">
          {formatMoney(rule.amount)}
        </div>
        <div className="mt-2 text-[13px] text-dim">
          каждое {rule.dayOfMonth} число · {accountName(rule.accountId)} ·{" "}
          {formatMoney(rule.amount * 12)} в год
        </div>
      </Card>

      {!editing && <PayCard key={month} rule={rule} month={month} onMonth={setMonth} />}

      {/* Редактирование */}
      {editing && (
        <Card>
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-sm text-ink-2">
                Название
              </label>
              <input
                type="text"
                value={rule.title}
                onChange={(e) => updateRecurring(rule.id, { title: e.target.value })}
                className={fieldCls}
              />
            </div>
            <div className="flex gap-3">
              <div className="flex-1">
                <label className="mb-1 block text-sm text-ink-2">
                  Сумма, ₽
                </label>
                <NumberInput
                  value={rule.amount}
                  onCommit={(n) => updateRecurring(rule.id, { amount: n })}
                  className={fieldCls}
                />
              </div>
              <div className="flex-1">
                <label className="mb-1 block text-sm text-ink-2">
                  Число месяца
                </label>
                <NumberInput
                  integer
                  value={rule.dayOfMonth}
                  onCommit={(n) =>
                    updateRecurring(rule.id, {
                      dayOfMonth: Math.min(31, Math.max(1, Math.round(n))),
                    })
                  }
                  className={fieldCls}
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-sm text-ink-2">
                Счёт
              </label>
              <div className="flex flex-wrap gap-2">
                {state.accounts.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => updateRecurring(rule.id, { accountId: a.id })}
                    className={`px-3 py-1.5 text-[13px] font-medium ${
                      rule.accountId === a.id
                        ? "k on chip"
                        : "k chip"
                    }`}
                  >
                    {a.name}
                  </button>
                ))}
              </div>
            </div>
            <label className="flex items-center justify-between text-[15px]">
              <span>Активна</span>
              <input
                type="checkbox"
                checked={rule.active !== false}
                onChange={(e) =>
                  updateRecurring(rule.id, { active: e.target.checked })
                }
                className="k-kletka"
              />
            </label>
          </div>
        </Card>
      )}

      {/* История оплат */}
      {history.length > 0 && (
        <div>
          <div className="mb-1.5 label">
            История оплат
          </div>
          <Card className="!p-0">
            {history.map((o, i) => (
              <div
                key={o.id}
                className={`flex items-center justify-between px-4 py-3 text-[15px] ${
                  i > 0 ? "border-t border-line" : ""
                }`}
              >
                <span className="text-dim">
                  {formatDateShort(o.date)} · {accountName(o.accountId)}
                </span>
                <span className="font-medium">−{formatMoney(o.amount)}</span>
              </div>
            ))}
          </Card>
        </div>
      )}

      {/* Удалить */}
      <Card className="!p-0">
        <button
          type="button"
          onClick={() => {
            if (confirm("Удалить платёж из плана? Прошлые оплаты останутся в операциях.")) {
              deleteRecurring(rule.id);
              onClose();
            }
          }}
          className="k btn-quiet text-error mt-3 w-full"
        >
          Удалить из плана
        </button>
      </Card>
    </div>
  );
}
