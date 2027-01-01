// Операции, переписанные со снимков экрана. Бывает, что выписку банк не отдаёт, а в
// приложении на телефоне всё видно. Собирает такой файл не банк, поэтому верим ему,
// только когда остаток на начало, операции и остаток на конец сошлись до копейки.
//
//   {"format": "finance-rows", "bank": "tbank", "tail": "1234",
//    "from": "2026-01-10", "to": "2026-01-20", "opening": "100.00", "closing": "850.00",
//    "rows": [{"date": "2026-01-14", "sum": "-250.00", "text": "Оплата в Кофейня"},
//             {"date": "2026-01-15", "sum": "1000.00", "text": "Себе из другого банка, Сбербанк"}]}
//
// Описания словами самого банка: строка разбирается так же, как в его выписке. Придёт
// потом настоящая, те же операции узнаются по дню и сумме.
import { assignKeys, BankId, parseKop, Row, Statement, StatementError, sums, verify } from "../core";

export const ROWS_FORMAT = "finance-rows";
const LETTER: Record<BankId, string> = { yandex: "y", sber: "b", tbank: "t", alfa: "a" };

export function isRows(data: Uint8Array): boolean {
  const head = new TextDecoder("utf-8").decode(data.subarray(0, 400));
  return /^\uFEFF?\s*\{/.test(head) && head.includes(`"${ROWS_FORMAT}"`);
}

const broken = () => new StatementError("not-statement", "Файл с операциями со снимков повреждён. Соберите его заново");

export function parseRows(data: Uint8Array): Statement {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(new TextDecoder("utf-8").decode(data)) as Record<string, unknown>;
  } catch {
    throw broken();
  }
  const day = (x: unknown): string => {
    if (typeof x !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(x) || Number.isNaN(Date.parse(x))) throw broken();
    return x;
  };
  const kop = (x: unknown): number => {
    if (typeof x !== "string") throw broken(); // числом копейки теряются
    return parseKop(x);
  };
  const bank = raw.bank as BankId;
  if (!(bank in LETTER) || !Array.isArray(raw.rows)) throw broken();
  const [from, to] = [day(raw.from), day(raw.to)];
  const rows = (raw.rows as Record<string, unknown>[]).map((r): Row => {
    const row = { date: day(r?.date), kop: kop(r?.sum), text: typeof r?.text === "string" ? r.text.trim() : "" };
    if (!row.text || row.date < from || row.date > to) throw broken();
    return typeof r.time === "string" && /^\d{2}:\d{2}$/.test(r.time) ? { ...row, time: r.time } : row;
  });
  const totals = verify(rows, { from, to, openingKop: kop(raw.opening), closingKop: kop(raw.closing), ...sums(rows) });
  return {
    bank,
    kind: "card",
    ...totals,
    owner: "",
    ...(typeof raw.tail === "string" && /^\d{4}$/.test(raw.tail) ? { tail: raw.tail } : {}),
    rows: assignKeys(rows, LETTER[bank]),
  };
}
