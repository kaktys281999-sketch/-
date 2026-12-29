// «Выписка по счету» Альфа-Банка таблицей Excel. Её отдаёт интернет-банк, один
// файл на один счёт.
//
//   Номер счета  40817810000000001234        За период с 01.10.2026 по 31.12.2026
//   Клиент       Иванов И. П.                Поступления      10 500 RUR
//                                            Расходы          4 200,50 RUR
//                                            Текущий баланс   6 299,50 RUR
//   Дата операции  Дата проводки  Код         Описание              Сумма   Статус
//   05.11.2026     08.11.2026     CRD_1AB2CD  Операция по карте: …  -4 100  Выполнен
//   29.12.2026     HOLD                       Операция по карте: …  -100,50
//
// Суммы здесь текстом, копейки через запятую, у целых рублей копеек нет. Баланс
// банк печатает на день выгрузки, начального остатка нет. HOLD это покупка,
// которую банк ещё не провёл: в расходы и в баланс она уже вошла.
import { accountNumber, assignKeys, DASH, isoDate, normalizeSpaces, Row, Statement, StatementError, sums, title, verify } from "../core";
import type { SheetRow } from "../sheet";
import { cardOf, mccOf } from "./alfa";

const DAY = /^\d{2}\.\d{2}\.\d{4}$/;
const COLUMNS = {
  date: /^дата операции/i,
  processed: /^дата проводки/i,
  code: /^код/i,
  text: /^описание/i,
  sum: /^сумма/i,
};
type Column = keyof typeof COLUMNS;

const SUM = new RegExp(`^([+${DASH}]?)(\\d+)(?:[.,](\\d{1,2}))?$`);
// «-100,50», «4 100», «10 500 RUR»
function kopOf(raw: string): number | null {
  const m = SUM.exec(raw.replace(/\s|RUR|RUB|₽/g, ""));
  if (!m) return null;
  const kop = Number(m[2]) * 100 + Number((m[3] ?? "").padEnd(2, "0"));
  return m[1] && m[1] !== "+" ? -kop : kop;
}

function headOf(row: SheetRow): Partial<Record<Column, string>> {
  const found: Partial<Record<Column, string>> = {};
  for (const [column, text] of row) {
    const name = (Object.keys(COLUMNS) as Column[]).find((k) => COLUMNS[k].test(text));
    if (name && !found[name]) found[name] = column;
  }
  return found;
}

export function isAlfaTable(rows: SheetRow[]): boolean {
  const flat = rows.map((r) => [...r.values()].join(" ")).join(" ");
  return /Выписка по сч[её]ту/i.test(flat) && rows.some((r) => Object.keys(headOf(r)).length === 5) && /альфа/i.test(flat);
}

export function parseAlfaTable(rows: SheetRow[]): Statement {
  const at = rows.findIndex((r) => Object.keys(headOf(r)).length === 5);
  if (at < 0) throw new StatementError("not-statement", "В таблице нет операций по счёту. Нужна «Выписка по счёту»");
  const col = headOf(rows[at]) as Record<Column, string>;
  const head = rows.slice(0, at);
  // значение стоит правее подписи в той же строке
  const value = (label: RegExp): string => {
    for (const r of head) {
      const cells = [...r.values()];
      const i = cells.findIndex((c) => label.test(c));
      if (i >= 0 && cells[i + 1]) return cells[i + 1];
    }
    return "";
  };

  const list: Row[] = [];
  const held = new Set<Row>();
  for (const r of rows.slice(at + 1)) {
    const date = r.get(col.date) ?? "";
    if (!DAY.test(date)) continue;
    const processed = r.get(col.processed) ?? "";
    const kop = kopOf(r.get(col.sum) ?? "");
    if (kop === null) throw new StatementError("mismatch", `Не разобрать сумму операции за ${date}`);
    const text = r.get(col.text) ?? "";
    const done = DAY.test(processed);
    const row: Row = { date: isoDate(date), ...(done ? { processed: isoDate(processed) } : {}), kop, text, ...mccOf(text), ...cardOf(text) };
    if (!done) held.add(row);
    list.push(row);
  }

  const flat = normalizeSpaces(head.map((r) => [...r.values()].join(" ")).join(" "));
  const period = /За период с (\d{2}\.\d{2}\.\d{4}) по (\d{2}\.\d{2}\.\d{4})/i.exec(flat);
  const inKop = kopOf(value(/^поступления/i));
  const outKop = kopOf(value(/^расходы/i));
  if (!period || inKop === null || outKop === null) verify(list, null);
  let from = isoDate(period![1]);
  const to = isoDate(period![2]);
  // счёт открыли позже начала периода, раньше про него ничего не известно
  const opened = value(/^дата открытия/i);
  if (DAY.test(opened) && isoDate(opened) > from) from = isoDate(opened);
  // баланс на день выгрузки годится, только если период кончился тем же днём
  const made = value(/^дата формирования/i);
  const balance = DAY.test(made) && isoDate(made) === to ? kopOf(value(/^текущий баланс/i)) : null;
  const totals = verify(list, {
    from,
    to,
    openingKop: balance === null ? null : balance - inKop! + Math.abs(outKop!),
    closingKop: balance,
    inKop: inKop!,
    outKop: Math.abs(outKop!),
  });
  const done = list.filter((r) => !held.has(r));
  const heldKop = [...held].reduce((s, r) => s - r.kop, 0);
  return {
    bank: "alfa",
    kind: "card",
    ...totals,
    ...sums(done),
    owner: title(value(/^клиент/i)),
    tail: accountNumber(flat)?.slice(-4),
    ...(held.size ? { held: { count: held.size, kop: heldKop } } : {}),
    rows: assignKeys(done, "a"),
  };
}
