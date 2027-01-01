// Запись одной строки выписки в данные. Общая для загрузки (apply.ts) и для ответов
// на вопросы (questions.ts): строка ложится одинаково, когда бы ни ответили.
import { Account, AppState, BankRow, Credit, Debt, Operation, OpType, RecurringRule } from "../types";
import { debtOutstanding, subscriptionOpId } from "../calc";
import { addDaysISO, addMonthsISO, generatePaymentDates, monthKeyFromISO, shiftMonth } from "../format";
import { dayDiff } from "./match";
import { bankOpId, NewCredit, openDebts, OTHER_INCOME, plannedDay, Target } from "./plan";

const MISC = "Остальное / разное";
export const toRub = (kop: number) => Math.round(kop) / 100;
export const round2 = (x: number) => Math.round(x * 100) / 100;

// Строка выписки, какой её видит запись
export interface Entry {
  key: string;
  date: string;
  time?: string;
  kop: number;
  accountId: string;
  label: string; // подпись, если цель своей не назвала
}

export interface Written {
  to: string; // ссылка на запись, как в BankRow.to
  extra: Partial<BankRow>;
}

export interface Ledger {
  ops: Map<string, Operation>;
  rules: ReadonlyMap<string, RecurringRule>;
  opened: string[]; // кредиты, заведённые по дороге, по порядку
  write(e: Entry, t: Target, month?: string): Written;
  remove(ref: string): void;
  into(state: AppState): AppState;
}

export function newCredit(draft: NewCredit, now: number): Credit {
  const receivedDate = addMonthsISO(draft.first, -1);
  return {
    id: draft.id,
    name: draft.name,
    received: draft.received ?? round2(draft.payment * draft.count),
    receivedDate,
    payment: draft.payment,
    count: draft.count,
    paymentDates: generatePaymentDates(receivedDate, draft.count),
    accountId: draft.accountId,
    payments: [],
    updatedAt: now,
  };
}

export function openLedger(state: AppState, accounts: Account[], credited: NewCredit[], now: number): Ledger {
  const accountIds = new Set(accounts.map((a) => a.id));
  const ops = new Map(state.operations.map((o) => [o.id, o]));
  const credits = new Map((state.credits ?? []).map((c) => [c.id, c]));
  const debts = new Map((state.debts ?? []).map((d) => [d.id, d]));
  const rules = new Map((state.recurring ?? []).map((r) => [r.id, r]));
  const drafts = new Map(credited.map((c) => [c.id, c]));
  const opened: string[] = [];

  function write(e: Entry, t: Target, month?: string): Written {
    const amount = toRub(Math.abs(e.kop));
    const { accountId } = e;
    const out = e.kop < 0;
    const common = { date: e.date, amount, ...(e.time ? { time: e.time } : {}), updatedAt: now };
    const id = bankOpId(e.key);
    const added = (to: string): Written => ({ to, extra: { add: true } });

    if (t.kind === "join") {
      const o = ops.get(t.opId);
      if (o && !o.deleted) {
        const { type, category, note, accountId: from, toAccountId } = o;
        ops.set(o.id, {
          ...o,
          type: "transfer",
          category: "",
          note: type === "transfer" ? note : "",
          accountId: out ? accountId : t.otherId,
          toAccountId: out ? t.otherId : accountId,
          updatedAt: now,
        });
        const prev = { type, category, note, accountId: from, ...(toAccountId ? { toAccountId } : {}) };
        return { to: `op:${o.id}`, extra: { prev } };
      }
      t = { kind: "transfer", otherId: t.otherId, note: "" };
    }
    if (t.kind === "credit") {
      let c = credits.get(t.creditId);
      const draft = c ? undefined : drafts.get(t.creditId);
      if (draft) {
        c = newCredit(draft, now);
        opened.push(c.id);
      }
      if (c && !c.deleted) {
        const payment = { id, date: e.date, amount, accountId };
        credits.set(c.id, { ...c, payments: [...c.payments.filter((p) => p.id !== id), payment], updatedAt: now });
        return added(`creditpay:${c.id}:${id}`);
      }
    }
    if (t.kind === "sub") {
      const rule = rules.get(t.ruleId);
      const at = t.month ?? month;
      const subId = subscriptionOpId(t.ruleId, at ?? "");
      const exists = ops.get(subId);
      if (rule && at && (!exists || exists.deleted)) {
        ops.set(subId, {
          ...common,
          id: subId,
          type: rule.type,
          category: rule.category,
          accountId,
          note: rule.title || rule.note || "",
          recurringId: rule.id,
        });
        return added(`op:${subId}`);
      }
      // за этот месяц уже оплачено, второй платёж ложится обычной тратой
      if (rule) t = { kind: "op", type: rule.type as "expense_personal", category: rule.category, note: rule.title || rule.note || "" };
    }
    if (t.kind === "debt") {
      const to = writeDebt(e, t, id, amount);
      if (to) return added(to);
      t = {
        kind: "op",
        type: "credit_loan",
        category: t.act === "repay" ? "Платёж по кредиту" : out ? "Дал в долг" : "Возврат долга мне",
        note: t.person,
      };
    }
    if (t.kind === "transfer" && accountIds.has(t.otherId) && t.otherId !== accountId) {
      ops.set(id, {
        ...common,
        id,
        type: "transfer",
        category: "",
        accountId: out ? accountId : t.otherId,
        toAccountId: out ? t.otherId : accountId,
        note: t.note,
      });
      return added(`op:${id}`);
    }
    // Обычная запись. Сюда же попадает цель, которой больше нет (удалили счёт)
    const plain =
      t.kind === "op"
        ? { type: t.type, category: t.category, note: t.note }
        : { type: (out ? "expense_personal" : "income") as OpType, category: out ? MISC : OTHER_INCOME, note: e.label };
    ops.set(id, { ...common, id, accountId, ...plain });
    return added(`op:${id}`);
  }

  // Новый долг или платёж по открытому. Платёж больше остатка закрывает
  // следующие долги того же человека, хвост остаётся на последнем
  function writeDebt(e: Entry, t: Target & { kind: "debt" }, id: string, amount: number): string | null {
    const { accountId } = e;
    if (t.act === "lend" || t.act === "borrow") {
      const debt: Debt = {
        id,
        direction: t.act === "lend" ? "owed_to_me" : "i_owe",
        person: t.person,
        amount,
        date: e.date,
        accountId,
        note: "",
        payments: [],
        updatedAt: now,
      };
      debts.set(id, debt);
      return `debt:${id}`;
    }
    // ноябрьский перевод не может вернуть декабрьский долг
    const list = openDebts([...debts.values()], t.act, t.person).filter((d) => d.date <= addDaysISO(e.date, 1));
    if (!list.length) return null;
    const refs: string[] = [];
    let left = amount;
    list.forEach((d, i) => {
      if (left <= 0.005) return;
      const part = i === list.length - 1 ? left : Math.min(left, round2(debtOutstanding(d)));
      const pid = i ? `${id}-${i + 1}` : id;
      debts.set(d.id, {
        ...d,
        payments: [...d.payments.filter((p) => p.id !== pid), { id: pid, date: e.date, amount: round2(part), accountId }],
        updatedAt: now,
      });
      refs.push(`debtpay:${d.id}:${pid}`);
      left = round2(left - part);
    });
    return refs.join(" ");
  }

  // Убрать то, что записала загрузка: запись остаётся надгробием, платёж уходит из
  // своего кредита или долга
  function remove(ref: string): void {
    const [kind, id, pid] = ref.split(":");
    if (kind === "op") {
      const o = ops.get(id);
      if (o && !o.deleted) ops.set(id, { ...o, deleted: true, updatedAt: now });
    } else if (kind === "debt") {
      const d = debts.get(id);
      if (d && !d.deleted) debts.set(id, { ...d, deleted: true, updatedAt: now });
    } else if (kind === "debtpay") {
      const d = debts.get(id);
      if (d) debts.set(id, { ...d, payments: d.payments.filter((p) => p.id !== pid), updatedAt: now });
    } else if (kind === "creditpay") {
      const c = credits.get(id);
      if (c) credits.set(id, { ...c, payments: c.payments.filter((p) => p.id !== pid), updatedAt: now });
    }
  }

  const into = (base: AppState): AppState => ({
    ...base,
    operations: [...ops.values()],
    credits: [...credits.values()],
    ...(base.debts || debts.size ? { debts: [...debts.values()] } : {}),
  });

  return { ops, rules, opened, write, remove, into };
}

// Владелец сказал «это аренда» про все платежи человеку. Месяц берём по дню:
// платёж ближе всех к сроку закрывает этот срок, 30 ноября это уже декабрь.
// Кому срока не хватило, ложится обычной тратой.
export function monthsFor(list: { key: string; date: string; ruleId: string }[], ledger: Pick<Ledger, "ops" | "rules">): Map<string, string> {
  const options: { key: string; id: string; month: string; days: number }[] = [];
  for (const { key, date, ruleId } of list) {
    const rule = ledger.rules.get(ruleId);
    if (!rule) continue;
    const at = monthKeyFromISO(date);
    for (const month of [shiftMonth(at, -1), at, shiftMonth(at, 1)]) {
      const id = subscriptionOpId(rule.id, month);
      const paid = ledger.ops.get(id);
      const days = Math.abs(dayDiff(date, plannedDay(rule, month)));
      if ((!paid || paid.deleted) && days <= 20) options.push({ key, id, month, days });
    }
  }
  const out = new Map<string, string>();
  const closed = new Set<string>();
  for (const o of options.sort((x, y) => x.days - y.days)) {
    if (out.has(o.key) || closed.has(o.id)) continue;
    out.set(o.key, o.month);
    closed.add(o.id);
  }
  return out;
}
