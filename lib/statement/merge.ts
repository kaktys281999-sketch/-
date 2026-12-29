// Несколько файлов по одному счёту: по месяцам или с перекрытием. Склеиваем в
// одну выписку, повторы убирает постоянный ключ строки.
import { Statement } from "./core";

function sameAccount(a: Statement, b: Statement): boolean {
  if (a.bank !== b.bank || a.kind !== b.kind) return false;
  if (a.tail || b.tail) return a.tail === b.tail;
  // номера счёта в файлах нет: склеиваем, только если остаток одного файла
  // продолжает другой
  const [first, second] = a.from <= b.from ? [a, b] : [b, a];
  return first.closingKop !== null && first.closingKop === second.openingKop;
}

function join(a: Statement, b: Statement): Statement {
  const [first, second] = a.from <= b.from ? [a, b] : [b, a];
  const last = a.to >= b.to ? a : b;
  const keys = new Set(first.rows.map((r) => r.key));
  const rows = [...first.rows, ...second.rows.filter((r) => !keys.has(r.key))];
  // остаток следующего файла начинается не с того, чем кончился прошлый: между
  // ними были операции, которых никто не показал
  const apart = second.from > first.to && first.closingKop !== null && second.openingKop !== null;
  const lost = apart ? second.openingKop! - first.closingKop! : 0;
  const gaps = [...(first.gaps ?? []), ...(lost ? [{ from: first.to, to: second.from, kop: lost }] : []), ...(second.gaps ?? [])];
  const sum = (sign: 1 | -1) => rows.reduce((s, r) => s + (Math.sign(r.kop) === sign ? Math.abs(r.kop) : 0), 0);
  return {
    ...last,
    from: first.from,
    openingKop: first.openingKop,
    owner: first.owner || second.owner,
    inKop: sum(1),
    outKop: sum(-1),
    ...(gaps.length ? { gaps } : {}),
    rows,
  };
}

export function mergeStatements(list: Statement[]): Statement[] {
  const out: Statement[] = [];
  for (const st of [...list].sort((a, b) => (a.from < b.from ? -1 : 1))) {
    const i = out.findIndex((x) => sameAccount(x, st));
    if (i < 0) out.push(st);
    else out[i] = join(out[i], st);
  }
  return out;
}
