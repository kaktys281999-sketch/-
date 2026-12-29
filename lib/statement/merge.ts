// Несколько файлов по одному счёту: по месяцам или с перекрытием. Склеиваем в
// одну выписку, повторы убирает постоянный ключ строки.
import { Gap, Statement, StatementRow } from "./core";
import { dayDiff } from "./match";

function sameAccount(a: Statement, b: Statement): boolean {
  if (a.bank !== b.bank || a.kind !== b.kind) return false;
  if (a.tail || b.tail) return a.tail === b.tail;
  // номера счёта в файлах нет: склеиваем, только если остаток одного файла
  // продолжает другой
  const [first, second] = a.from <= b.from ? [a, b] : [b, a];
  return first.closingKop !== null && first.closingKop === second.openingKop;
}

// Справка и выписка по договору печатают одну операцию по-разному, и ключи у
// строк не совпадают. Но за общие дни оба документа показывают всё, поэтому строка
// без пары по ключу ищет ту же сумму в тот же день
function twins(first: Statement, second: Statement): Map<StatementRow, StatementRow> {
  const lone = (a: Statement, b: Statement) => {
    const keys = new Set(b.rows.map((r) => r.key));
    return a.rows.filter((r) => !keys.has(r.key) && r.date >= b.from && r.date <= b.to);
  };
  const free = lone(first, second);
  const out = new Map<StatementRow, StatementRow>();
  for (const r of lone(second, first)) {
    const same = free.filter((q) => q.date === r.date && q.kop === r.kop && (!q.time || !r.time || q.time === r.time));
    const q = same.find((x) => x.text === r.text) ?? same[0];
    if (!q) continue;
    free.splice(free.indexOf(q), 1);
    out.set(q, r);
  }
  return out;
}

// Чего нет между файлами. Остаток следующего начинается не с того, чем кончился
// прошлый, значит, были операции, которых никто не показал
function gapBetween(first: Statement, second: Statement): Gap[] {
  const days = dayDiff(second.from, first.to);
  if (days <= 0) return [];
  const place = { from: first.to, to: second.from };
  if (first.closingKop === null || second.openingKop === null) return days > 1 ? [{ ...place, kop: null }] : [];
  const kop = second.openingKop - first.closingKop;
  return kop ? [{ ...place, kop }] : [];
}

function join(a: Statement, b: Statement): Statement {
  const [first, second] = a.from <= b.from ? [a, b] : [b, a];
  const last = a.to >= b.to ? a : b;
  const same = twins(first, second);
  const seen = new Set([...first.rows.map((r) => r.key), ...[...same.values()].map((r) => r.key)]);
  const rows = [
    // время есть не в каждом документе, а по нему находится вторая сторона перевода
    ...first.rows.map((r) => (r.time ? r : (same.get(r) ?? r))),
    ...second.rows.filter((r) => !seen.has(r.key)),
  ];
  const gaps = [...(first.gaps ?? []), ...gapBetween(first, second), ...(second.gaps ?? [])];
  const sum = (sign: 1 | -1) => rows.reduce((s, r) => s + (Math.sign(r.kop) === sign ? Math.abs(r.kop) : 0), 0);
  // свежий файл остатка не печатает, а прошлый напечатал: от него и посчитаем
  const known = [first, second].flatMap((s) => (s.closingKop !== null ? [{ date: s.to, kop: s.closingKop }] : s.printed ? [s.printed] : []));
  const printed = last.closingKop === null ? known.sort((x, y) => (x.date < y.date ? -1 : 1)).slice(-1)[0] : undefined;
  const { gaps: _gaps, printed: _printed, ...rest } = last;
  return {
    ...rest,
    from: first.from,
    openingKop: first.openingKop,
    owner: first.owner || second.owner,
    inKop: sum(1),
    outKop: sum(-1),
    ...(gaps.length ? { gaps } : {}),
    ...(printed ? { printed } : {}),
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
