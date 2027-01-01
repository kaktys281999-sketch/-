// Что поменялось за время выписки: подписка подорожала, перестала списываться,
// появился новый ежемесячный платёж. Сами ничего не правим, только предлагаем.
import { AppState, Operation, OpType, RecurringRule } from "../types";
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
      about?: boolean; // сумма каждый месяц своя, показываем обычную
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

  const loadedAt = Math.max(0, ...(state.bankImports ?? []).filter((i) => !i.undone).map((i) => i.at));
  for (const rule of activeSubscriptions(state)) {
    // владелец поправил платёж уже после загрузки, ему виднее
    if ((rule.updatedAt ?? 0) > loadedAt) continue;
    const title = rule.title || rule.note || rule.category;
    const paid = live.filter((o) => o.recurringId === rule.id).sort((a, b) => (a.date < b.date ? -1 : 1));
    const last = paid[paid.length - 1];
    if (last && last.date >= addDaysISO(until, -62)) {
      const usual = usualPrice(rule, paid, live);
      if (usual !== null) {
        out.push({ kind: "price", key: `price-${rule.id}-${usual}`, ruleId: rule.id, title, was: rule.amount, now: usual, date: last.date });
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

  out.push(...newMonthly(state, live, until));
  const weight = (c: Change) => (c.kind === "price" ? Math.abs(c.now - c.was) : c.amount);
  return out.sort((a, b) => weight(b) - weight(a));
}

// Цена подписки, если в плане стоит уже не та. Раньше списывали ровно столько, сколько в
// плане, а теперь иначе, значит, подорожала. Суммы и так гуляли (связь, хостинг), тогда
// сравниваем с обычным месяцем и мелочь не считаем
function usualPrice(rule: RecurringRule, paid: Operation[], live: Operation[]): number | null {
  const last = paid[paid.length - 1];
  const same = (o: Operation) => Math.abs(o.amount - rule.amount) <= Math.max(1, rule.amount * 0.03);
  if (same(last)) return null;
  if (paid.slice(-5, -1).every(same)) return last.amount;
  const name = noteKey(rule.title || rule.note || "");
  const perMonth = new Map<string, number>();
  for (const o of live) {
    if (o.recurringId !== rule.id && !(name && noteKey(o.note ?? "") === name && o.type === rule.type)) continue;
    const month = monthKeyFromISO(o.date);
    perMonth.set(month, (perMonth.get(month) ?? 0) + o.amount);
  }
  const usual = Math.round(median([...perMonth].sort(([a], [b]) => (a < b ? -1 : 1)).slice(-3).map(([, sum]) => sum)));
  return Math.abs(usual - rule.amount) > Math.max(100, rule.amount * 0.15) ? usual : null;
}

// ----- Новый ежемесячный платёж -----

const DAYS_BACK = 125;
// За это платят каждый месяц, даже если сумма и день разные
const SERVICE = new Set(["Мобильный / подписки", "Selectel / хостинг", "Claude / GPT / нейросети"]);
const BILL = /налог|жк[ху]|коммунал|квартплат|интернет|домофон|страховк|аренд|абонемент/;
// Подписка по своей природе, второго месяца можно не ждать
const MEMBER = /плюс|plus|prime|прайм|премиум|premium/;

function newMonthly(state: AppState, live: Operation[], until: string): Change[] {
  const out: Change[] = [];
  const rules = (state.recurring ?? []).filter((r) => !r.deleted);
  const groups = new Map<string, Operation[]>();
  for (const o of live) {
    if (o.recurringId || o.date < addDaysISO(until, -DAYS_BACK)) continue;
    if (o.type !== "expense_personal" && o.type !== "expense_work") continue;
    const note = noteKey(o.note ?? "");
    if (note.length < 2) continue;
    const key = `${o.type}|${o.category}|${note}`;
    const list = groups.get(key);
    if (list) list.push(o);
    else groups.set(key, [o]);
  }
  for (const [key, list] of groups) {
    list.sort((a, b) => (a.date < b.date ? -1 : 1));
    const last = list[list.length - 1];
    if (last.date < addDaysISO(until, -45)) continue;
    const title = last.note.trim();
    const note = noteKey(title);
    if (rules.some((r) => sameService(title, r.title || r.note || ""))) continue;
    const perMonth = new Map<string, number>();
    for (const o of list) perMonth.set(monthKeyFromISO(o.date), (perMonth.get(monthKeyFromISO(o.date)) ?? 0) + o.amount);
    const sums = [...perMonth.values()];
    const service = SERVICE.has(last.category) || BILL.test(note);
    if (!(service && (sums.length >= 2 || (MEMBER.test(note) && SERVICE.has(last.category)))) && !steady(list, [...perMonth.keys()])) continue;
    const amount = service ? Math.round(median(sums)) : last.amount;
    if (amount < 50) continue;
    const days = list.map((o) => Number(o.date.slice(8)));
    out.push({
      kind: "monthly",
      key: `monthly-${key}`,
      title,
      amount,
      // налог на профессиональный доход платят до 28 числа
      day: /^налог/.test(note) ? 28 : median(days),
      months: perMonth.size,
      ...(sums.some((x) => Math.abs(x - amount) > amount * 0.1) ? { about: true } : {}),
      last: last.date,
      type: last.type as Exclude<OpType, "transfer">,
      category: last.category,
      accountId: last.accountId,
    });
  }
  return out;
}

// Это уже стоит в плане, пусть и названо иначе: «Хостинг голландский» и «VPN Голландия».
// Одного общего корня хватает, если он не из слов, которые есть у всех
const COMMON = /^(?:яндекс|сервер|подпис|оплат|кредит|мобиль|интерн|хостин)/;
export function sameService(a: string, b: string): boolean {
  if (Math.max(similarity(a, b), similarity(b, a)) >= 0.8) return true;
  const words = (x: string) => noteKey(x).split(/[^\p{L}]+/u).filter((w) => w.length >= 6 && !COMMON.test(w));
  const other = words(b);
  return words(a).some((w) => other.some((v) => v.slice(0, 5) === w.slice(0, 5)));
}

// Одно место, раз в месяц, месяцы подряд, близкий день и сумма
function steady(list: Operation[], months: string[]): boolean {
  if (months.length < 2 || list.length !== months.length) return false;
  const run = [...months].sort();
  if (run.some((m, i) => i > 0 && shiftMonth(run[i - 1], 1) !== m)) return false;
  const amount = median(list.map((o) => o.amount));
  const spread = Math.max(...list.map((o) => Math.abs(o.amount - amount)));
  if (amount < 50 || spread > (list.length >= 3 ? amount * 0.1 : Math.max(1, amount * 0.01))) return false;
  // день около одного числа, 31 и 1 соседние
  const days = list.map((o) => Number(o.date.slice(8)));
  const day = median(days);
  return !days.some((d) => Math.min(Math.abs(d - day), 31 - Math.abs(d - day)) > 5);
}
