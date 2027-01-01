// Вопросы про операции, которые приложение само не поняло.
//
// Их два рода.
// «Ждёт»: строка выписки непонятна, поэтому в учёт не добавлена (BankRow.ask).
// «Проверить»: запись прошлой загрузки легла наугад, в «Остальное» или «Прочий доход»,
// либо похожа на ту, что владелец внёс сам.
//
// Ответ пишет запись или правит её. Остаток счёта, по чьей выписке строка, от ответа не
// меняется, его назвал банк.
import { Account, AppState, BankRow, Operation } from "../types";
import { activeReconciliation, noteKey, reconcileGap } from "../calc";
import { addDaysISO } from "../format";
import { momentOfKey } from "./core";
import { monthsFor, openLedger } from "./ledger";
import { dayDiff, memoryKey, Move, movesOf } from "./match";
import { findKnown, isNameless, kindOfPlace, labelOfPlace, lower, MoveKind, sameName, similarity } from "./places";
import { loanGiven, manualEra, NewCredit, OTHER_INCOME, refsOf, Target } from "./plan";

const MISC = "Остальное / разное";

// «Это уже внесено»: строка ссылается на записи владельца, новой не будет
export type Answer = Target | { kind: "same"; refs: string[] };

// Запись владельца, похожая на эту строку
export interface Twin {
  refs: string[];
  text: string;
  date: string;
}

export interface QuestionItem {
  key: string; // ключ строки выписки
  date: string;
  time?: string;
  kop: number;
  accountId: string;
  now: Target | null; // как записано сейчас, null если ждёт
  twin?: Twin;
}

export interface Question {
  key: string;
  label: string;
  place: string;
  name?: string; // как владелец зовёт этого человека сам
  kind: MoveKind;
  income: boolean;
  waiting: boolean; // в учёте этих операций нет
  old?: boolean; // из времени, когда учёт вели руками, добавлены галочкой
  items: QuestionItem[]; // свежие сверху
  kop: number; // сумма без знака
  first: string;
  last: string;
  guess?: Target;
}

const isCash = (a: Account) => a.id === "cash" || lower(a.name) === "наличные";

// ----- Что спросить -----

// Подпись повторяет слово банка, значит, её никто не придумывал
function unnamed(note: string, label: string, place: string): boolean {
  const n = note.trim();
  return !n || noteKey(n) === noteKey(label) || sameName(label, n) || Math.max(similarity(place, n), similarity(label, n)) >= 0.8;
}

const LODGING = "коммуналка";
const HOME = /жк[ху]|коммунал|кварт|свет|вод[аы]|газ|капремонт|домофон/;

const SURE_KINDS = new Set<MoveKind>(["interest", "cashback", "fee", "refund", "cash"]);

// Запись загрузки, про которую приложение не знает, что это
function vague(o: Operation, kind: MoveKind, label: string, place: string, cash: string | undefined): boolean {
  if (o.recurringId) return false;
  // «Пополнение» без имени записано взносом наличных
  if (o.type === "transfer") return o.accountId === cash && kind !== "cash" && kind !== "own";
  if (o.category !== MISC && o.category !== OTHER_INCOME) return false;
  if (SURE_KINDS.has(kind) || /^возврат/i.test(o.note)) return false;
  // банк прямо говорит, что это квартира, а подпись пришла от другого платежа
  if (place === LODGING) return !HOME.test(lower(o.note));
  if (kind === "shop" && findKnown(place)) return false;
  return unnamed(o.note, label, place);
}

// Незнакомые ларьки, где за всё время оставили меньше тысячи, не трогаем
const SMALL_KOP = 100000;

export function questionsOf(state: AppState): Question[] {
  const links = Object.entries(state.bankRows ?? {});
  if (!links.length) return [];
  const imports = new Map((state.bankImports ?? []).filter((i) => !i.undone).map((i) => [i.id, i]));
  const ops = new Map(state.operations.map((o) => [o.id, o]));
  const debts = new Map((state.debts ?? []).map((d) => [d.id, d]));
  const cash = state.accounts.find(isCash)?.id;
  const found = new Map<string, Question>();
  const put = (to: Map<string, Question>, q: Omit<Question, "items" | "kop" | "first" | "last">, item: QuestionItem) => {
    const have = to.get(q.key);
    if (!have) {
      to.set(q.key, { ...q, items: [item], kop: Math.abs(item.kop), first: item.date, last: item.date });
      return;
    }
    have.items.push(item);
    have.kop += Math.abs(item.kop);
    if (item.date < have.first) have.first = item.date;
    if (item.date > have.last) have.last = item.date;
    if (q.guess && !have.guess) have.guess = q.guess;
  };
  const rest = new Map<string, Question>(); // понятные записи, у них ищем только двойника
  for (const [key, l] of links) {
    if (l.off || l.ok || l.kop === undefined) continue;
    const at = momentOfKey(key);
    const imp = imports.get(l.imp);
    if (!at || !imp) continue;
    const income = l.kop > 0;
    const group = memoryKey(l.place, l.kop);
    const row = { key, date: at.date, ...(at.time ? { time: at.time } : {}), kop: l.kop };
    if (l.ask) {
      const { label, kind, guess, acc } = l.ask;
      put(found, { key: `?${group}`, label, place: l.place, kind, income, waiting: true, guess: real(guess) }, { ...row, accountId: acc, now: null });
      continue;
    }
    if (!l.add || l.to.includes(" ")) continue;
    const kind = kindOfPlace(l.place);
    const label = labelOfPlace(l.place, income);
    const d = l.to.startsWith("debt:") ? debts.get(l.to.slice(5)) : undefined;
    if (d && !d.deleted && d.updatedAt === l.at) {
      const now: Target = { kind: "debt", act: income ? "borrow" : "lend", person: d.person };
      put(rest, { key: `!${group}`, label, place: l.place, kind, income, waiting: false }, { ...row, accountId: imp.accountId, now });
      continue;
    }
    const o = l.to.startsWith("op:") ? ops.get(l.to.slice(3)) : undefined;
    // запись, которую владелец с тех пор поправил, понятна
    if (!o || o.deleted || o.updatedAt !== l.at) continue;
    const now = targetOfOp(o, imp.accountId);
    const loan = income ? loanGiven(state, at.date, l.kop) : null;
    const home = l.place === LODGING;
    const guess: Target | undefined = loan
      ? { kind: "op", type: "credit_loan", category: "Получен кредит", note: loan }
      : home
        ? { kind: "op", type: "expense_personal", category: MISC, note: label }
        : undefined;
    // у магазина в заметке то же слово, только написано по-человечески
    const title = kind === "shop" && !home && o.note.trim() ? o.note.trim() : label;
    const q = { key: `!${group}`, label: title, place: l.place, kind, income, waiting: false, guess };
    const item = { ...row, accountId: imp.accountId, now };
    if (vague(o, kind, label, l.place, cash)) put(found, q, item);
    else if (!SURE_KINDS.has(kind) && kind !== "shop") put(rest, q, item);
  }
  const maybe = [...rest.values()];
  const free = freeMoves(state, links);
  for (const q of [...found.values(), ...maybe]) q.items.sort((a, b) => (when(a) < when(b) ? 1 : -1));
  const aka = nicknames(state, links);
  findTwins([...found.values(), ...maybe], free, aka);
  const people = [...new Set((state.debts ?? []).filter((d) => !d.deleted).map((d) => d.person.trim()))];
  for (const q of found.values()) {
    if (q.kind !== "person") continue;
    const own = people.filter((n) => sameName(q.label, n));
    q.name = [...(aka.get(q.place) ?? [])][0] ?? (own.length === 1 ? own[0] : undefined);
  }
  const out: Question[] = [];
  const part = (q: Question, key: string, items: QuestionItem[]) => {
    if (!items.length) return;
    const dates = items.map((i) => i.date).sort();
    out.push({ ...q, key, items, kop: items.reduce((sum, i) => sum + Math.abs(i.kop), 0), first: dates[0], last: dates[dates.length - 1] });
  };
  // Строки, похожие на записи владельца, это свой вопрос: там ответ почти всегда «да».
  // И свой вопрос у тех, что добавлены галочкой: тогда их не внесли, скорее всего, не зря
  const era = manualEra(state) ?? "";
  for (const q of found.values()) {
    const plain = q.items.filter((i) => !i.twin);
    const late = q.waiting ? plain : plain.filter((i) => i.date >= era);
    part(q, q.key, late);
    part({ ...q, old: true }, `${q.key}<`, plain.filter((i) => !late.includes(i)));
    part(q, `${q.key}=`, q.items.filter((i) => i.twin));
  }
  for (const q of maybe) part(q, `${q.key}=`, q.items.filter((i) => i.twin));
  const rank = (q: Question) => (q.waiting ? 0 : q.items[0].twin ? 1 : q.old ? 3 : 2);
  return out
    .filter((q) => q.waiting || q.kind !== "shop" || q.kop >= SMALL_KOP || q.items[0].twin)
    .sort((a, b) => rank(a) - rank(b) || b.kop - a.kop);
}

// «Остальное» и «Прочий доход» это не догадка, а её отсутствие
const real = (t: Target | undefined): Target | undefined =>
  !t || t.kind === "skip" || (t.kind === "op" && (t.category === MISC || t.category === OTHER_INCOME)) ? undefined : t;

const when = (i: { date: string; time?: string }) => `${i.date} ${i.time ?? ""}`;

function targetOfOp(o: Operation, accountId: string): Target {
  if (o.type === "transfer") return { kind: "transfer", otherId: (o.accountId === accountId ? o.toAccountId : o.accountId) ?? "", note: o.note };
  return { kind: "op", type: o.type, category: o.category, note: o.note };
}

// Другие операции того же места, записанные так же, как была эта. Поправили одну покупку,
// значит, скорее всего, надо поправить и остальные
export function sameHere(state: AppState, was: Operation): string[] {
  const links = Object.values(state.bankRows ?? {}).filter((l) => !l.off && l.kop !== undefined && l.to.startsWith("op:") && !l.to.includes(" "));
  const mine = links.find((l) => l.to === `op:${was.id}`);
  if (!mine || isNameless(mine.place)) return [];
  const ids = new Set(links.filter((l) => l.place === mine.place && Math.sign(l.kop!) === Math.sign(mine.kop!) && l.to !== mine.to).map((l) => l.to.slice(3)));
  return state.operations
    .filter((o) => ids.has(o.id) && !o.deleted && !o.recurringId && o.type === was.type && o.category === was.category && noteKey(o.note) === noteKey(was.note))
    .map((o) => o.id);
}

// ----- Наличные -----

const CASH_GAP = 500;

// Наличные сверили, а по записям их было больше или меньше. Банк их не видит, поэтому
// знает, что с ними стало, только владелец. У карт такую разницу объяснит выписка
export interface CashGap {
  accountId: string;
  amount: number; // минус ушло без записи, плюс появилось
  date: string; // запись ставим днём раньше сверки, тогда остаток от неё не сдвинется
}
export function cashGap(state: AppState): CashGap | null {
  const cash = state.accounts.find(isCash);
  const gap = cash && reconcileGap(state, cash.id);
  return gap && Math.abs(gap.amount) >= CASH_GAP ? { accountId: cash.id, amount: gap.amount, date: addDaysISO(gap.date, -1) } : null;
}

// Сколько операций не попало в учёт и ждёт ответа
export function waitingCount(state: AppState): number {
  const undone = new Set((state.bankImports ?? []).filter((i) => i.undone).map((i) => i.id));
  return Object.values(state.bankRows ?? {}).filter((l) => l.ask && !l.ok && !l.off && !undone.has(l.imp)).length;
}

// ----- Уже внесено -----

interface Free extends Move {
  accountId: string;
}

// Записи владельца, которых не показала ни одна выписка. Наличные не в счёт, на карте
// их и не должно быть
function freeMoves(state: AppState, links: [string, BankRow][]): Free[] {
  const taken = new Set(links.flatMap(([, l]) => (l.off ? [] : refsOf(l))));
  return state.accounts
    .filter((a) => !isCash(a))
    .flatMap((a) => movesOf(state, a.id).map((m) => ({ ...m, accountId: a.id })))
    .filter((m) => !taken.has(m.ref) && !/^(?:op|debt):bank-/.test(m.ref) && !/:bank-/.test(m.ref));
}

const TWIN_DAYS = 5;
const TWIN_KOP = 300000; // без похожего имени верим только крупной сумме
const ROUND = 100;

function twinText(list: Free[]): string {
  const [m] = list;
  if (m.ref.startsWith("debtpay:")) return `возврат долга, ${m.note}`;
  if (m.type === "debt") return `долг, ${m.note}`;
  if (m.type === "credit") return m.note;
  if (m.type === "transfer") return "перевод";
  return m.note.trim() || m.category;
}

// Как владелец зовёт человека из выписки. «Мария Т.» у банка это «Мама» в долгах,
// видно по тем строкам, которые уже связаны с её долгом
function nicknames(state: AppState, links: [string, BankRow][]): Map<string, Set<string>> {
  const person = new Map((state.debts ?? []).map((d) => [d.id, d.person.trim()]));
  const out = new Map<string, Set<string>>();
  for (const [, l] of links) {
    if (l.off) continue;
    for (const ref of refsOf(l)) {
      const name = /^debt(?:pay)?:([^:]+)/.exec(ref)?.[1];
      const who = name && person.get(name);
      if (who) out.set(l.place, (out.get(l.place) ?? new Set()).add(who));
    }
  }
  return out;
}

// Одна строка и одна запись. Или человеку отправили одной суммой, а внесли двумя
// записями, и наоборот. Чем ближе день и имя, тем раньше берём
function findTwins(questions: Question[], free: Free[], aka: Map<string, Set<string>>): void {
  const people = new Set(free.filter((m) => m.type === "debt").map((m) => m.note.trim()));
  const apart = (i: QuestionItem, m: Free) => Math.abs(dayDiff(i.date, m.date));
  const near = (i: QuestionItem, m: Free) => Math.sign(i.kop) === Math.sign(m.kop) && apart(i, m) <= TWIN_DAYS;
  const named = (q: Question, m: Free) => {
    const note = m.note.trim();
    if (!note) return false;
    if (q.kind === "person") return sameName(q.label, note) || Boolean(aka.get(q.place)?.has(note));
    return Math.max(similarity(q.place, note), similarity(q.label, note)) >= 0.7;
  };
  const found: { items: QuestionItem[]; moves: Free[]; w: number }[] = [];
  const add = (items: QuestionItem[], moves: Free[], w: number) =>
    found.push({ items, moves, w: w - Math.max(...items.flatMap((i) => moves.map((m) => apart(i, m)))) * 5 });
  for (const q of questions) {
    for (const i of q.items) {
      for (const m of free) {
        if (!near(i, m) || Math.abs(i.kop - m.kop) > ROUND) continue;
        const same = named(q, m);
        // у записи имя другого человека, это не она
        if (!same && (Math.abs(i.kop) < TWIN_KOP || (q.kind === "person" && people.has(m.note.trim())))) continue;
        add([i], [m], (same ? 50 : 0) + (i.accountId === m.accountId ? 3 : 0));
      }
    }
    if (q.kind !== "person") continue;
    for (const i of q.items) {
      const set = sums(free.filter((m) => near(i, m) && named(q, m)), i.kop, (m) => apart(i, m));
      if (set) add([i], set, 45);
    }
    for (const m of free) {
      const set = named(q, m) ? sums(q.items.filter((i) => near(i, m)), m.kop, (i) => apart(i, m)) : null;
      if (set) add(set, [m], 45);
    }
  }
  const used = new Set<Free>();
  for (const { items, moves } of found.sort((a, b) => b.w - a.w)) {
    if (items.some((i) => i.twin) || moves.some((m) => used.has(m))) continue;
    moves.forEach((m) => used.add(m));
    for (const i of items) i.twin = { refs: moves.map((m) => m.ref), text: twinText(moves), date: moves.map((m) => m.date).sort()[0] };
  }
}

// Две или три суммы, которые вместе дают нужную. Подходит несколько наборов, берём тот,
// что ближе по дням, а если и тут поровну, не угадываем
function sums<T extends { kop: number }>(list: T[], want: number, far: (x: T) => number): T[] | null {
  if (list.length < 2 || list.length > 12) return null;
  const out: { set: T[]; far: number }[] = [];
  const check = (set: T[]) => {
    if (Math.abs(set.reduce((s, x) => s + x.kop, 0) - want) <= ROUND * set.length) out.push({ set, far: set.reduce((s, x) => s + far(x), 0) });
  };
  for (let a = 0; a < list.length; a++)
    for (let b = a + 1; b < list.length; b++) {
      check([list[a], list[b]]);
      for (let c = b + 1; c < list.length; c++) check([list[a], list[b], list[c]]);
    }
  out.sort((x, y) => x.far - y.far);
  return out.length && (out.length === 1 || out[0].far < out[1].far) ? out[0].set : null;
}

// ----- Ответ -----

// answer null значит «записано верно». keys это ключи строк выписки
export function answerRows(state: AppState, keys: string[], answer: Answer | null, now: number, draft?: NewCredit): AppState {
  const links = state.bankRows ?? {};
  const imports = new Map((state.bankImports ?? []).map((i) => [i.id, i.accountId]));
  const rows = keys
    .flatMap((key) => {
      const link = links[key];
      const at = momentOfKey(key);
      const accountId = link && (link.ask?.acc ?? imports.get(link.imp));
      return link && at && accountId && !link.off && link.kop !== undefined ? [{ key, link, accountId, kop: link.kop, ...at }] : [];
    })
    .sort((a, b) => (when(a) < when(b) ? -1 : when(a) > when(b) ? 1 : 0));
  if (!rows.length) return state;
  const bankRows = { ...links };
  if (!answer) {
    for (const r of rows) if (r.link.to) bankRows[r.key] = { ...r.link, ok: true, at: now };
    return { ...state, bankRows, updatedAt: now };
  }

  const ledger = openLedger(state, state.accounts, draft ? [draft] : [], now);
  // прежнюю запись убираем до поиска месяца: освободившийся месяц подписки снова свободен
  for (const r of rows) if (r.link.add) refsOf(r.link).forEach((ref) => ledger.remove(ref));
  const months = answer.kind === "sub" && !answer.month ? monthsFor(rows.map((r) => ({ key: r.key, date: r.date, ruleId: answer.ruleId })), ledger) : null;
  const fresh = new Map<string, string[]>(); // счёт -> записи дня сверки
  const made = new Map<string, string[]>(); // загрузка -> кредиты, заведённые ответом
  for (const r of rows) {
    const { add: _was, prev: _old, ...rest } = r.link;
    const base: BankRow = { ...rest, ok: true, at: now };
    if (answer.kind === "skip") {
      bankRows[r.key] = { ...base, to: "" };
      continue;
    }
    if (answer.kind === "same") {
      bankRows[r.key] = { ...base, to: answer.refs.join(" ") };
      continue;
    }
    const before = ledger.opened.length;
    const label = r.link.ask?.label ?? labelOfPlace(r.link.place, r.kop > 0);
    const w = ledger.write({ key: r.key, date: r.date, time: r.time, kop: r.kop, accountId: r.accountId, label }, answer, months?.get(r.key));
    bankRows[r.key] = { ...base, to: w.to, ...w.extra };
    if (ledger.opened.length > before) made.set(r.link.imp, [...(made.get(r.link.imp) ?? []), ...ledger.opened.slice(before)]);
    // Банк назвал остаток на конец этого дня, и операция в нём уже учтена
    const day = state.accounts.find((a) => a.id === r.accountId);
    if (day && activeReconciliation(day)?.date === r.date) fresh.set(r.accountId, [...(fresh.get(r.accountId) ?? []), ...w.to.split(" ")]);
  }
  const accounts = state.accounts.map((a) => {
    const keysOfDay = fresh.get(a.id);
    if (!keysOfDay || !a.reconciled) return a;
    return { ...a, reconciled: { ...a.reconciled, dayKeys: [...new Set([...a.reconciled.dayKeys, ...keysOfDay])] }, updatedAt: now };
  });
  const bankImports = made.size
    ? state.bankImports?.map((i) => (made.has(i.id) ? { ...i, credits: [...(i.credits ?? []), ...made.get(i.id)!], updatedAt: now } : i))
    : state.bankImports;
  return { ...ledger.into(state), accounts, bankRows, ...(bankImports ? { bankImports } : {}), updatedAt: now };
}

// Передумал: возвращаем то, что было до ответа. Всё, что успело измениться рядом,
// остаётся
export function revertAnswer(state: AppState, before: AppState, after: AppState, now: number): AppState {
  type Item = { id: string; updatedAt?: number; deleted?: boolean };
  const back = <T extends Item>(cur: T[] | undefined, was: T[] | undefined, became: T[] | undefined): T[] | undefined => {
    const old = new Map((was ?? []).map((x) => [x.id, x]));
    const changed = new Map((became ?? []).filter((x) => old.get(x.id) !== x).map((x) => [x.id, x]));
    if (!changed.size) return cur;
    return cur?.map((x) => (!changed.has(x.id) ? x : old.has(x.id) ? { ...old.get(x.id)!, updatedAt: now } : { ...x, deleted: true, updatedAt: now }));
  };
  const bankRows = { ...state.bankRows };
  for (const [key, l] of Object.entries(after.bankRows ?? {})) {
    const was = before.bankRows?.[key];
    if (was && was !== l) bankRows[key] = { ...was, at: now };
  }
  // запись помнит, что её не трогали, по одинаковому времени со связью
  const same = new Map(Object.values(bankRows).flatMap((l) => (l.at === now && l.add && l.to.startsWith("op:") ? [[l.to.slice(3), true] as const] : [])));
  const operations = back(state.operations, before.operations, after.operations)!.map((o) => (same.has(o.id) && !o.deleted ? { ...o, updatedAt: now } : o));
  const debts = back(state.debts, before.debts, after.debts);
  return {
    ...state,
    operations,
    credits: back(state.credits, before.credits, after.credits) ?? [],
    ...(debts ? { debts } : {}),
    accounts: back(state.accounts, before.accounts, after.accounts)!,
    bankRows,
    ...(state.bankImports ? { bankImports: back(state.bankImports, before.bankImports, after.bankImports)! } : {}),
    updatedAt: now,
  };
}
