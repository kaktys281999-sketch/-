// Взгляд вперёд для календаря «Моей системы»: сколько денег на руках и что
// когда платить. Приложение считает это само и кладёт в хаб готовым, рядом с
// данными. Пульт только показывает: второй такой же расчёт на другом языке
// однажды разошёлся бы с этим.
//
// В слиянии и сравнении данных выписка вперёд не участвует, это производное.
import { AppState, Operation } from "./types";
import {
  currentBalance,
  debtOutstanding,
  isDebtSettled,
  paymentCalendar,
  PaymentCalendarItem,
  PaymentCalendarKind,
  totalOnHand,
} from "./calc";
import { addDaysISO, monthKeyFromISO, shiftMonth } from "./format";
import { accountedUntil } from "./statement/apply";

export interface OutlookItem {
  // постоянный: один и тот же платёж узнаётся завтра, даже если его перенесли
  id: string;
  date: string;
  title: string;
  amount: number;
  dir: "out" | "in";
  kind: PaymentCalendarKind;
  paid?: boolean;
  about?: boolean; // сумма примерная, как у кредитки: долг на сегодня
}

export interface Outlook {
  v: 1;
  at: number; // когда посчитано (мс)
  today: string;
  until: string | null; // по какой день в учёте есть записи
  onHand: number;
  daily: number; // обычные траты в день, без подписок и разовых крупных
  accounts: { name: string; balance: number; card?: boolean }[];
  items: OutlookItem[];
}

const MONTHS_BACK = 2;
const MONTHS_AHEAD = 6;

function itemId(i: PaymentCalendarItem): string {
  // кредит и долг и так с номером платежа, остальным добавляем месяц
  if (i.kind === "credit" || i.kind === "debt") return i.key;
  const month = monthKeyFromISO(i.date);
  return `${i.key.replace(new RegExp(`-${month}$`), "")}@${month}`;
}

const isSpend = (o: Operation) =>
  !o.deleted && !o.recurringId && (o.type === "expense_personal" || o.type === "expense_work");

// Обычные траты в день за последние 8 недель, где учёт есть. Подписки и
// аренда идут своими платежами. Дни с разовой крупной покупкой прогноз бы
// задирали, поэтому каждый день берём не выше трёх медиан.
export function dailySpend(state: AppState, until: string | null): number {
  if (!until) return 0;
  const days = 56;
  const from = addDaysISO(until, -(days - 1));
  const perDay = new Map<string, number>();
  let first = until;
  for (const o of state.operations) {
    if (!isSpend(o) || o.date < from || o.date > until) continue;
    perDay.set(o.date, (perDay.get(o.date) ?? 0) + o.amount);
    if (o.date < first) first = o.date;
  }
  if (perDay.size < 7) return 0; // по неделе и меньше не судим
  const sums = [...perDay.values()].sort((a, b) => a - b);
  const median = sums[Math.floor(sums.length / 2)];
  let span = 0;
  for (let d = first; d <= until; d = addDaysISO(d, 1)) span++;
  const total = sums.reduce((s, x) => s + Math.min(x, median * 3), 0);
  return Math.round(total / span / 10) * 10;
}

export function buildOutlook(state: AppState, today: string, now: number): Outlook {
  const month = monthKeyFromISO(today);
  const items = new Map<string, OutlookItem>();
  const add = (i: PaymentCalendarItem) => {
    const id = itemId(i);
    if (items.has(id)) return;
    items.set(id, {
      id,
      date: i.date,
      title: i.title,
      amount: Math.round(i.amount * 100) / 100,
      dir: "out",
      kind: i.kind,
      ...(i.paid ? { paid: true } : {}),
      ...(i.manualAmount ? { about: true } : {}),
    });
  };
  for (let k = -MONTHS_BACK; k <= MONTHS_AHEAD; k++) {
    for (const i of paymentCalendar(state, shiftMonth(month, k), today)) add(i);
  }
  for (const d of state.debts ?? []) {
    if (d.deleted || d.direction !== "owed_to_me" || !d.dueDate || isDebtSettled(d)) continue;
    items.set(`debt-${d.id}`, {
      id: `debt-${d.id}`,
      date: d.dueDate,
      title: `Вернёт ${d.person || "долг"}`,
      amount: debtOutstanding(d),
      dir: "in",
      kind: "debt",
    });
  }
  const until = accountedUntil(state);
  return {
    v: 1,
    at: now,
    today,
    until,
    onHand: totalOnHand(state),
    daily: dailySpend(state, until),
    accounts: state.accounts.map((a) => ({
      name: a.name,
      balance: currentBalance(state, a.id),
      ...(a.kind === "credit_card" ? { card: true } : {}),
    })),
    items: [...items.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1)),
  };
}

// Пора ли обновить его в хабе, хотя сами данные не менялись: раз в день, чтобы
// пульт видел новые месяцы и свежую дату
export function outlookStale(remote: { outlook?: { v?: number; today?: string } } | null, today: string): boolean {
  const o = remote?.outlook;
  return !o || o.v !== 1 || (o.today ?? "") < today;
}
