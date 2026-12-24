// Что сделать с каждой строкой выписки, запись в данные и отмена.
//
// Правила, на которых всё стоит:
// - записи владельца не меняются, узнанная строка только запоминает связь;
// - повторная загрузка ничего не задваивает (связи state.bankRows и постоянные
//   id вида bank-<ключ строки>);
// - остаток счёта после загрузки равен исходящему остатку банка;
// - загрузку можно отменить целиком, остаток вернётся прежним.
import {
  Account,
  AppState,
  BankImport,
  BankRow,
  Credit,
  Operation,
  OpType,
  RecurringRule,
} from "../types";
import {
  activeReconciliation,
  creditInstallments,
  noteKey,
  reconcileAccount,
  subscriptionOpId,
} from "../calc";
import { monthKeyFromISO, shiftMonth } from "../format";
import { Statement, StatementRow } from "./parse";
import { Described, describe, findKnown, lower, MoveKind, placeKey, similarity } from "./places";
import { dayDiff, matchRows, Memory, memoryKey, Move, movesOf, PlaceMemory, remember, top } from "./match";

export type Target =
  | { kind: "op"; type: Exclude<OpType, "transfer">; category: string; note: string }
  | { kind: "transfer"; otherId: string; note: string }
  | { kind: "sub"; ruleId: string; month: string }
  | { kind: "credit"; creditId: string }
  | { kind: "skip" };

export type RowStatus =
  | "known" // разобрана в прошлой загрузке
  | "matched" // уже внесена руками
  | "old" // не внесена, но за время, когда учёт вёлся руками
  | "new"; // добавить

export interface PlanRow {
  row: StatementRow;
  about: Described;
  status: RowStatus;
  refs: string[]; // записи, которым строка соответствует
  target: Target;
  sure: boolean; // false, если категорию лучше спросить
  group: string; // одно место и одно направление денег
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
  hint?: string;
}

export interface Plan {
  accountId: string;
  statement: Statement;
  rows: PlanRow[];
  asks: AskGroup[];
  // до этого дня учёт вёлся руками: не найденное в нём показываем отдельно
  manualUntil: string | null;
  // записи за период выписки, которых в ней нет
  onlyInApp: Move[];
}

export interface Choices {
  groups: Record<string, Target>;
  rows: Record<string, Target>;
  includeOld: boolean;
}
export const NO_CHOICES: Choices = { groups: {}, rows: {}, includeOld: false };

const MISC = "Остальное / разное";
const OTHER_INCOME = "Прочий доход";

const toRub = (kop: number) => Math.round(kop) / 100;

export function refsOf(link: Pick<BankRow, "to">): string[] {
  return link.to.split(" ").filter(Boolean);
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
    // по чеку, разбитому на записи, категорию места не узнать
    const refs = refsOf(link);
    const move = refs.length === 1 ? byRef.get(refs[0]) : undefined;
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
function noteUses(state: AppState): { expense: NoteUse[]; income: NoteUse[] } {
  const acc = new Map<string, { labels: Map<string, number>; uses: Map<string, number>; income: boolean }>();
  for (const o of state.operations) {
    if (o.deleted || o.type === "transfer" || o.recurringId) continue;
    const key = noteKey(o.note ?? "");
    if (key.length < 2) continue;
    const income = o.type === "income";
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
    const score = Math.max(similarity(about.place, use.note), similarity(about.label, use.note));
    if (score < 0.8) continue;
    if (!best || score > best.score + 0.05 || (score > best.score - 0.05 && use.total > best.use.total)) {
      best = { use, score };
    }
  }
  return best;
}

// ----- Счёт второй стороны -----

const BANKS: [RegExp, RegExp][] = [
  [/сбер/, /сбер/],
  [/т-?банк|тинькофф|tinkoff|t-?bank/, /т-?банк|тинькофф|tinkoff/],
  [/альфа|alfa/, /альфа|alfa/],
  [/втб|vtb/, /втб/],
  [/озон|ozon/, /озон|ozon/],
  [/райф/, /райф/],
  [/яндекс|yandex/, /яндекс|yandex/],
];
function accountByBank(accounts: Account[], bank: string, exceptId: string): string | null {
  const b = lower(bank);
  for (const [inText, inName] of BANKS) {
    if (!inText.test(b)) continue;
    const acc = accounts.find(
      (a) => a.id !== exceptId && a.kind !== "credit_card" && inName.test(lower(a.name))
    );
    if (acc) return acc.id;
  }
  return null;
}

// «Иван Петрович И.» в переводе и «Иванов Иван Петрович» в шапке выписки
export function isOwner(personPlace: string, owner: string): boolean {
  const o = lower(owner).split(/\s+/).filter(Boolean);
  const p = lower(personPlace).split(/\s+/).filter(Boolean);
  if (o.length < 2 || p.length < 2) return false;
  const left = [...o];
  for (const w of p) {
    const bare = w.replace(/\.$/, "");
    const i = left.findIndex((x) => (bare.length > 1 ? x === bare : x.startsWith(bare)));
    if (i < 0) return false;
    left.splice(i, 1);
  }
  return true;
}

// ----- Подписки и кредит -----

function plannedDay(rule: RecurringRule, month: string): string {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  return `${month}-${String(Math.min(Math.max(1, rule.dayOfMonth || 1), last)).padStart(2, "0")}`;
}

function assignSubscriptions(state: AppState, accountId: string, st: Statement, rows: PlanRow[], memory: Memory): void {
  const live = new Set(state.operations.filter((o) => !o.deleted).map((o) => o.id));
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
    const paidFrom = monthKeyFromISO(st.from);
    const paidTo = monthKeyFromISO(st.to);
    for (let month = shiftMonth(paidFrom, -1); month <= shiftMonth(paidTo, 1); month = shiftMonth(month, 1)) {
      if (rule.startMonth && rule.startMonth > month) continue;
      if (live.has(subscriptionOpId(rule.id, month))) continue;
      const due = plannedDay(rule, month);
      for (const r of rows) {
        if (r.status !== "new" || r.row.kop >= 0) continue;
        const days = Math.abs(dayDiff(r.row.date, due));
        const sum = -r.row.kop / 100;
        const off = Math.abs(sum - rule.amount);
        const known = memory.get(r.group);
        const learned = known ? (known.rules.get(rule.id) ?? 0) / known.n : 0;
        const named = Math.max(similarity(r.about.place, rule.title), similarity(r.about.label, rule.title));
        let score = 0;
        if (learned >= 0.4 && days <= 14 && off <= rule.amount * 0.5) score = 100 + learned * 20;
        else if (off <= 1 && days <= 6 && (rule.accountId === accountId || named >= 0.8)) score = 70 + named * 20;
        else if (named >= 0.75 && days <= 12 && off <= rule.amount * 0.35) score = 60 + named * 10;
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

function assignCredits(state: AppState, rows: PlanRow[]): void {
  for (const c of state.credits ?? []) {
    if (c.deleted || c.payment <= 0) continue;
    let next = creditInstallments(c).paidCount;
    for (const r of rows) {
      if (r.status !== "new" || r.row.kop >= 0 || r.target.kind === "sub") continue;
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

// ----- Предложение для одной строки -----

function fromUse(use: string, note: string): Target | null {
  const [type, category, otherId] = use.split("|");
  if (type === "transfer") return otherId ? { kind: "transfer", otherId, note } : null;
  if (type === "debt" || type === "credit") return null;
  return { kind: "op", type: type as Exclude<OpType, "transfer">, category, note };
}

function suggest(
  state: AppState,
  accountId: string,
  st: Statement,
  r: PlanRow,
  known: PlaceMemory | undefined,
  uses: ReturnType<typeof noteUses>
): { target: Target; sure: boolean } {
  const { about, row } = r;
  const income = row.kop > 0;
  const op = (type: Exclude<OpType, "transfer">, category: string, note = about.label): Target => ({
    kind: "op",
    type,
    category,
    note,
  });
  const fallback = income ? op("income", OTHER_INCOME) : op("expense_personal", MISC);

  if (known) {
    const use = top(known.uses)!;
    const share = use.n / known.n;
    // привычная заметка, если это слова, а не случайное число
    const usual = [...known.notes].filter(([n]) => /\p{L}{2}/u.test(n)).sort((a, b) => b[1] - a[1])[0]?.[0];
    const own = about.kind === "own" || use.value.startsWith("transfer");
    const target = fromUse(use.value, usual ?? (own ? "" : about.label));
    if (target) {
      const enough = about.kind === "person" ? known.n >= 2 && share >= 0.75 : share >= 0.6;
      return { target, sure: enough };
    }
  }

  switch (about.kind) {
    case "own":
      break; // куда, спросим один раз
    case "cash": {
      const cash = state.accounts.find((a) => a.id === "cash" || lower(a.name) === "наличные");
      if (cash && cash.id !== accountId) {
        return { target: { kind: "transfer", otherId: cash.id, note: "" }, sure: true };
      }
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
      const card = /сплит/i.test(row.text)
        ? state.accounts.find((a) => a.kind === "credit_card" && /сплит/i.test(a.name))
        : undefined;
      if (card && !income) return { target: { kind: "transfer", otherId: card.id, note: "" }, sure: true };
      return {
        target: income ? op("credit_loan", "Получен кредит", "") : op("credit_loan", "Платёж по кредиту", ""),
        sure: false,
      };
    }
    case "person": {
      if (isOwner(about.place, st.owner)) {
        const other = about.bank ? accountByBank(state.accounts, about.bank, accountId) : null;
        if (other) return { target: { kind: "transfer", otherId: other, note: "" }, sure: true };
        break;
      }
      // «Ксения Ш.» у банка и «Ксения» в заметке. Елена и Элана это разные люди
      const like = likeNote(income ? uses.income : uses.expense, about);
      if (like && like.score >= 0.95) {
        return { target: op(like.use.type, like.use.category, like.use.note), sure: false };
      }
      // Приход подписываем одним именем, как владелец подписывает сам. По этой
      // подписи «Моя система» узнаёт заказчика, «Ольга П.» она бы не узнала.
      if (income) return { target: op("income", OTHER_INCOME, about.label.replace(/ \p{Lu}\.$/u, "")), sure: false };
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
      const dict = findKnown(row.text);
      if (dict) return { target: op(dict.type, dict.category, dict.label), sure: true };
    }
  }
  return { target: fallback, sure: false };
}

// ----- План -----

export function buildPlan(state: AppState, st: Statement, accountId: string): Plan {
  const links = state.bankRows ?? {};
  const memory = memoryFromLinks(state);
  const linked = new Set(
    Object.values(links)
      .filter((l) => !l.off)
      .flatMap(refsOf)
  );

  const rows: PlanRow[] = st.rows.map((row) => {
    const about = describe(row.text, row.kop);
    const link = links[row.key];
    const known = Boolean(link && !link.off);
    return {
      row,
      about,
      status: known ? "known" : "new",
      refs: known ? refsOf(link) : [],
      target: { kind: "skip" },
      sure: true,
      group: memoryKey(about.place, row.kop),
    };
  });

  const fresh = rows.filter((r) => r.status === "new");
  const moves = movesOf(state, accountId).filter(
    (m) => !linked.has(m.ref) && dayDiff(m.date, st.from) >= -3 && dayDiff(st.to, m.date) >= -3
  );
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

  // До какого дня учёт вёлся руками. Смотрим только при первой загрузке: потом
  // выписка и есть учёт, а отдельная ручная запись ничего не означает.
  const firstImport = !(state.bankImports ?? []).some((i) => !i.undone && i.accountId === accountId);
  let manualUntil: string | null = null;
  if (firstImport) {
    const manual = moves.filter((m) => !m.time && m.type !== "transfer" && m.date <= st.to).map((m) => m.date);
    const last = manual.sort()[manual.length - 1] ?? "";
    const before = fresh.filter((r) => r.row.date < last);
    const found = before.filter((r) => r.status === "matched").length;
    if (last && before.length && found / before.length >= 0.5) {
      manualUntil = last;
      for (const r of before) if (r.status === "new") r.status = "old";
    }
  }

  const uses = noteUses(state);
  const cache = new Map<string, { target: Target; sure: boolean }>();
  for (const r of rows) {
    if (r.status !== "new" && r.status !== "old") continue;
    let s = cache.get(r.group);
    if (!s) {
      s = suggest(state, accountId, st, r, memory.get(r.group), uses);
      cache.set(r.group, s);
    }
    r.target = s.target;
    r.sure = s.sure;
  }
  assignSubscriptions(state, accountId, st, rows, memory);
  assignCredits(state, rows);

  return {
    accountId,
    statement: st,
    rows,
    asks: askGroups(rows, memory),
    manualUntil,
    onlyInApp: moves.filter((m, j) => !usedMoves.has(j) && m.date >= st.from && m.date <= st.to),
  };
}

function askGroups(rows: PlanRow[], memory: Memory): AskGroup[] {
  const groups = new Map<string, AskGroup>();
  for (const r of rows) {
    if (r.status !== "new" || r.sure) continue;
    const g = groups.get(r.group);
    if (g) {
      g.count++;
      g.kop += Math.abs(r.row.kop);
      if (r.row.date < g.first) g.first = r.row.date;
      if (r.row.date > g.last) g.last = r.row.date;
      continue;
    }
    const known = memory.get(r.group);
    const debts = known ? [...known.uses].filter(([k]) => k.startsWith("debt|")).reduce((s, [, n]) => s + n, 0) : 0;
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
      ...(debts ? { hint: "раньше это было по долгам" } : {}),
    });
  }
  // сначала деньги, которые пришли, потом крупное
  return [...groups.values()].sort((a, b) => Number(b.income) - Number(a.income) || b.kop - a.kop);
}

export function targetOf(r: PlanRow, choices: Choices): Target {
  return choices.rows[r.row.key] ?? (r.target.kind === "sub" || r.target.kind === "credit" ? r.target : choices.groups[r.group] ?? r.target);
}

// Попадёт ли строка в учёт
export function isAdding(r: PlanRow, choices: Choices): boolean {
  if (r.status !== "new" && !(r.status === "old" && choices.includeOld)) return false;
  return targetOf(r, choices).kind !== "skip";
}

export interface PlanSummary {
  adding: number;
  matched: number;
  known: number;
  old: number;
  oldKop: number;
  expenseKop: number;
  incomeKop: number;
  subs: number;
  credits: number;
  transfers: number;
}
export function summarize(plan: Plan, choices: Choices): PlanSummary {
  const s: PlanSummary = {
    adding: 0,
    matched: 0,
    known: 0,
    old: 0,
    oldKop: 0,
    expenseKop: 0,
    incomeKop: 0,
    subs: 0,
    credits: 0,
    transfers: 0,
  };
  for (const r of plan.rows) {
    if (r.status === "matched") s.matched++;
    if (r.status === "known") s.known++;
    if (r.status === "old") {
      s.old++;
      s.oldKop += Math.abs(r.row.kop);
    }
    if (!isAdding(r, choices)) continue;
    s.adding++;
    const t = targetOf(r, choices);
    if (t.kind === "sub") s.subs++;
    if (t.kind === "credit") s.credits++;
    if (t.kind === "transfer") s.transfers++;
    if (t.kind === "sub" || (t.kind === "op" && (t.type === "expense_personal" || t.type === "expense_work"))) {
      s.expenseKop += Math.abs(r.row.kop);
    }
    if (t.kind === "op" && t.type === "income") s.incomeKop += Math.abs(r.row.kop);
  }
  return s;
}

// ----- Запись в данные -----

export const bankOpId = (key: string) => `bank-${key}`;

export function applyPlan(
  state: AppState,
  plan: Plan,
  choices: Choices,
  now: number,
  importId: string
): AppState {
  const { accountId, statement: st } = plan;
  const account = state.accounts.find((a) => a.id === accountId);
  if (!account) return state;

  const ops = new Map(state.operations.map((o) => [o.id, o]));
  const credits = new Map((state.credits ?? []).map((c) => [c.id, c]));
  const rules = new Map((state.recurring ?? []).map((r) => [r.id, r]));
  const accountIds = new Set(state.accounts.map((a) => a.id));
  const bankRows: Record<string, BankRow> = { ...(state.bankRows ?? {}) };
  let added = 0;
  let matched = 0;
  let skipped = 0;

  const link = (r: PlanRow, to: string, isNew: boolean) => {
    bankRows[r.row.key] = {
      to,
      place: r.about.place,
      imp: importId,
      at: now,
      ...(isNew ? { add: true } : {}),
    };
  };

  for (const r of plan.rows) {
    if (r.status === "known") continue;
    if (r.status === "matched") {
      link(r, r.refs.join(" "), false);
      matched++;
      continue;
    }
    if (!isAdding(r, choices)) {
      link(r, "", false);
      skipped++;
      continue;
    }
    const t = targetOf(r, choices);
    const amount = toRub(Math.abs(r.row.kop));
    const common = { date: r.row.date, amount, ...(r.row.time ? { time: r.row.time } : {}), updatedAt: now };
    const id = bankOpId(r.row.key);

    if (t.kind === "credit") {
      const c = credits.get(t.creditId);
      if (c && !c.deleted) {
        const payment = { id, date: r.row.date, amount, accountId };
        credits.set(c.id, {
          ...c,
          payments: [...c.payments.filter((p) => p.id !== id), payment],
          updatedAt: now,
        });
        link(r, `creditpay:${c.id}:${id}`, true);
        added++;
        continue;
      }
    }
    if (t.kind === "sub") {
      const rule = rules.get(t.ruleId);
      const subId = subscriptionOpId(t.ruleId, t.month);
      const exists = ops.get(subId);
      if (rule && (!exists || exists.deleted)) {
        ops.set(subId, {
          ...common,
          id: subId,
          type: rule.type,
          category: rule.category,
          accountId,
          note: rule.title || rule.note || "",
          recurringId: rule.id,
        });
        link(r, `op:${subId}`, true);
        added++;
        continue;
      }
    }
    if (t.kind === "transfer" && accountIds.has(t.otherId) && t.otherId !== accountId) {
      const out = r.row.kop < 0;
      ops.set(id, {
        ...common,
        id,
        type: "transfer",
        category: "",
        accountId: out ? accountId : t.otherId,
        toAccountId: out ? t.otherId : accountId,
        note: t.note,
      });
      link(r, `op:${id}`, true);
      added++;
      continue;
    }
    // Обычная запись. Сюда же попадает цель, которой больше нет (удалили счёт)
    const income = r.row.kop > 0;
    const plain =
      t.kind === "op"
        ? { type: t.type, category: t.category, note: t.note }
        : {
            type: (income ? "income" : "expense_personal") as OpType,
            category: income ? OTHER_INCOME : MISC,
            note: r.about.label,
          };
    ops.set(id, { ...common, id, accountId, ...plain });
    link(r, `op:${id}`, true);
    added++;
  }

  const next: AppState = {
    ...state,
    operations: [...ops.values()],
    credits: [...credits.values()],
    bankRows,
    updatedAt: now,
  };

  // Остаток равен исходящему остатку банка. Старая выписка не сбивает более
  // свежую сверку.
  const current = activeReconciliation(account);
  const reconcile = !current || current.date <= st.to;
  if (reconcile) {
    const fields = reconcileAccount(next, accountId, toRub(st.closingKop), st.to, now);
    next.accounts = next.accounts.map((a) => (a.id === accountId ? { ...a, ...fields, updatedAt: now } : a));
  }

  const record: BankImport = {
    id: importId,
    at: now,
    accountId,
    from: st.from,
    to: st.to,
    added,
    matched,
    skipped,
    closing: toRub(st.closingKop),
    ...(reconcile
      ? {
          before: {
            baseBalance: account.baseBalance,
            ...(account.reconciled ? { reconciled: account.reconciled } : {}),
          },
        }
      : {}),
    updatedAt: now,
  };
  next.bankImports = [...(state.bankImports ?? []), record];
  return next;
}

// Последняя действующая загрузка счёта: отменить можно только её, иначе
// остатки более поздних потеряли бы опору
export function lastImport(state: AppState, accountId?: string): BankImport | undefined {
  return (state.bankImports ?? [])
    .filter((i) => !i.undone && (!accountId || i.accountId === accountId))
    .sort((a, b) => b.at - a.at)[0];
}

export function undoImport(state: AppState, importId: string, now: number): AppState {
  const imp = (state.bankImports ?? []).find((i) => i.id === importId);
  if (!imp || imp.undone) return state;
  const removeOps = new Set<string>();
  const removePays = new Map<string, Set<string>>();
  const bankRows: Record<string, BankRow> = {};
  for (const [key, link] of Object.entries(state.bankRows ?? {})) {
    if (link.imp !== importId || link.off) {
      bankRows[key] = link;
      continue;
    }
    bankRows[key] = { ...link, off: true, at: now };
    if (!link.add) continue;
    if (link.to.startsWith("op:")) removeOps.add(link.to.slice(3));
    else if (link.to.startsWith("creditpay:")) {
      const rest = link.to.slice("creditpay:".length);
      const cut = rest.indexOf(":");
      const creditId = rest.slice(0, cut);
      const set = removePays.get(creditId) ?? new Set<string>();
      set.add(rest.slice(cut + 1));
      removePays.set(creditId, set);
    }
  }
  const operations = state.operations.map((o): Operation =>
    removeOps.has(o.id) && !o.deleted ? { ...o, deleted: true, updatedAt: now } : o
  );
  const credits = (state.credits ?? []).map((c): Credit => {
    const pays = removePays.get(c.id);
    return pays ? { ...c, payments: c.payments.filter((p) => !pays.has(p.id)), updatedAt: now } : c;
  });
  const accounts = state.accounts.map((a): Account => {
    // остаток возвращаем, только если после загрузки счёт заново не сверяли
    if (a.id !== imp.accountId || !imp.before || a.reconciled?.at !== imp.at) return a;
    const { reconciled: _set, ...rest } = a;
    return {
      ...rest,
      baseBalance: imp.before.baseBalance,
      ...(imp.before.reconciled ? { reconciled: imp.before.reconciled } : {}),
      updatedAt: now,
    };
  });
  return {
    ...state,
    accounts,
    operations,
    credits,
    bankRows,
    bankImports: (state.bankImports ?? []).map((i) =>
      i.id === importId ? { ...i, undone: true, updatedAt: now } : i
    ),
    updatedAt: now,
  };
}

// Для подсказок «Сводки»: за какой день есть учёт по основному счёту
export function accountedUntil(state: AppState): string | null {
  let last = "";
  for (const o of state.operations) {
    if (!o.deleted && !o.recurringId && o.date > last) last = o.date;
  }
  for (const i of state.bankImports ?? []) if (!i.undone && i.to > last) last = i.to;
  return last || null;
}

export { placeKey };
