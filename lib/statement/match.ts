// Какие строки выписки уже внесены руками. В записях суммы целыми рублями, у
// банка с копейками, день бывает сдвинут, одинаковых сумм много (автобус по
// 55 ₽), поэтому ищем лучшее сопоставление сразу для всей группы похожих, а не
// берём первую подходящую запись.
import { AppState, Operation, OpType } from "../types";
import { accountDeltas } from "../calc";
import { StatementRow } from "./parse";
import { Described, similarity } from "./places";

// Движение денег по счёту, уже записанное в приложении
export interface Move {
  ref: string; // op:<id>, debt:<id>, debtpay:<долг>:<платёж>, creditpay:<кредит>:<платёж>
  date: string;
  kop: number;
  type: OpType | "debt" | "credit";
  category: string;
  note: string;
  otherId?: string; // второй счёт перевода
  ruleId?: string;
  time?: string;
  // перевод, записанный по выписке другого счёта: здесь его вторая сторона,
  // время в двух банках расходится на минуты
  mirror?: boolean;
}

const DAY = 86400000;
export function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY);
}

export function movesOf(state: AppState, accountId: string): Move[] {
  const ops = new Map<string, Operation>(state.operations.map((o) => [`op:${o.id}`, o]));
  const debts = new Map((state.debts ?? []).map((d) => [d.id, d]));
  const credits = new Map((state.credits ?? []).map((c) => [c.id, c]));
  const out: Move[] = [];
  for (const d of accountDeltas(state, accountId)) {
    const base = { ref: d.key, date: d.date, kop: Math.round(d.delta * 100) };
    const op = ops.get(d.key);
    if (op) {
      out.push({
        ...base,
        type: op.type,
        category: op.category,
        note: op.note ?? "",
        ...(op.type === "transfer"
          ? { otherId: op.accountId === accountId ? op.toAccountId : op.accountId }
          : {}),
        ...(op.recurringId ? { ruleId: op.recurringId } : {}),
        ...(op.time ? { time: op.time } : {}),
      });
      continue;
    }
    const [kind, id] = d.key.split(":");
    if (kind === "debt" || kind === "debtpay") {
      out.push({ ...base, type: "debt", category: "", note: debts.get(id)?.person ?? "" });
    } else if (kind === "credit" || kind === "creditpay") {
      out.push({ ...base, type: "credit", category: id, note: credits.get(id)?.name ?? "" });
    } else {
      out.push({ ...base, type: "transfer", category: "", note: "" }); // старые переводы
    }
  }
  return out;
}

// ----- Что известно о месте по прошлым записям -----

export interface PlaceMemory {
  n: number;
  // «тип|категория|второй счёт» -> сколько раз
  uses: Map<string, number>;
  notes: Map<string, number>;
  rules: Map<string, number>;
  max: number; // самая большая сумма в копейках
}
export type Memory = Map<string, PlaceMemory>;

export function useKey(m: Pick<Move, "type" | "category" | "otherId">): string {
  return `${m.type}|${m.type === "credit" ? "" : m.category}|${m.otherId ?? ""}`;
}

// Приход и расход у одного человека это разные истории
export function memoryKey(place: string, kop: number): string {
  return `${kop > 0 ? "+" : "-"}${place}`;
}

export function remember(memory: Memory, place: string, move: Move): void {
  const key = memoryKey(place, move.kop);
  let m = memory.get(key);
  if (!m) {
    m = { n: 0, uses: new Map(), notes: new Map(), rules: new Map(), max: 0 };
    memory.set(key, m);
  }
  m.n++;
  m.max = Math.max(m.max, Math.abs(move.kop));
  const add = (map: Map<string, number>, k: string) => map.set(k, (map.get(k) ?? 0) + 1);
  add(m.uses, useKey(move));
  if (move.note.trim()) add(m.notes, move.note.trim());
  if (move.ruleId) add(m.rules, move.ruleId);
}

export function top(map: Map<string, number>): { value: string; n: number } | null {
  let best: { value: string; n: number } | null = null;
  for (const [value, n] of map) if (!best || n > best.n) best = { value, n };
  return best;
}

// ----- Сопоставление -----

export interface Match {
  row: number;
  moves: number[]; // обычно одна запись, при разбитой покупке несколько
  how: "same" | "sum" | "close";
}

const TOLERANCE = 100; // рубль: суммы вносились целыми
const MAX_DAYS = 3;
const DAY_COST = [0, 8, 18, 30];

function kindFits(d: Described, m: Move): number {
  const transfer = m.type === "transfer";
  switch (d.kind) {
    case "own":
      return transfer ? 30 : -35;
    case "cash":
      return transfer ? 25 : -10;
    case "shop":
      return transfer ? -45 : m.type === "debt" ? -20 : 0;
    case "credit":
      return m.type === "credit" || transfer ? 30 : -5;
    case "person":
      return m.type === "debt" ? 8 : 0;
    default:
      return 0;
  }
}

function pairScore(row: StatementRow, d: Described, m: Move, memory: Memory): number | null {
  if (Math.sign(row.kop) !== Math.sign(m.kop)) return null;
  const days = Math.abs(dayDiff(row.date, m.date));
  const diff = Math.abs(row.kop - m.kop);
  if (m.mirror) {
    if (d.kind === "shop" || diff > TOLERANCE || days > MAX_DAYS) return null;
    const apart = minutesApart(row, m);
    if (apart === null) return 150 - DAY_COST[days] * 2;
    return apart <= 24 * 60 ? 190 - apart / 20 : null;
  }
  // та же операция из прошлой загрузки, банк уточнил сумму или описание
  const sameMoment = Boolean(m.time) && m.time === row.time && days === 0;
  if (sameMoment && diff <= Math.abs(row.kop) * 0.25) return 200 - diff / 100;
  if (days > MAX_DAYS || diff > TOLERANCE) return null;
  // запись из прошлой загрузки со своим временем это другая операция
  if (m.time && row.time && m.time !== row.time) return null;

  let score = 100 - DAY_COST[days] - (diff / 100) * 5 + kindFits(d, m);
  const known = memory.get(memoryKey(d.place, row.kop));
  if (known) {
    const share = (known.uses.get(useKey(m)) ?? 0) / known.n;
    score += share > 0 ? 18 * share : known.n >= 3 ? -22 : 0;
    if (m.note.trim() && known.notes.has(m.note.trim())) score += 12;
  }
  if (m.note.trim()) {
    const like = Math.max(similarity(d.place, m.note), similarity(d.label, m.note));
    score += like >= 0.7 ? 26 * like : 0;
  }
  return score;
}

const MIN_SCORE = 45;

// Сколько минут между двумя событиями, null если у одного нет времени
export function minutesApart(
  a: { date: string; time?: string },
  b: { date: string; time?: string }
): number | null {
  if (!a.time || !b.time) return null;
  const at = (x: { date: string; time?: string }) => Date.parse(`${x.date}T${x.time}:00Z`) / 60000;
  return Math.abs(at(a) - at(b));
}

// Венгерский алгоритм: наибольшая сумма очков, строка может остаться без пары.
// weights[i][j] это очки пары или null. Возвращает для строки i столбец или -1.
export function assign(weights: (number | null)[][]): number[] {
  const n = weights.length;
  if (!n) return [];
  const m = weights[0].length;
  const width = m + n; // последние n столбцов это «без пары»
  const BIG = 1e6;
  const cost = (i: number, j: number): number => {
    if (j < m) {
      const w = weights[i][j];
      return w === null ? BIG : -w;
    }
    return j - m === i ? 0 : BIG;
  };
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(width + 1).fill(0);
  const p = new Array<number>(width + 1).fill(0);
  const way = new Array<number>(width + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(width + 1).fill(Infinity);
    const used = new Array<boolean>(width + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= width; j++) {
        if (used[j]) continue;
        const cur = cost(i0 - 1, j - 1) - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= width; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0);
  }
  const res = new Array<number>(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j] > 0 && weights[p[j] - 1][j - 1] !== null) res[p[j] - 1] = j - 1;
  return res;
}

// Пары «строка, запись» по всем группам, где они вообще могут пересекаться
function assignAll(
  rows: StatementRow[],
  described: Described[],
  moves: Move[],
  memory: Memory
): Map<number, number> {
  const byDay = new Map<string, number[]>();
  moves.forEach((m, j) => {
    const list = byDay.get(m.date);
    if (list) list.push(j);
    else byDay.set(m.date, [j]);
  });
  const edges: { i: number; j: number; w: number }[] = [];
  rows.forEach((r, i) => {
    const base = Date.parse(`${r.date}T00:00:00Z`);
    for (let d = -MAX_DAYS; d <= MAX_DAYS; d++) {
      const day = new Date(base + d * DAY).toISOString().slice(0, 10);
      for (const j of byDay.get(day) ?? []) {
        const w = pairScore(r, described[i], moves[j], memory);
        if (w !== null && w >= MIN_SCORE) edges.push({ i, j, w });
      }
    }
  });
  // связные группы, каждая решается отдельно
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let c = x;
    while (parent.get(c) !== r) {
      const next = parent.get(c)!;
      parent.set(c, r);
      c = next;
    }
    return r;
  };
  for (const e of edges) {
    for (const k of [`r${e.i}`, `m${e.j}`]) if (!parent.has(k)) parent.set(k, k);
    parent.set(find(`r${e.i}`), find(`m${e.j}`));
  }
  const groups = new Map<string, typeof edges>();
  for (const e of edges) {
    const g = find(`r${e.i}`);
    const list = groups.get(g);
    if (list) list.push(e);
    else groups.set(g, [e]);
  }
  const result = new Map<number, number>();
  for (const list of groups.values()) {
    const is = [...new Set(list.map((e) => e.i))];
    const js = [...new Set(list.map((e) => e.j))];
    const ri = new Map(is.map((x, k) => [x, k]));
    const cj = new Map(js.map((x, k) => [x, k]));
    const weights: (number | null)[][] = is.map(() => js.map(() => null));
    for (const e of list) weights[ri.get(e.i)!][cj.get(e.j)!] = e.w;
    assign(weights).forEach((j, i) => {
      if (j >= 0) result.set(is[i], js[j]);
    });
  }
  return result;
}

// Однозначные пары: у строки одна подходящая запись и у записи одна строка,
// день тот же или соседний. На них учимся до общего сопоставления.
function unambiguous(rows: StatementRow[], moves: Move[]): [number, number][] {
  const fits = (r: StatementRow, m: Move) =>
    Math.sign(r.kop) === Math.sign(m.kop) &&
    Math.abs(r.kop - m.kop) <= TOLERANCE &&
    Math.abs(dayDiff(r.date, m.date)) <= 1;
  const byRow = rows.map((r) => moves.flatMap((m, j) => (fits(r, m) ? [j] : [])));
  const byMove = moves.map(() => 0);
  for (const list of byRow) for (const j of list) byMove[j]++;
  return byRow.flatMap((list, i) =>
    list.length === 1 && byMove[list[0]] === 1 ? [[i, list[0]] as [number, number]] : []
  );
}

// Наборы от 2 до 4 элементов, дающие нужную сумму. Больше двух разных ответов
// не ищем: если вариантов несколько, угадывать нельзя.
function sumSets(target: number, values: { id: number; kop: number }[]): number[][] {
  const found: number[][] = [];
  const walk = (start: number, left: number, picked: number[]) => {
    if (found.length > 1) return;
    if (picked.length >= 2 && Math.abs(left) <= TOLERANCE * picked.length) {
      found.push([...picked]);
      return;
    }
    if (picked.length === 4) return;
    for (let k = start; k < values.length; k++) {
      walk(k + 1, left - values[k].kop, [...picked, values[k].id]);
    }
  };
  walk(0, target, []);
  return found;
}

export function matchRows(
  rows: StatementRow[],
  described: Described[],
  moves: Move[],
  memory: Memory
): Match[] {
  // память дополняем на копии: до подтверждения загрузки она ничья
  const learned: Memory = new Map(
    [...memory].map(([k, m]) => [
      k,
      { n: m.n, uses: new Map(m.uses), notes: new Map(m.notes), rules: new Map(m.rules), max: m.max },
    ])
  );
  for (const [i, j] of unambiguous(rows, moves)) remember(learned, described[i].place, moves[j]);

  const out: Match[] = [];
  const usedRow = new Set<number>();
  const usedMove = new Set<number>();
  for (const [i, j] of assignAll(rows, described, moves, learned)) {
    out.push({ row: i, moves: [j], how: "same" });
    usedRow.add(i);
    usedMove.add(j);
  }

  // Две поездки одной записью или один чек двумя записями, в тот же день
  const freeRows = () => rows.flatMap((r, i) => (usedRow.has(i) ? [] : [i]));
  const freeMoves = () => moves.flatMap((m, j) => (usedMove.has(j) || m.time ? [] : [j]));
  for (const j of freeMoves()) {
    const m = moves[j];
    const day = freeRows().filter((i) => rows[i].date === m.date && Math.sign(rows[i].kop) === Math.sign(m.kop));
    if (day.length < 2 || day.length > 14) continue;
    const sets = sumSets(m.kop, day.map((i) => ({ id: i, kop: rows[i].kop })));
    if (sets.length !== 1) continue;
    // несколько строк на одну запись: каждая ссылается на неё
    for (const i of sets[0]) {
      out.push({ row: i, moves: [j], how: "sum" });
      usedRow.add(i);
    }
    usedMove.add(j);
  }
  for (const i of freeRows()) {
    const r = rows[i];
    const day = freeMoves().filter((j) => moves[j].date === r.date && Math.sign(moves[j].kop) === Math.sign(r.kop));
    if (day.length < 2 || day.length > 14) continue;
    const sets = sumSets(r.kop, day.map((j) => ({ id: j, kop: moves[j].kop })));
    if (sets.length !== 1) continue;
    out.push({ row: i, moves: sets[0], how: "sum" });
    usedRow.add(i);
    for (const j of sets[0]) usedMove.add(j);
  }

  // Сумма внесена на глаз: то же место и день, расхождение до 5% или 15 ₽
  const near: { i: number; j: number; w: number }[] = [];
  for (const i of freeRows()) {
    for (const j of freeMoves()) {
      const r = rows[i];
      const m = moves[j];
      if (Math.sign(r.kop) !== Math.sign(m.kop)) continue;
      const days = Math.abs(dayDiff(r.date, m.date));
      const diff = Math.abs(r.kop - m.kop);
      if (days > 1 || diff > Math.max(1500, Math.abs(r.kop) * 0.05)) continue;
      const like = m.note.trim()
        ? Math.max(similarity(described[i].place, m.note), similarity(described[i].label, m.note))
        : 0;
      const known = learned.get(memoryKey(described[i].place, r.kop));
      const usual = known?.notes.has(m.note.trim()) || false;
      if (like >= 0.7 || usual) near.push({ i, j, w: 100 - days * 10 - diff / 100 });
    }
  }
  near.sort((a, b) => b.w - a.w);
  for (const e of near) {
    if (usedRow.has(e.i) || usedMove.has(e.j)) continue;
    out.push({ row: e.i, moves: [e.j], how: "close" });
    usedRow.add(e.i);
    usedMove.add(e.j);
  }
  return out;
}
