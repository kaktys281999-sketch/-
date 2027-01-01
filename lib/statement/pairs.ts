// Одни и те же деньги в двух выписках. Перевод с Яндекса в Сбер стоит расходом
// в одной и приходом в другой, в приложении это одна запись «перевод». Здесь же
// покупки, которые записали не на тот счёт.
import { AppState, BankRow, Operation } from "../types";
import { assign, dayDiff, minutesApart, Move } from "./match";
import { bankIdOf, isOwner, Owner, selfTransfer } from "./owner";
import { momentOfKey } from "./core";
import { isNameless, similarity } from "./places";
import type { Plan, PlanRow } from "./plan";

const DAY_MIN = 24 * 60;
// Перевод себе видно с одной стороны из двух: другой банк напечатал только сумму
const HINT_MIN = 3 * 60;
// Без единой подсказки, что перевод себе, верим только почти одновременным
const BLIND_MIN = 15;

const MOVABLE = new Set(["person", "own", "other"]);
const waiting = (r: PlanRow) => r.status === "new" || r.status === "old";
// Погашение кредитки своего же банка. В выписке карты это уход денег, в выписке
// кредитки приход
const repays = (r: PlanRow) => r.about.kind === "credit" && (r.about.card || /сплит/i.test(r.row.text));
const isCredit = (p: Plan) => p.statement.kind === "credit_card";

// Насколько строка похожа на перевод себе в банк второй стороны. null это «нет»
function evidence(r: PlanRow, bank0: string, otherBank: string, who: Owner): number | null {
  if (!MOVABLE.has(r.about.kind)) return null;
  // между счетами одного банка другой банк ни при чём
  if (r.about.inside && bank0 !== otherBank) return null;
  const self = selfTransfer(r.about, who);
  if (self === false) return null;
  const bank = bankIdOf(r.about.bank);
  if (bank && bank !== otherBank) return null;
  return (self ? 1 : 0) + (bank ? 1 : 0);
}

// Номер операции или реестра, одинаковый в двух выписках, это точно одни деньги
const CODE = /(?=[A-Z0-9]*\d{8})[A-Z0-9]{16,}/g;
function sameCode(a: PlanRow, b: PlanRow): boolean {
  const codes = new Set(a.row.text.match(CODE) ?? []);
  return codes.size > 0 && (b.row.text.match(CODE) ?? []).some((c) => codes.has(c));
}

function repayWeight(o: { r: PlanRow; plan: Plan }, i: { r: PlanRow; plan: Plan }): number | null {
  if (!isCredit(i.plan) || isCredit(o.plan) || o.plan.statement.bank !== i.plan.statement.bank) return null;
  const days = Math.abs(dayDiff(o.r.row.date, i.r.row.date));
  return days > 1 ? null : 4000 - days * 500 - Math.min(minutesApart(o.r.row, i.r.row) ?? 0, DAY_MIN) / 10;
}

function pairWeight(out: PlanRow, inn: PlanRow, outBank: string, inBank: string, who: Owner): number | null {
  if (sameCode(out, inn) && Math.abs(dayDiff(out.row.date, inn.row.date)) <= 5) return 9000;
  const a = evidence(out, outBank, inBank, who);
  const b = evidence(inn, inBank, outBank, who);
  if (a === null || b === null) return null;
  const known = a + b;
  const apart = minutesApart(out.row, inn.row);
  if (apart !== null) return apart <= (known > 1 ? DAY_MIN : known ? HINT_MIN : BLIND_MIN) ? 5000 - apart + known : null;
  const days = Math.abs(dayDiff(out.row.date, inn.row.date));
  // платёжка с расчётного счёта идёт до трёх дней, перевод с карты приходит сразу
  const slow = Boolean(out.row.side || inn.row.side);
  return days <= (known && slow ? 3 : 1) ? 3000 - days * 500 + known * 10 : null;
}

// Пары «ушло там, пришло здесь» среди ещё не узнанных строк. Запись заводит
// сторона, с которой ушло, вторая только ссылается на неё.
export function pairTransfers(plans: Plan[], who: Owner, apart: ReadonlySet<string>): void {
  const outs = new Map<number, { r: PlanRow; plan: Plan }[]>();
  const ins = new Map<number, { r: PlanRow; plan: Plan }[]>();
  for (const plan of plans) {
    for (const r of plan.rows) {
      const loan = r.row.kop < 0 ? repays(r) : isCredit(plan) && r.about.kind === "credit";
      if (!waiting(r) || !(loan || MOVABLE.has(r.about.kind))) continue;
      const map = r.row.kop < 0 ? outs : ins;
      const kop = Math.abs(r.row.kop);
      const list = map.get(kop);
      if (list) list.push({ r, plan });
      else map.set(kop, [{ r, plan }]);
    }
  }
  for (const [kop, from] of outs) {
    const to = ins.get(kop);
    if (!to) continue;
    const weights = from.map((o) =>
      to.map((i) =>
        o.plan === i.plan || apart.has(o.r.row.key)
          ? null
          : repays(o.r)
            ? repayWeight(o, i)
            : pairWeight(o.r, i.r, o.plan.statement.bank, i.plan.statement.bank, who)
      )
    );
    assign(weights).forEach((j, i) => {
      if (j < 0) return;
      const lead = from[i];
      const back = to[j];
      if (back.r.status === "new") lead.r.status = "new";
      lead.r.target = { kind: "transfer", otherId: back.plan.accountId, note: "" };
      lead.r.sure = true;
      lead.r.pair = { accountId: back.plan.accountId, key: back.r.row.key, lead: true };
      back.r.status = "pair";
      back.r.pair = { accountId: lead.plan.accountId, key: lead.r.row.key, lead: false };
    });
  }
}

// Перевод внесён руками и узнан в одной выписке, а в другой его строка осталась
// без записи: владелец ошибся днём или внёс один раз за два. Второй записи не надо
export function matchOtherSide(plans: Plan[], who: Owner, isTransfer: (ref: string) => boolean): void {
  for (const plan of plans) {
    for (const r of plan.rows) {
      if (!waiting(r) || r.pair || !MOVABLE.has(r.about.kind)) continue;
      for (const other of plans) {
        if (other === plan) continue;
        const found = other.rows.find((q) => {
          if (q.status !== "matched" || q.row.kop !== -r.row.kop || !q.refs.some(isTransfer)) return false;
          const [out, inn] = r.row.kop < 0 ? [r, q] : [q, r];
          const [a, b] = r.row.kop < 0 ? [plan, other] : [other, plan];
          const min = minutesApart(out.row, inn.row);
          return (min === null ? out.row.date === inn.row.date : min <= BLIND_MIN) && pairWeight(out, inn, a.statement.bank, b.statement.bank, who) !== null;
        });
        if (!found) continue;
        r.status = "matched";
        r.refs = found.refs;
        break;
      }
    }
  }
}

// ----- Вторая сторона уже записана прошлой загрузкой -----

// Файлы загружают и по одному. Т-Банк загрузили первым, и перевод «по номеру
// телефона» лёг в расходы. Или Сбер напечатал перевод себе без банка, и
// приложение угадало не тот счёт. Когда приходит выписка второй стороны, видно,
// откуда и куда шли деньги. Правим только запись, которую сделала сама загрузка
// и которую с тех пор не трогали.
export function joinEarlier(
  state: AppState,
  plans: Plan[],
  who: Owner,
  linkedBy: ReadonlyMap<string, ReadonlySet<string>>
): void {
  interface Free {
    o: Operation;
    place: string;
    anchor: string; // счёт, по выписке которого запись сделана
    sign: 1 | -1; // деньги на этом счёте прибавились или убавились
  }
  const free: Free[] = [];
  const ops = new Map(state.operations.map((o) => [o.id, o]));
  for (const l of Object.values(state.bankRows ?? {}) as BankRow[]) {
    if (l.off || !l.add || !l.to.startsWith("op:")) continue;
    const o = ops.get(l.to.slice(3));
    if (!o || o.deleted || o.recurringId || o.updatedAt !== l.at) continue;
    const by = linkedBy.get(l.to);
    if (!by || by.size !== 1) continue; // обе стороны уже нашлись
    const anchor = [...by][0];
    const out = o.type === "transfer" ? o.accountId === anchor : o.type !== "income";
    if (o.type === "credit_loan") continue;
    free.push({ o, place: l.place, anchor, sign: out ? -1 : 1 });
  }
  if (!free.length) return;
  const used = new Set<string>();
  for (const plan of plans) {
    for (const r of plan.rows) {
      if (r.status !== "new" || r.pair || !MOVABLE.has(r.about.kind)) continue;
      const self = selfTransfer(r.about, who);
      if (self === false) continue;
      let best: { f: Free; w: number } | null = null;
      for (const f of free) {
        if (used.has(f.o.id) || f.anchor === plan.accountId) continue;
        if (Math.sign(r.row.kop) === f.sign) continue;
        if (Math.round(f.o.amount * 100) !== Math.abs(r.row.kop)) continue;
        const mine = self === true || f.o.type === "transfer" || isOwner(f.place, who.name);
        const nameless = /^перевод|быстрых платежей|онлайн/.test(f.place);
        if (!mine && !nameless) continue;
        const min = minutesApart(r.row, f.o);
        const days = Math.abs(dayDiff(r.row.date, f.o.date));
        const ok = min !== null ? min <= (mine ? DAY_MIN : BLIND_MIN) : days <= (mine ? 3 : 0);
        if (!ok) continue;
        const w = min !== null ? 5000 - min : 1000 - days;
        if (!best || w > best.w) best = { f, w };
      }
      if (!best) continue;
      used.add(best.f.o.id);
      r.target = { kind: "join", opId: best.f.o.id, otherId: best.f.anchor };
      r.sure = true;
    }
  }
}

// Строка прошлой загрузки ещё ждёт ответа («Пополнение. Система быстрых платежей»), а
// сейчас пришла выписка второй стороны. Теперь видно, что это перевод себе, и спрашивать
// уже не о чем
export function joinWaiting(state: AppState, plans: Plan[], who: Owner): void {
  const wait = Object.entries(state.bankRows ?? {}).filter(([, l]) => l.ask && !l.ok && !l.off && l.kop !== undefined);
  if (!wait.length) return;
  const used = new Set<string>();
  for (const plan of plans) {
    for (const r of plan.rows) {
      if (r.status !== "new" || r.pair || r.target.kind === "join" || !MOVABLE.has(r.about.kind)) continue;
      const self = selfTransfer(r.about, who);
      if (self === false) continue;
      let best: { key: string; acc: string; w: number } | null = null;
      for (const [key, l] of wait) {
        if (used.has(key) || l.ask!.acc === plan.accountId || l.kop !== -r.row.kop) continue;
        const at = momentOfKey(key);
        if (!at) continue;
        const own = /^себе(?:,|$)/.test(l.place) || l.ask!.kind === "own" || isOwner(l.place, who.name);
        // имя другого человека на той стороне, значит, это не перевод себе
        if (!own && !isNameless(l.place) && !/^перевод ··/.test(l.place)) continue;
        const mine = self === true || own;
        const min = minutesApart(r.row, at);
        const days = Math.abs(dayDiff(r.row.date, at.date));
        if (!(min !== null ? min <= (mine ? DAY_MIN : BLIND_MIN) : days <= (mine ? 3 : 0))) continue;
        const w = min !== null ? 5000 - min : 1000 - days;
        if (!best || w > best.w) best = { key, acc: l.ask!.acc, w };
      }
      if (!best) continue;
      used.add(best.key);
      r.target = { kind: "transfer", otherId: best.acc, note: "" };
      r.sure = true;
      r.settles = best.key;
    }
  }
}

// ----- Записали не на тот счёт -----

// Покупка есть в выписке Сбера, а внесена на Яндекс, и в выписке Яндекса её
// нет. Запись не меняем, но и второй раз не добавляем.
export function matchElsewhere(plans: Plan[]): void {
  if (plans.length < 2) return;
  const edges: { r: PlanRow; m: Move; from: Plan; w: number }[] = [];
  for (const from of plans) {
    for (const m of from.onlyInApp) {
      if (m.type === "transfer" || m.time) continue;
      for (const plan of plans) {
        if (plan === from) continue;
        for (const r of plan.rows) {
          if (r.status !== "new" || r.pair) continue;
          if (Math.sign(r.row.kop) !== Math.sign(m.kop) || Math.abs(r.row.kop - m.kop) > 100) continue;
          const days = Math.abs(dayDiff(r.row.date, m.date));
          if (days > 1) continue;
          const like = m.note.trim()
            ? Math.max(similarity(r.about.place, m.note), similarity(r.about.label, m.note))
            : 0;
          // без похожего названия верим только крупной сумме в тот же день
          if (like < 0.7 && !(days === 0 && Math.abs(m.kop) >= 30000)) continue;
          edges.push({ r, m, from, w: like * 100 - days * 20 });
        }
      }
    }
  }
  edges.sort((a, b) => b.w - a.w);
  const usedRow = new Set<PlanRow>();
  const usedMove = new Set<Move>();
  for (const e of edges) {
    if (usedRow.has(e.r) || usedMove.has(e.m)) continue;
    usedRow.add(e.r);
    usedMove.add(e.m);
    e.r.status = "matched";
    e.r.refs = [e.m.ref];
    e.r.elsewhere = e.from.accountId;
  }
  for (const p of plans) p.onlyInApp = p.onlyInApp.filter((m) => !usedMove.has(m));
}
