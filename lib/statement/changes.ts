// Что поменялось за время выписки: подписка подорожала, перестала списываться,
// появился новый ежемесячный платёж. Сами ничего не правим, только предлагаем.
import { AppState, OpType, RecurringRule } from "../types";
import { activeSubscriptions, noteKey, subscriptionOpId } from "../calc";
import { addDaysISO, monthKeyFromISO, shiftMonth } from "../format";
import { similarity } from "./places";

export type Change =
  | { kind: "price"; key: string; ruleId: string; title: string; was: number; now: number; date: string }
  | { kind: "gone"; key: string; ruleId: string; title: string; amount: number; last: string | null }
  | {
      kind: "monthly";
      key: string;
      title: string;
      amount: number;
      day: number;
      months: number;
      last: string;
      type: Exclude<OpType, "transfer">;
      category: string;
      accountId: string;
    };

const lastDay = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m, 0).getDate();
};
const dueDay = (rule: RecurringRule, month: string) =>
  `${month}-${String(Math.min(Math.max(1, rule.dayOfMonth || 1), lastDay(month))).padStart(2, "0")}`;

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)];

// С какого и по какой день счёт известен по выпискам
function coverage(state: AppState): Map<string, { from: string; to: string }> {
  const map = new Map<string, { from: string; to: string }>();
  for (const i of state.bankImports ?? []) {
    if (i.undone) continue;
    const c = map.get(i.accountId);
    if (!c) map.set(i.accountId, { from: i.from, to: i.to });
    else {
      if (i.from < c.from) c.from = i.from;
      if (i.to > c.to) c.to = i.to;
    }
  }
  return map;
}

export function findChanges(state: AppState): Change[] {
  const known = coverage(state);
  if (!known.size) return [];
  const until = [...known.values()].map((c) => c.to).sort().slice(-1)[0];
  const live = state.operations.filter((o) => !o.deleted);
  const byId = new Map(live.map((o) => [o.id, o]));
  const out: Change[] = [];

  for (const rule of activeSubscriptions(state)) {
    const title = rule.title || rule.note || rule.category;
    const paid = live.filter((o) => o.recurringId === rule.id).sort((a, b) => (a.date < b.date ? -1 : 1));
    const last = paid[paid.length - 1];
    // цена в рублях у зарубежных сервисов гуляет с курсом, мелочь не считаем
    if (last && last.date >= addDaysISO(until, -62)) {
      const diff = Math.abs(last.amount - rule.amount);
      if (diff > Math.max(1, rule.amount * 0.03)) {
        out.push({ kind: "price", key: `price-${rule.id}`, ruleId: rule.id, title, was: rule.amount, now: last.amount, date: last.date });
      }
      continue;
    }
    // два последних срока прошли, а списаний нет. Судим только по счёту, чьи
    // выписки эти дни показывают
    const seen = known.get(last?.accountId ?? rule.accountId) ?? known.get(rule.accountId);
    if (!seen) continue;
    let missed = 0;
    for (let month = monthKeyFromISO(seen.to), k = 0; k < 4 && missed < 2; month = shiftMonth(month, -1), k++) {
      const due = dueDay(rule, month);
      if (addDaysISO(due, 5) > seen.to) continue; // ещё могут списать
      if (due < seen.from || (rule.startMonth && month < rule.startMonth)) break;
      if (byId.has(subscriptionOpId(rule.id, month))) break;
      missed++;
    }
    if (missed >= 2) {
      out.push({ kind: "gone", key: `gone-${rule.id}`, ruleId: rule.id, title, amount: rule.amount, last: last?.date ?? null });
    }
  }

  // Новый ежемесячный платёж: одно место, раз в месяц, близкий день и сумма
  const rules = (state.recurring ?? []).filter((r) => !r.deleted);
  const groups = new Map<string, typeof live>();
  for (const o of live) {
    if (o.recurringId || o.date < addDaysISO(until, -125)) continue;
    if (o.type !== "expense_personal" && o.type !== "expense_work") continue;
    const note = noteKey(o.note ?? "");
    if (note.length < 2) continue;
    const key = `${o.type}|${o.category}|${note}`;
    const list = groups.get(key);
    if (list) list.push(o);
    else groups.set(key, [o]);
  }
  for (const [key, list] of groups) {
    const months = new Set(list.map((o) => monthKeyFromISO(o.date)));
    if (months.size < 2 || list.length !== months.size) continue;
    list.sort((a, b) => (a.date < b.date ? -1 : 1));
    const last = list[list.length - 1];
    if (last.date < addDaysISO(until, -40)) continue;
    // месяцы подряд
    const run = [...months].sort();
    if (run.some((m, i) => i > 0 && shiftMonth(run[i - 1], 1) !== m)) continue;
    const amount = median(list.map((o) => o.amount));
    const spread = Math.max(...list.map((o) => Math.abs(o.amount - amount)));
    if (amount < 50 || spread > (list.length >= 3 ? amount * 0.1 : Math.max(1, amount * 0.01))) continue;
    // день около одного числа, 31 и 1 соседние
    const days = list.map((o) => Number(o.date.slice(8)));
    const day = median(days);
    if (days.some((d) => Math.min(Math.abs(d - day), 31 - Math.abs(d - day)) > 5)) continue;
    const title = last.note.trim();
    if (rules.some((r) => similarity(title, r.title || r.note || "") >= 0.8)) continue;
    out.push({
      kind: "monthly",
      key: `monthly-${key}`,
      title,
      amount: last.amount,
      day,
      months: months.size,
      last: last.date,
      type: last.type as Exclude<OpType, "transfer">,
      category: last.category,
      accountId: last.accountId,
    });
  }
  const weight = (c: Change) => (c.kind === "price" ? Math.abs(c.now - c.was) : c.amount);
  return out.sort((a, b) => weight(b) - weight(a));
}
