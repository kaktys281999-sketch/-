// План на месяц. Что придётся заплатить обязательно и сколько обычно уходит на остальное.
import { AppState, OpType } from "./types";
import { activeCredits, activeSubscriptions, creditView, isSubscriptionPaid } from "./calc";
import { monthKeyFromISO, shiftMonth } from "./format";

export interface MonthlyPayment {
  key: string;
  id: string; // правила или кредита
  kind: "subscription" | "auto" | "credit";
  title: string;
  day: number;
  amount: number;
  accountId: string;
  paid?: boolean; // за этот месяц уже заплачено
  left?: number; // сколько платежей по кредиту осталось
}

// Платежи, которые повторяются каждый месяц: аренда и подписки, регулярные списания и
// кредиты. Кредитной карты здесь нет, её траты и так лежат по своим категориям
export function monthlyPayments(state: AppState, month: string): MonthlyPayment[] {
  const out: MonthlyPayment[] = activeSubscriptions(state).map((r) => ({
    key: `sub-${r.id}`,
    id: r.id,
    kind: "subscription",
    title: r.title || r.category,
    day: r.dayOfMonth,
    amount: r.amount,
    accountId: r.accountId,
    paid: isSubscriptionPaid(state, r.id, month),
  }));
  for (const r of state.recurring ?? []) {
    if (r.deleted || r.active === false || r.kind === "subscription" || (r.type !== "expense_personal" && r.type !== "expense_work")) continue;
    out.push({ key: `rec-${r.id}`, id: r.id, kind: "auto", title: r.title || r.category, day: r.dayOfMonth, amount: r.amount, accountId: r.accountId });
  }
  for (const c of activeCredits(state)) {
    const v = creditView(c);
    if (v.isPaidOff || c.payment <= 0) continue;
    const next = v.nextPaymentDate ?? c.receivedDate;
    out.push({
      key: `credit-${c.id}`,
      id: c.id,
      kind: "credit",
      title: c.name,
      day: Number((next || "01").slice(-2)),
      amount: c.payment,
      accountId: c.accountId,
      paid: next !== "" && monthKeyFromISO(next) > month,
      left: c.count - v.paidCount,
    });
  }
  return out.sort((a, b) => a.day - b.day || b.amount - a.amount);
}

export interface UsualSpend {
  type: OpType;
  category: string;
  amount: number; // в среднем за месяц
}

const MONTHS = 3;

// Обычные траты по категориям, в среднем за три последних полных месяца. Подписки,
// аренда и кредиты сюда не входят, они стоят отдельными платежами
export function usualSpending(state: AppState, month: string): UsualSpend[] {
  const months = new Set(Array.from({ length: MONTHS }, (_, i) => shiftMonth(month, -1 - i)));
  const seen = new Set<string>();
  const sums = new Map<string, UsualSpend>();
  for (const o of state.operations) {
    if (o.deleted || o.recurringId || (o.type !== "expense_personal" && o.type !== "expense_work")) continue;
    const at = monthKeyFromISO(o.date);
    if (!months.has(at)) continue;
    seen.add(at);
    const s = sums.get(o.category) ?? { type: o.type, category: o.category, amount: 0 };
    s.amount += o.amount;
    sums.set(o.category, s);
  }
  // учёт могли начать недавно, тогда делим на столько месяцев, сколько есть
  return [...sums.values()]
    .map((s) => ({ ...s, amount: Math.round(s.amount / seen.size / 100) * 100 }))
    .filter((s) => s.amount > 0)
    .sort((a, b) => b.amount - a.amount);
}
