// Что сделать с каждой строкой выписки. Файлов может быть несколько сразу, по
// одному на счёт: тогда перевод между своими счетами складывается из двух строк
// в одну запись.
//
// Правила, на которых всё стоит:
// - записи владельца не меняются, узнанная строка только запоминает связь;
// - повторная загрузка ничего не задваивает (связи state.bankRows и постоянные
//   id вида bank-<ключ строки>);
// - остаток счёта после загрузки равен исходящему остатку банка;
// - загрузку можно отменить целиком, остатки вернутся прежними;
// - непонятное само не добавляется. Строка ждёт ответа владельца (questions.ts).
// Запись в данные и отмена в apply.ts.
import { Account, AppState, BankRow, Debt, OpType, RecurringRule } from "../types";
import { accountBalanceAt, creditInstallments, debtOutstanding, noteKey, subscriptionOpId } from "../calc";
import { getCategorySign } from "../categories";
import { addDaysISO, monthKeyFromISO, shiftMonth } from "../format";
import { Gap, momentOfKey, Statement, StatementRow } from "./core";
import { Described, describeRow, findKnown, isNameless, lower, MoveKind, placeKey, sameName, similarity } from "./places";
import { dayDiff, matchRows, Memory, memoryKey, Move, movesOf, PlaceMemory, remember, top } from "./match";
import { accountByBank, bankIdOf, businessAccount, insideAccount, isBusiness, isOwner, nameByPhone, Owner, ownerOf, selfTransfer, toSelfPlace } from "./owner";
import { joinEarlier, joinWaiting, matchElsewhere, matchOtherSide, pairTransfers } from "./pairs";

export { isOwner, placeKey };

export type DebtAct =
  | "lend" // дал в долг
  | "back" // мне вернули
  | "borrow" // занял
  | "repay"; // вернул

export type Target =
  | { kind: "op"; type: Exclude<OpType, "transfer">; category: string; note: string }
  | { kind: "transfer"; otherId: string; note: string }
  // без месяца, когда владелец сказал «это аренда» про все строки сразу: месяц
  // тогда берётся по дню каждой
  | { kind: "sub"; ruleId: string; month?: string }
  | { kind: "credit"; creditId: string } // id из данных или из choices.credits
  | { kind: "debt"; act: DebtAct; person: string }
  // запись прошлой загрузки оказалась второй стороной этого перевода
  | { kind: "join"; opId: string; otherId: string }
  | { kind: "skip" };

export type RowStatus =
  | "known" // разобрана в прошлой загрузке
  | "matched" // уже внесена руками
  | "pair" // вторая сторона перевода, запись делает другая выписка
  | "old" // не внесена, но за время, когда учёт вёлся руками
  | "new"; // добавить

export interface PlanRow {
  row: StatementRow;
  about: Described;
  accountId: string;
  status: RowStatus;
  refs: string[]; // записи, которым строка соответствует
  target: Target;
  sure: boolean; // false, если категорию лучше спросить
  group: string; // одно место и одно направление денег
  pair?: { accountId: string; key: string; lead: boolean };
  elsewhere?: string; // запись нашлась на другом счёте
  undone?: boolean; // залог или отменённая покупка: деньги вернулись целиком
  // ключ строки прошлой загрузки, которая ждала ответа, а оказалась первой стороной
  // этого перевода
  settles?: string;
}

export interface AskGroup {
  key: string;
  label: string;
  kind: MoveKind;
  income: boolean;
  count: number;
  kop: number; // сумма без знака
  first: string; // даты первой и последней операции
  last: string;
  target: Target; // предложение
  accountIds: string[];
  hint?: string;
}

// Файл и счёт, к которому он относится. Счёта может ещё не быть, тогда его
// заведёт загрузка
export interface Part {
  statement: Statement;
  account: Account;
}

export interface Plan {
  accountId: string;
  account: Account;
  fresh: boolean; // счёта в приложении ещё нет
  statement: Statement;
  rows: PlanRow[];
  asks: AskGroup[];
  // до этого дня учёт вёлся руками: не найденное в нём показываем отдельно
  manualUntil: string | null;
  // записи за период выписки, которых в ней нет
  onlyInApp: Move[];
  missed: Gap | null; // дни между прошлой загрузкой и этой, их никто не показал
}

export interface Batch {
  plans: Plan[];
  asks: AskGroup[]; // вопросы по всем файлам вместе
}

// Кредит, который владелец заводит прямо при проверке
export interface NewCredit {
  id: string;
  name: string;
  payment: number;
  count: number;
  first: string; // день первого платежа (ISO)
  received?: number;
  accountId: string;
}

export interface Choices {
  groups: Record<string, Target>;
  rows: Record<string, Target>;
  includeOld: boolean;
  credits?: NewCredit[];
  // остаток, который ввёл владелец, когда банк его не печатает
  balances?: Record<string, { value: number; date: string }>;
}
export const NO_CHOICES: Choices = { groups: {}, rows: {}, includeOld: false };

const MISC = "Остальное / разное";
export const OTHER_INCOME = "Прочий доход";
const PROJECT_INCOME = "Проектные выплаты";

export function refsOf(link: Pick<BankRow, "to">): string[] {
  return link.to.split(" ").filter(Boolean);
}

export const bankOpId = (key: string) => `bank-${key}`;

function withAccounts(state: AppState, extra: Account[]): AppState {
  const ids = new Set(state.accounts.map((a) => a.id));
  const add = extra.filter((a) => !ids.has(a.id));
  return add.length ? { ...state, accounts: [...state.accounts, ...add] } : state;
}

// ----- Память о местах по прошлым загрузкам -----

function memoryFromLinks(state: AppState): Memory {
  const memory: Memory = new Map();
  const imports = new Map((state.bankImports ?? []).map((i) => [i.id, i]));
  const moves = new Map<string, Map<string, Move>>();
  for (const link of Object.values(state.bankRows ?? {})) {
    if (link.off || !link.to) continue;
    const accountId = imports.get(link.imp)?.accountId;
    if (!accountId) continue;
    let byRef = moves.get(accountId);
    if (!byRef) {
      byRef = new Map(movesOf(state, accountId).map((m) => [m.ref, m]));
      moves.set(accountId, byRef);
    }
    // по чеку, разбитому на записи, категорию места не узнать. Платёж, закрывший
    // несколько долгов, это по-прежнему один человек
    const refs = refsOf(link);
    const one = refs.length === 1 || refs.every((ref) => ref.startsWith("debtpay:"));
    const move = one ? byRef.get(refs[0]) : undefined;
    if (move) remember(memory, link.place, move);
  }
  return memory;
}

// Как владелец сам подписывал траты: заметка -> категория
interface NoteUse {
  note: string;
  type: Exclude<OpType, "transfer">;
  category: string;
  n: number;
  total: number;
}
type NoteUses = { expense: NoteUse[]; income: NoteUse[] };
function noteUses(state: AppState): NoteUses {
  const acc = new Map<string, { labels: Map<string, number>; uses: Map<string, number>; income: boolean }>();
  for (const o of state.operations) {
    if (o.deleted || o.type === "transfer" || o.recurringId) continue;
    const key = noteKey(o.note ?? "");
    if (key.length < 2) continue;
    // «Возврат долга мне» это приход, хотя тип записи не «доход»
    const income = getCategorySign(o.type, o.category) > 0;
    const id = `${income ? "+" : "-"}${key}`;
    const e = acc.get(id) ?? { labels: new Map(), uses: new Map(), income };
    e.labels.set(o.note.trim(), (e.labels.get(o.note.trim()) ?? 0) + 1);
    const use = `${o.type}|${o.category}`;
    e.uses.set(use, (e.uses.get(use) ?? 0) + 1);
    acc.set(id, e);
  }
  const expense: NoteUse[] = [];
  const income: NoteUse[] = [];
  for (const e of acc.values()) {
    const label = top(e.labels)!;
    const use = top(e.uses)!;
    const [type, category] = use.value.split("|");
    (e.income ? income : expense).push({
      note: label.value,
      type: type as NoteUse["type"],
      category,
      n: use.n,
      total: [...e.uses.values()].reduce((s, x) => s + x, 0),
    });
  }
  return { expense, income };
}

function likeNote(uses: NoteUse[], about: Described): { use: NoteUse; score: number } | null {
  let best: { use: NoteUse; score: number } | null = null;
  for (const use of uses) {
    // у человека сверяем имя, а не отчество: «Роман Борисович» это не «Боря»
    const score =
      about.kind === "person"
        ? sameName(about.label, use.note)
          ? 1
          : similarity(about.label.replace(/ \p{Lu}\.$/u, ""), use.note)
        : Math.max(similarity(about.place, use.note), similarity(about.label, use.note));
    if (score < 0.8) continue;
    if (!best || score > best.score + 0.05 || (score > best.score - 0.05 && use.total > best.use.total)) {
      best = { use, score };
    }
  }
  return best;
}

// ----- Когда учёт вели руками -----

// Последний день, до которого записи вносили каждый день, а не от случая к
// случаю: шесть и больше за неделю. Всё, что было раньше и не нашлось,
// показываем отдельно. После первой загрузки граница больше не двигается, учёт
// теперь ведёт выписка.
export function manualEra(state: AppState): string | null {
  const firstImport = [...(state.bankImports ?? [])].filter((i) => !i.undone).sort((a, b) => a.at - b.at)[0];
  const days = new Map<string, number>();
  for (const o of state.operations) {
    if (o.deleted || o.time || o.recurringId || o.type === "transfer" || o.accountId === "cash") continue;
    // записи загрузки и бота о ручном учёте не говорят
    if (/^(?:bank|bot)-/.test(o.id) || (firstImport && o.date > firstImport.to)) continue;
    days.set(o.date, (days.get(o.date) ?? 0) + 1);
  }
  const sorted = [...days.keys()].sort();
  for (let i = sorted.length - 1; i >= 0; i--) {
    const from = addDaysISO(sorted[i], -6);
    let n = 0;
    for (let j = i; j >= 0 && sorted[j] >= from; j--) n += days.get(sorted[j])!;
    if (n >= 6) return sorted[i];
  }
  return null;
}

// ----- Подписки и кредит -----

export function plannedDay(rule: RecurringRule, month: string): string {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  return `${month}-${String(Math.min(Math.max(1, rule.dayOfMonth || 1), last)).padStart(2, "0")}`;
}

const NEVER_SUB = new Set<MoveKind>(["own", "cash", "credit", "interest", "cashback", "refund", "fee"]);

// Строка, которой ещё нужно место: новая, не часть перевода
const open = (r: PlanRow) => r.status === "new" && !r.pair && !r.undone && !r.settles && r.target.kind !== "join";

function assignSubscriptions(state: AppState, rows: PlanRow[], from: string, to: string, memory: Memory): void {
  const live = new Set(state.operations.filter((o) => !o.deleted).map((o) => o.id));
  const candidates = rows.filter((r) => open(r) && r.row.kop < 0);
  const taken = new Set<PlanRow>();
  interface Option {
    row: PlanRow;
    ruleId: string;
    month: string;
    score: number;
  }
  const options: Option[] = [];
  for (const rule of state.recurring ?? []) {
    if (rule.deleted || rule.active === false || rule.kind !== "subscription") continue;
    const paidTo = shiftMonth(monthKeyFromISO(to), 1);
    for (let month = shiftMonth(monthKeyFromISO(from), -1); month <= paidTo; month = shiftMonth(month, 1)) {
      if (rule.startMonth && rule.startMonth > month) continue;
      if (live.has(subscriptionOpId(rule.id, month))) continue;
      const due = plannedDay(rule, month);
      for (const r of candidates) {
        const days = Math.abs(dayDiff(r.row.date, due));
        const sum = -r.row.kop / 100;
        const off = Math.abs(sum - rule.amount);
        const known = memory.get(r.group);
        const learned = known ? (known.rules.get(rule.id) ?? 0) / known.n : 0;
        // перевод себе, наличные и проценты подпиской не бывают, если только её
        // так и не платили раньше
        if (!learned && NEVER_SUB.has(r.about.kind)) continue;
        if (!learned && r.about.toSelf) continue;
        const named = Math.max(similarity(r.about.place, rule.title), similarity(r.about.label, rule.title));
        let score = 0;
        if (learned >= 0.4 && days <= 14 && off <= rule.amount * 0.5) score = 100 + learned * 20;
        else if (off <= 1 && days <= 6 && (rule.accountId === r.accountId || named >= 0.8)) score = 70 + named * 20;
        else if (named >= 0.75 && days <= 12 && off <= rule.amount * 0.35) score = 60 + named * 10;
        // налог и коммуналка каждый месяц на другую сумму, узнаём по имени
        else if (named >= 0.95 && days <= 14 && sum >= rule.amount * 0.3 && sum <= rule.amount * 2.5) score = 55;
        if (score) options.push({ row: r, ruleId: rule.id, month, score: score - days * 1.5 - (off / rule.amount) * 20 });
      }
    }
  }
  options.sort((a, b) => b.score - a.score);
  const closed = new Set<string>();
  for (const o of options) {
    const instance = `${o.ruleId}|${o.month}`;
    if (taken.has(o.row) || closed.has(instance)) continue;
    taken.add(o.row);
    closed.add(instance);
    o.row.target = { kind: "sub", ruleId: o.ruleId, month: o.month };
    o.row.sure = true;
  }
}

// Какой договор банка это какой кредит приложения. Видно по платежам, которые уже
// узнаны среди записей, и по прошлым загрузкам
function loansOf(state: AppState, rows: PlanRow[]): Map<string, string> {
  const alive = new Set((state.credits ?? []).filter((c) => !c.deleted).map((c) => c.id));
  const out = new Map<string, string>();
  const see = (place: string, to: string) => {
    const id = /(?:^| )creditpay:([^:]+):/.exec(to)?.[1];
    if (id && alive.has(id) && /^кредит ··/.test(place)) out.set(place, id);
  };
  for (const l of Object.values(state.bankRows ?? {})) if (!l.off) see(l.place, l.to);
  for (const r of rows) if (r.status === "matched") see(r.about.place, r.refs.join(" "));
  return out;
}

function assignCredits(state: AppState, rows: PlanRow[]): void {
  const byDate = [...rows].sort((a, b) => (a.row.date < b.row.date ? -1 : a.row.date > b.row.date ? 1 : 0));
  const loans = loansOf(state, rows);
  for (const r of byDate) {
    const creditId = r.about.loan ? loans.get(r.about.place) : undefined;
    if (!creditId || !open(r) || r.row.kop >= 0) continue;
    r.target = { kind: "credit", creditId };
    r.sure = true;
  }
  for (const c of state.credits ?? []) {
    if (c.deleted || c.payment <= 0) continue;
    let next = creditInstallments(c).paidCount;
    for (const r of byDate) {
      if (!open(r) || r.row.kop >= 0 || r.target.kind === "sub" || r.target.kind === "credit") continue;
      // договор уже известен как другой кредит
      if (r.about.loan && loans.has(r.about.place)) continue;
      if (next >= c.count) break;
      const due = c.paymentDates[next];
      if (!due) break;
      const sum = -r.row.kop / 100;
      const near = Math.abs(dayDiff(r.row.date, due)) <= 10;
      const exact = Math.abs(sum - c.payment) <= 1;
      if (near && (exact || (r.about.kind === "credit" && Math.abs(sum - c.payment) <= c.payment * 0.05))) {
        r.target = { kind: "credit", creditId: c.id };
        r.sure = true;
        next++;
      }
    }
  }
}

// ----- Долги -----

export function openDebts(debts: Debt[] | undefined, act: DebtAct, person: string): Debt[] {
  const direction = act === "back" ? "owed_to_me" : "i_owe";
  return (debts ?? [])
    .filter((d) => !d.deleted && d.direction === direction && d.person === person && debtOutstanding(d) > 0.005)
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

// Под каким именем этот человек записан в долгах: «Борис К.» это «Боря». Мама и
// бабушка по имени не узнаются, но помнятся по прошлым связям. Память нужна в обе
// стороны: занимал у мамы приходом, возвращает расходом.
export function debtPerson(state: AppState, about: Pick<Described, "kind" | "label" | "place">, memory?: Memory): string | null {
  const people = new Set((state.debts ?? []).filter((d) => !d.deleted).map((d) => d.person.trim()).filter(Boolean));
  for (const kop of [1, -1]) {
    const known = memory?.get(memoryKey(about.place, kop));
    if (!known) continue;
    for (const [note] of [...known.notes].sort((a, b) => b[1] - a[1])) if (people.has(note)) return note;
  }
  if (about.kind !== "person") return null;
  const same = [...people].filter((p) => sameName(about.label, p));
  return same.length === 1 ? same[0] : null;
}

function debtGuess(
  state: AppState,
  about: Described,
  kop: number,
  known: PlaceMemory | undefined,
  memory: Memory
): Target | null {
  const person = debtPerson(state, about, memory);
  if (!person) return null;
  const act: DebtAct = kop > 0 ? "back" : "repay";
  if (openDebts(state.debts, act, person).length) return { kind: "debt", act, person };
  // Открытого долга нет, но раньше почти всё с этим человеком было по долгам.
  // Кто у кого обычно занимает, видно по прошлым
  const past = (state.debts ?? []).filter((d) => !d.deleted && d.person.trim() === person);
  const before = known ? [...known.uses].filter(([k]) => k.startsWith("debt|")).reduce((sum, [, n]) => sum + n, 0) : 0;
  const habit = known ? before / known.n >= 0.6 : past.length >= 2;
  if (!habit) return null;
  const heBorrows = past.filter((d) => d.direction === "owed_to_me").length * 2 >= past.length;
  if (kop > 0) return { kind: "debt", act: heBorrows ? "back" : "borrow", person };
  return { kind: "debt", act: heBorrows ? "lend" : "repay", person };
}

// ----- Предложение для одной строки -----

function fromUse(use: string, note: string): Target | null {
  const [type, category, otherId] = use.split("|");
  if (type === "transfer") return otherId ? { kind: "transfer", otherId, note } : null;
  if (type === "debt" || type === "credit") return null;
  return { kind: "op", type: type as Exclude<OpType, "transfer">, category, note };
}

// Привычная заметка места, если это слова, а не случайное число. Одна странная
// подпись из девяти чужое место не назовёт, а «Снюс» и «снюс» это одно и то же
function usualNote(known: PlaceMemory): string | undefined {
  const same = new Map<string, { note: string; n: number; top: number }>();
  let all = 0;
  for (const [note, n] of known.notes) {
    if (!/\p{L}{2}/u.test(note)) continue;
    all += n;
    const e = same.get(noteKey(note)) ?? { note, n: 0, top: 0 };
    e.n += n;
    if (n > e.top) [e.note, e.top] = [note, n];
    same.set(noteKey(note), e);
  }
  const best = [...same.values()].sort((a, b) => b.n - a.n)[0];
  if (!best) return undefined;
  return best.n >= (best.n > 1 ? all : known.n) * 0.4 ? best.note : undefined;
}

function suggest(
  state: AppState,
  who: Owner,
  r: PlanRow,
  memory: Memory,
  uses: NoteUses,
  inside: string | null // второй счёт в том же банке
): { target: Target; sure: boolean } {
  const { about, row, accountId } = r;
  const known = memory.get(r.group);
  const income = row.kop > 0;
  const op = (type: Exclude<OpType, "transfer">, category: string, note = about.label): Target => ({
    kind: "op",
    type,
    category,
    note,
  });
  // на расчётный счёт платят заказчики
  const earned = row.side ? PROJECT_INCOME : OTHER_INCOME;
  const fallback = income ? op("income", earned) : op("expense_personal", MISC);
  const toAccount = (otherId: string, sure: boolean) => ({
    target: { kind: "transfer", otherId, note: "" } as Target,
    sure,
  });

  if (about.inside) return inside ? toAccount(inside, true) : { target: { kind: "skip" }, sure: false };
  if (selfTransfer(about, who)) {
    // «ИП Иванов Иван Петрович», значит, со своего расчётного
    const own = about.kind === "person" && about.business ? businessAccount(state.accounts, about.bank, accountId) : null;
    const other = own ?? (about.bank ? accountByBank(state.accounts, about.bank, accountId) : null);
    if (other) return toAccount(other, true);
  }

  // банк выдал кредит, который владелец уже завёл сам. Это не доход
  const loan = income && !row.side ? loanGiven(state, row.date, row.kop) : null;
  if (loan) return { target: op("credit_loan", "Получен кредит", loan), sure: true };

  // долг на расчётный счёт не возвращают
  const lends = (about.kind === "person" || about.kind === "other") && !(row.side && income);
  const debt = lends ? debtGuess(state, about, row.kop, known, memory) : null;
  if (debt) return { target: debt, sure: false };

  const nameless = isNameless(about.place);
  if (known) {
    const use = top(known.uses)!;
    const share = use.n / known.n;
    const usual = usualNote(known);
    const own = about.kind === "own" || use.value.startsWith("transfer");
    const target = fromUse(use.value, usual ?? (own ? "" : about.label));
    // под словом «Пополнение» сегодня может быть уже другой человек
    if (target && (!nameless || (known.n >= 3 && share >= 0.75))) {
      const enough = about.kind === "person" ? known.n >= 2 && share >= 0.75 && !vague(state, about, target, memory) : share >= 0.6;
      return { target, sure: enough && !nameless };
    }
  }

  switch (about.kind) {
    case "own":
      break; // куда, спросим один раз
    case "cash": {
      const cash = state.accounts.find((a) => a.id === "cash" || lower(a.name) === "наличные");
      if (cash && cash.id !== accountId) return toAccount(cash.id, true);
      break;
    }
    case "interest":
    case "cashback":
      return { target: op("income", OTHER_INCOME), sure: true };
    case "refund":
      return { target: income ? op("income", OTHER_INCOME) : fallback, sure: true };
    case "fee":
      return { target: op("expense_personal", MISC), sure: true };
    case "credit": {
      const cards = state.accounts.filter((a) => a.kind === "credit_card" && a.id !== accountId);
      const split = cards.find((a) => /сплит/i.test(a.name));
      const card = /сплит/i.test(row.text) || about.card ? (split ?? (cards.length === 1 ? cards[0] : undefined)) : undefined;
      if (card && !income) return toAccount(card.id, true);
      return {
        target: income ? op("credit_loan", "Получен кредит", "") : op("credit_loan", "Платёж по кредиту", ""),
        sure: false,
      };
    }
    case "person": {
      if (isOwner(about.place, who.name)) break; // себе, но банк не назван
      // «Зоя П.» у банка и «Зоя» в заметке. Похожие имена это разные люди
      const like = likeNote(income ? uses.income : uses.expense, about);
      if (like && like.score >= 0.95) {
        return { target: op(like.use.type, like.use.category, like.use.note), sure: false };
      }
      // Приход подписываем одним именем, как владелец подписывает сам. По этой
      // подписи «Моя система» узнаёт заказчика, «Ольга П.» она бы не узнала.
      if (income) return { target: op("income", earned, about.label.replace(/ \p{Lu}\.$/u, "")), sure: false };
      break;
    }
    default: {
      if (income) {
        const like = likeNote(uses.income, about);
        if (like) return { target: op(like.use.type, like.use.category, like.use.note), sure: false };
        break;
      }
      // привычная подпись владельца важнее словаря
      const like = likeNote(uses.expense, about);
      if (like && like.use.n / like.use.total >= 0.6) {
        return {
          target: op(like.use.type, like.use.category, like.use.note),
          sure: like.score >= 0.85 && (like.use.total >= 2 || about.kind === "shop"),
        };
      }
      const dict = findKnown(row.side ? row.side.name : row.text);
      if (dict) return { target: op(dict.type, dict.category, dict.label), sure: true };
      if (about.guess) return { target: op(about.guess.type, about.guess.category), sure: true };
    }
  }
  return { target: fallback, sure: false };
}

// «Остальное, Пётр» это не ответ, а его отсутствие. И человека, с которым были долги,
// каждый раз переспросим: сегодня за обед, а завтра снова в долг
function vague(state: AppState, about: Described, t: Target, memory: Memory): boolean {
  if (debtPerson(state, about, memory)) return true;
  if (t.kind !== "op" || (t.category !== MISC && t.category !== OTHER_INCOME)) return false;
  return !t.note.trim() || sameName(about.label, t.note) || noteKey(t.note) === noteKey(about.label);
}

// Кредит, который выдали в эти дни на эту сумму. Если тело кредита и так прибавляется
// к счёту, запись о нём уже есть
export function loanGiven(state: AppState, date: string, kop: number): string | null {
  const c = (state.credits ?? []).find(
    (x) => !x.deleted && !x.receivedAffectsBalance && Math.abs(Math.round(x.received * 100) - kop) <= 100 && Math.abs(dayDiff(date, x.receivedDate)) <= 3
  );
  return c ? c.name : null;
}

// Наличные внесли на карту, а по записям столько их не было. Значит, их кто-то дал, и
// это доход или долг, о котором учёт не знает
function checkCash(state: AppState, rows: PlanRow[]): void {
  const cash = state.accounts.find((a) => a.id === "cash" || lower(a.name) === "наличные");
  if (!cash) return;
  const isCash = (r: PlanRow) => r.status === "new" && r.target.kind === "transfer" && r.target.otherId === cash.id;
  const list = rows.filter(isCash).sort((a, b) => (a.row.date < b.row.date ? -1 : a.row.date > b.row.date ? 1 : a.row.kop - b.row.kop));
  let moved = 0; // снято и внесено в этой же загрузке
  for (const r of list) {
    const had = Math.round(accountBalanceAt(state, cash.id, r.row.date) * 100) + moved;
    if (r.row.kop > 0 && r.row.kop > Math.max(0, had) + SMALL_KOP) r.sure = false;
    else moved -= r.row.kop;
  }
}

// Такой суммы этому человеку ещё не отправляли и не получали от него
const FAR_MORE = 3;
const unusual = (r: PlanRow, known: PlaceMemory | undefined) =>
  r.about.kind === "person" && known !== undefined && Math.abs(r.row.kop) > SMALL_KOP && Math.abs(r.row.kop) > known.max * FAR_MORE;

// Перевод себе без названия банка. Счёт, чья выписка этот день уже показала,
// не подходит: там нашлась бы вторая строка. Не осталось никого, значит, деньги
// ушли за пределы учёта, и расходом это не считаем.
function elsewhereOfMine(state: AppState, plans: Plan[], r: PlanRow): Target {
  const day = r.row.date;
  const seen = new Set<string>([r.accountId]);
  for (const p of plans) if (p.statement.from <= day && day <= p.statement.to) seen.add(p.accountId);
  for (const i of state.bankImports ?? []) if (!i.undone && i.from <= day && day <= i.to) seen.add(i.accountId);
  const cash = (a: Account) => a.id === "cash" || lower(a.name) === "наличные";
  const left = state.accounts.filter((a) => a.kind !== "credit_card" && !cash(a) && !seen.has(a.id));
  if (!left.length) return { kind: "skip" };
  const business = r.about.business ? left.find(isBusiness) : undefined;
  if (business) return { kind: "transfer", otherId: business.id, note: "" };
  const uses = (id: string) => state.operations.filter((o) => !o.deleted && (o.accountId === id || o.toAccountId === id)).length;
  const best = [...left].sort((a, b) => uses(b.id) - uses(a.id))[0];
  return { kind: "transfer", otherId: best.id, note: "" };
}

// Самокат берёт залог и через час возвращает, отменённую покупку возвращают в тот
// же день. Это не доход и не трата, обе строки только запоминаем
const UNDO_DAYS = 3;
function skipDeposits(plans: Plan[]): void {
  for (const { rows } of plans) {
    const paid = rows.filter((r) => (r.status === "new" || r.status === "old") && !r.pair && r.row.kop < 0 && r.about.kind === "shop");
    for (const back of rows) {
      if ((back.status !== "new" && back.status !== "old") || back.pair || back.about.kind !== "refund") continue;
      const i = paid.findIndex((r) => {
        const days = dayDiff(back.row.date, r.row.date);
        return r.row.kop === -back.row.kop && r.about.place === back.about.place && r.status === back.status && days >= 0 && days <= UNDO_DAYS;
      });
      if (i < 0) continue;
      for (const r of [back, paid[i]]) {
        r.undone = true;
        r.target = { kind: "skip" };
        r.sure = true;
      }
      paid.splice(i, 1);
    }
  }
}

// Память говорит «это перевод с Яндекса», а выписка Яндекса за этот день есть, и
// такой строки в ней нет. Верим выписке. Край периода не в счёт: банк проводит
// перевод и на следующий день
function shownBy(plans: Plan[], r: PlanRow, otherId: string): boolean {
  const other = plans.find((p) => p.accountId === otherId);
  if (!other || otherId === r.accountId) return true;
  return dayDiff(r.row.date, other.statement.from) < 1 || dayDiff(other.statement.to, r.row.date) < 1;
}

function plainTarget(r: PlanRow): Target {
  const income = r.row.kop > 0;
  return {
    kind: "op",
    type: income ? "income" : "expense_personal",
    category: income ? OTHER_INCOME : MISC,
    note: r.about.label,
  };
}

// ----- Прошлые загрузки -----

// «Справка» и «Выписка по договору» печатают одну операцию по-разному, и ключи у
// неё разные. День есть в обоих документах, значит, строка, которой раньше не было,
// и строка, которой теперь нет, на одну сумму это одна операция. Возвращает прежний
// ключ для нового
function printedBefore(links: Record<string, BankRow>, mine: (l: BankRow) => boolean, st: Statement): Map<string, string> {
  const here = new Set(st.rows.map((r) => r.key));
  const gone = new Map<string, { key: string; time?: string }[]>();
  for (const [key, l] of Object.entries(links)) {
    if (l.off || l.kop === undefined || here.has(key) || !mine(l)) continue;
    const at = momentOfKey(key);
    if (!at || at.date < st.from || at.date > st.to) continue;
    const id = `${at.date}|${l.kop}`;
    gone.set(id, [...(gone.get(id) ?? []), { key, time: at.time }]);
  }
  const out = new Map<string, string>();
  for (const r of gone.size ? st.rows : []) {
    const list = gone.get(`${r.date}|${r.kop}`);
    if (!list || (links[r.key] && !links[r.key].off)) continue;
    const i = list.findIndex((g) => !g.time || !r.time || g.time === r.time);
    if (i >= 0) out.set(r.key, list.splice(i, 1)[0].key);
  }
  return out;
}

// Прошлая выписка кончилась раньше, чем началась эта
function missedSince(state: AppState, st: Statement, accountId: string): Gap | null {
  const past = (state.bankImports ?? []).filter((i) => !i.undone && i.accountId === accountId);
  const last = [...past].sort((a, b) => (a.to < b.to ? 1 : -1))[0];
  if (!last || last.to >= st.from) return null;
  const kop = last.closing === null || st.openingKop === null ? null : st.openingKop - Math.round(last.closing * 100);
  if (kop === 0 || (kop === null && dayDiff(st.from, last.to) < 2)) return null;
  return { from: last.to, to: st.from, kop };
}

// ----- План -----

export function buildPlan(state: AppState, statement: Statement, accountId: string): Plan {
  const account = state.accounts.find((a) => a.id === accountId) ?? { id: accountId, name: "", baseBalance: 0 };
  return buildBatch(state, [{ statement, account }]).plans[0];
}

// apart: ключи строк, про которые владелец сказал, что это не перевод себе
export function buildBatch(base: AppState, parts: Part[], apart: ReadonlySet<string> = new Set()): Batch {
  const state = withAccounts(base, parts.map((p) => p.account));
  const links = state.bankRows ?? {};
  const imports = new Map((state.bankImports ?? []).map((i) => [i.id, i.accountId]));
  // запись -> счета, по выпискам которых она уже узнана
  const linkedBy = new Map<string, Set<string>>();
  for (const l of Object.values(links)) {
    const accountId = l.off ? undefined : imports.get(l.imp);
    if (!accountId) continue;
    for (const ref of refsOf(l)) {
      const set = linkedBy.get(ref);
      if (set) set.add(accountId);
      else linkedBy.set(ref, new Set([accountId]));
    }
  }
  const memory = memoryFromLinks(state);
  const era = manualEra(state);

  const raw = nameByPhone(parts.map(({ statement }) => statement.rows.map((row) => describeRow(row, statement.bank))));
  const who = ownerOf(parts.map(({ statement }, i) => ({ statement, about: raw[i] })));
  const described = raw.map((about) => ({ about: about.map((d) => toSelfPlace(d, who)) }));

  const plans = parts.map(({ statement: st, account }, p): Plan => {
    const before = printedBefore(links, (l) => imports.get(l.imp) === account.id, st);
    const rows = st.rows.map((row, i): PlanRow => {
      const about = described[p].about[i];
      const link = links[before.get(row.key) ?? row.key];
      const known = Boolean(link && !link.off);
      return {
        row,
        about,
        accountId: account.id,
        status: known ? "known" : "new",
        refs: known ? refsOf(link) : [],
        target: { kind: "skip" },
        sure: true,
        group: memoryKey(about.place, row.kop),
      };
    });
    const fresh = rows.filter((r) => r.status === "new");
    const moves = movesOf(state, account.id)
      .filter((m) => dayDiff(m.date, st.from) >= -3 && dayDiff(st.to, m.date) >= -3)
      .flatMap((m) => {
        const by = linkedBy.get(m.ref);
        if (!by) return [m];
        // вторая сторона перевода ещё ждёт свою строку, остальное уже занято
        return !by.has(account.id) && m.type === "transfer" ? [{ ...m, mirror: true }] : [];
      });
    const matches = matchRows(
      fresh.map((r) => r.row),
      fresh.map((r) => r.about),
      moves,
      memory
    );
    const usedMoves = new Set<number>();
    for (const m of matches) {
      const r = fresh[m.row];
      r.status = "matched";
      r.refs = m.moves.map((j) => moves[j].ref);
      for (const j of m.moves) {
        usedMoves.add(j);
        if (m.how !== "sum" || m.moves.length === 1) remember(memory, r.about.place, moves[j]);
      }
    }
    return {
      accountId: account.id,
      account,
      fresh: !base.accounts.some((a) => a.id === account.id),
      statement: st,
      rows,
      asks: [],
      manualUntil: null,
      onlyInApp: moves.filter((m, j) => !usedMoves.has(j) && !m.mirror && m.date >= st.from && m.date <= st.to),
      missed: missedSince(state, st, account.id),
    };
  });

  matchElsewhere(plans);
  if (era) {
    for (const plan of plans) {
      for (const r of plan.rows) if (r.status === "new" && r.row.date < era) r.status = "old";
      if (plan.rows.some((r) => r.status === "old")) plan.manualUntil = era;
    }
  }
  pairTransfers(plans, who, apart);
  const transfers = new Set(state.operations.filter((o) => o.type === "transfer").map((o) => `op:${o.id}`));
  matchOtherSide(plans, who, (ref) => transfers.has(ref));
  joinEarlier(state, plans, who, linkedBy);
  joinWaiting(state, plans, who);

  const all = plans.flatMap((p) => p.rows);
  // Сбер знает, что это супермаркет, а Яндекс про то же место молчит
  const guesses = new Map(all.flatMap((r) => (r.about.guess ? [[r.about.place, r.about.guess] as const] : [])));
  for (const r of all) {
    const guess = r.about.guess ? undefined : guesses.get(r.about.place);
    if (guess && r.about.kind === "shop" && r.row.kop < 0) r.about = { ...r.about, guess };
  }
  skipDeposits(plans);
  const uses = noteUses(state);
  // счета, у которых есть своя выписка: перевод на них уже сложился бы в пару
  const taken = new Set(plans.map((p) => p.accountId));
  const cache = new Map<string, { target: Target; sure: boolean }>();
  for (const r of all) {
    if ((r.status !== "new" && r.status !== "old") || r.pair || r.undone || r.settles || r.target.kind === "join") continue;
    const key = `${r.accountId}|${r.group}|${r.about.bank ?? ""}`;
    let s = cache.get(key);
    if (!s) {
      const bank = plans.find((p) => p.accountId === r.accountId)!.statement.bank;
      s = suggest(state, who, r, memory, uses, insideAccount(state.accounts, bank, taken));
      cache.set(key, s);
    }
    // себе, но куда, банк не напечатал: зависит от дня, поэтому не в кеше
    if (!s.sure && !r.about.inside && selfTransfer(r.about, who)) {
      const named = r.about.bank ? bankIdOf(r.about.bank) || r.about.toSelf : null;
      // банк назван, а счёта в нём нет: деньги ушли из учёта. Как такие переводы
      // записывали раньше, уже подсказала память
      if (!named) s = { target: elsewhereOfMine(state, plans, r), sure: false };
      else if (s.target.kind === "op" && !memory.has(r.group)) s = { target: { kind: "skip" }, sure: false };
    }
    if (s.target.kind === "transfer" && !shownBy(plans, r, s.target.otherId)) {
      s = { target: r.about.toSelf ? { kind: "skip" } : plainTarget(r), sure: false };
    }
    r.target = s.target;
    r.sure = s.sure && !unusual(r, memory.get(r.group));
  }
  checkCash(state, all);
  const from = parts.map((p) => p.statement.from).sort()[0] ?? "";
  const to = parts.map((p) => p.statement.to).sort().slice(-1)[0] ?? "";
  if (from && to) assignSubscriptions(state, all, from, to, memory);
  assignCredits(state, all);

  quietSmall(all);
  for (const plan of plans) plan.asks = askGroups(plan.rows);
  return { plans, asks: plans.length === 1 ? plans[0].asks : askGroups(all) };
}

// Незнакомый ларёк, где за всё время оставили меньше тысячи, вопроса не стоит. Это
// ложится в «Остальное», поправить можно в списке. Про людей спросим всегда, там
// бывает долг
const SMALL_KOP = 100000;
const QUIET = new Set<MoveKind>(["shop", "other"]);
function quietSmall(rows: PlanRow[]): void {
  const total = new Map<string, number>();
  const small = (r: PlanRow) =>
    r.status === "new" && !r.sure && !r.about.toSelf && r.row.kop < 0 && QUIET.has(r.about.kind) && r.target.kind === "op";
  for (const r of rows) if (small(r)) total.set(r.group, (total.get(r.group) ?? 0) - r.row.kop);
  for (const r of rows) if (small(r) && total.get(r.group)! < SMALL_KOP) r.sure = true;
}

function askGroups(rows: PlanRow[]): AskGroup[] {
  const groups = new Map<string, AskGroup>();
  for (const r of rows) {
    if (r.status !== "new" || r.sure) continue;
    const g = groups.get(r.group);
    if (g) {
      g.count++;
      g.kop += Math.abs(r.row.kop);
      if (r.row.date < g.first) g.first = r.row.date;
      if (r.row.date > g.last) g.last = r.row.date;
      if (!g.accountIds.includes(r.accountId)) g.accountIds.push(r.accountId);
      continue;
    }
    groups.set(r.group, {
      key: r.group,
      label: r.about.label,
      kind: r.about.kind,
      income: r.row.kop > 0,
      count: 1,
      kop: Math.abs(r.row.kop),
      first: r.row.date,
      last: r.row.date,
      target: r.target,
      accountIds: [r.accountId],
    });
  }
  // сначала деньги, которые пришли, потом крупное
  return [...groups.values()].sort((a, b) => Number(b.income) - Number(a.income) || b.kop - a.kop);
}

// Подписка, платёж по кредиту и вторая сторона перевода узнаны по этой строке, а
// не по месту: общий ответ про место их не меняет
export function isFixed(r: PlanRow): boolean {
  return r.target.kind === "sub" || r.target.kind === "credit" || r.target.kind === "join";
}

export function targetOf(r: PlanRow, choices: Choices): Target {
  if (r.pair) return r.target;
  const own = choices.rows[r.row.key];
  if (own) return own;
  if (isFixed(r)) return r.target;
  return choices.groups[r.group] ?? r.target;
}

// Непонятная строка без ответа. В учёт не идёт, о ней спросим. Ответ про место
// относится к тем строкам, которые были в вопросе. Старые, из времени ручного учёта, в
// него не входили, у них вопрос свой
export function isWaiting(r: PlanRow, choices: Choices): boolean {
  if (r.sure || r.pair || isFixed(r) || choices.rows[r.row.key]) return false;
  if (r.status === "old") return choices.includeOld;
  return r.status === "new" && !choices.groups[r.group];
}

// Попадёт ли строка в учёт отдельной записью
export function isAdding(r: PlanRow, choices: Choices): boolean {
  if (r.status !== "new" && !(r.status === "old" && choices.includeOld)) return false;
  return !isWaiting(r, choices) && targetOf(r, choices).kind !== "skip";
}

export interface PlanSummary {
  adding: number;
  matched: number;
  known: number;
  pairs: number; // переводов между счетами, сложенных из двух выписок
  old: number;
  oldKop: number;
  expenseKop: number;
  incomeKop: number;
  subs: number;
  credits: number;
  transfers: number;
  asking: number; // ждут ответа и не добавятся
}
export function summarize(what: Batch | Pick<Plan, "rows">, choices: Choices): PlanSummary {
  const rows = "plans" in what ? what.plans.flatMap((p) => p.rows) : what.rows;
  const s: PlanSummary = {
    adding: 0,
    matched: 0,
    known: 0,
    pairs: 0,
    old: 0,
    oldKop: 0,
    expenseKop: 0,
    incomeKop: 0,
    subs: 0,
    credits: 0,
    transfers: 0,
    asking: 0,
  };
  for (const r of rows) {
    if (isWaiting(r, choices)) s.asking++;
    if (r.status === "matched") s.matched++;
    if (r.status === "known") s.known++;
    if (r.status === "old") {
      s.old++;
      s.oldKop += Math.abs(r.row.kop);
    }
    if (!isAdding(r, choices)) continue;
    s.adding++;
    const t = targetOf(r, choices);
    if (r.pair?.lead) s.pairs++;
    if (t.kind === "sub") s.subs++;
    if (t.kind === "credit") s.credits++;
    if (t.kind === "transfer" || t.kind === "join") s.transfers++;
    if (t.kind === "sub" || (t.kind === "op" && (t.type === "expense_personal" || t.type === "expense_work"))) {
      s.expenseKop += Math.abs(r.row.kop);
    }
    if (t.kind === "op" && t.type === "income") s.incomeKop += Math.abs(r.row.kop);
  }
  return s;
}
