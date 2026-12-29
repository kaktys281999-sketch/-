// Ответы, приготовленные заранее. Кто прислал деньги и за что, часто видно из
// переписки с заказчиком, а не из выписки. Такие ответы кладут файлом рядом с
// выписками, и на экране проверки они уже стоят. Менять их можно как обычно.
import { TYPES } from "../categories";
import { AppState } from "../types";
import { StatementError } from "./core";
import type { Batch, Choices, DebtAct, Target } from "./plan";
import { isFixed } from "./plan";

export const ANSWERS_FORMAT = "finance-answers";

export interface Answers {
  groups: Record<string, Target>; // место или человек, ключ как в вопросе
  rows: Record<string, Target>; // отдельная строка выписки
}
export const NO_ANSWERS: Answers = { groups: {}, rows: {} };

const ACTS: DebtAct[] = ["lend", "back", "borrow", "repay"];
const text = (x: unknown): x is string => typeof x === "string";

// Файл собран не приложением, поэтому берём из него только понятное
function targetOfRaw(raw: unknown): Target | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  if (t.kind === "skip") return { kind: "skip" };
  if (t.kind === "transfer" && text(t.otherId)) return { kind: "transfer", otherId: t.otherId, note: text(t.note) ? t.note : "" };
  if (t.kind === "credit" && text(t.creditId)) return { kind: "credit", creditId: t.creditId };
  if (t.kind === "sub" && text(t.ruleId)) {
    const month = text(t.month) && /^\d{4}-\d{2}$/.test(t.month) ? { month: t.month } : {};
    return { kind: "sub", ruleId: t.ruleId, ...month };
  }
  if (t.kind === "debt" && text(t.person) && ACTS.includes(t.act as DebtAct)) {
    return { kind: "debt", act: t.act as DebtAct, person: t.person.trim().slice(0, 60) };
  }
  if (t.kind === "op" && text(t.category)) {
    const type = TYPES.find((x) => x.type === t.type && x.categories.some((c) => c.name === t.category))?.type;
    if (!type || type === "transfer") return null;
    return { kind: "op", type, category: t.category, note: text(t.note) ? t.note.trim().slice(0, 120) : "" };
  }
  return null;
}

function targets(raw: unknown): Record<string, Target> {
  const out: Record<string, Target> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [key, value] of Object.entries(raw)) {
    const t = targetOfRaw(value);
    if (t && !["__proto__", "constructor", "prototype"].includes(key)) out[key] = t;
  }
  return out;
}

export function isAnswers(data: Uint8Array): boolean {
  const head = new TextDecoder("utf-8").decode(data.subarray(0, 400));
  return /^\uFEFF?\s*\{/.test(head) && head.includes(`"${ANSWERS_FORMAT}"`);
}

export function parseAnswers(data: Uint8Array): Answers {
  try {
    const raw = JSON.parse(new TextDecoder("utf-8").decode(data)) as Record<string, unknown>;
    return { groups: targets(raw.groups), rows: targets(raw.rows) };
  } catch {
    throw new StatementError("not-statement", "Файл с ответами повреждён. Соберите его заново");
  }
}

export function mergeAnswers(list: Answers[]): Answers {
  return {
    groups: Object.assign({}, ...list.map((a) => a.groups)),
    rows: Object.assign({}, ...list.map((a) => a.rows)),
  };
}

// Счёт, кредит или подписку из ответа могли удалить: такой ответ не считается
export function usableAnswers(answers: Answers, state: AppState): Pick<Choices, "groups" | "rows"> {
  const accounts = new Set(state.accounts.map((a) => a.id));
  const credits = new Set((state.credits ?? []).filter((c) => !c.deleted).map((c) => c.id));
  const rules = new Set((state.recurring ?? []).filter((r) => !r.deleted).map((r) => r.id));
  const ok = (t: Target) =>
    (t.kind !== "transfer" || accounts.has(t.otherId)) &&
    (t.kind !== "credit" || credits.has(t.creditId)) &&
    (t.kind !== "sub" || rules.has(t.ruleId));
  const keep = (map: Record<string, Target>) => Object.fromEntries(Object.entries(map).filter(([, t]) => ok(t)));
  return { groups: keep(answers.groups), rows: keep(answers.rows) };
}

// На какие вопросы ответ уже есть: общий про место или свой у каждой строки
export function answeredAsks(batch: Batch, choices: Choices): Set<string> {
  const open = new Set<string>();
  for (const r of batch.plans.flatMap((p) => p.rows)) {
    if (r.status !== "new" || r.sure || isFixed(r)) continue;
    if (!choices.groups[r.group] && !choices.rows[r.row.key]) open.add(r.group);
  }
  return new Set(batch.asks.map((a) => a.key).filter((k) => !open.has(k)));
}
