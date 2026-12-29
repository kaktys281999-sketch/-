// «Выписка по договору» Т-Банка. Её отдаёт раздел «Выписки», по одной на
// отчётный месяц, он идёт, например, с 5-го по 4-е.
//
//   Выписка по договору №5000000000
//   Баланс на 05.03.26            100.00 ₽
//   • Поступления               1 500.00 ₽
//   • Расходы                   - 700.00 ₽
//   • Кэшбэк                       25.00 ₽
//   Баланс на 04.04.26            925.00 ₽
//   Операции по карте № 220070******1234 ИВАНОВ ИВАН
//   10.03.26        10.03.26  Пополнение. Система быстрых платежей  + 1 500.00 ₽  + 1 500.00 ₽
//   11.03.26 10:00  12.03.26  Оплата в MAGNIT MM KIOSK KAZAN          700.00 ₽      700.00 ₽
//                             RUS
//
// Расход печатают без знака, приход с плюсом. Карт в одном файле бывает несколько,
// у каждой своя таблица. Времени у переводов нет.
import {
  assignKeys,
  cellsBetween,
  DASH,
  findOwner,
  isoDate,
  isRouble,
  joinHyphens,
  lineText,
  normalizeSpaces,
  parseKop,
  PdfLine,
  readTable,
  Row,
  SIGNED,
  Statement,
  sums,
  TIME,
  Totals,
  verify,
} from "../core";

const DAY = "\\d{2}\\.\\d{2}\\.\\d{2}(?:\\d{2})?";
const CUR = "(₽|руб\\.?|[A-Z]{3}|[^\\s\\d.,;:*+-]{1,3})";
const START = new RegExp(`^(${DAY})(?: (${TIME}))? (${DAY})(?: ${TIME})? (.*?) ?(${SIGNED}) ?${CUR} (${SIGNED}) ?${CUR}$`);
const TABLE_HEAD = /^Дата и время/i;
const CARD = /^Операции по карте №?\s*\d{4,6}[*+•]{2,}(\d{4})/i;
const FURNITURE = [/^операции обработки/i, /^Расходы: /i, /^АО «Т-?Банк»/i, /^Страница \d+/i, /^\d{1,4}$/];

export function isTbankContract(flat: string): boolean {
  return /Выписка по договору №? ?\d/i.test(flat) && /Операции по карте №/i.test(flat) && /Баланс на \d/i.test(flat);
}

// Расход без знака, приход с плюсом
const signed = (raw: string) => (/^\s*\+/.test(raw) ? parseKop(raw) : -Math.abs(parseKop(raw)));

interface Open {
  row: Row;
  descX: number;
  sumX: number;
}

export function parseTbankContract(lines: PdfLine[]): Statement {
  const flat = normalizeSpaces(lines.map(lineText).join(" "));
  let card = "";
  const open = readTable<Open>(lines, {
    head: TABLE_HEAD,
    furniture: FURNITURE,
    once: true,
    start(text, line) {
      const named = CARD.exec(text);
      if (named) card = named[1];
      const m = named ? null : START.exec(text);
      if (!m) return null;
      const desc = line.cells.findIndex((c, i) => i > 0 && !new RegExp(`^${DAY}`).test(normalizeSpaces(c.text)));
      const row: Row = {
        text: m[4],
        date: isoDate(m[1]),
        ...(m[2] ? { time: m[2] } : {}),
        processed: isoDate(m[3]),
        ...(card ? { card: `*${card}` } : {}),
        kop: signed(m[7]),
        ...(isRouble(m[6]) ? {} : { foreign: `${normalizeSpaces(m[5])} ${m[6]}` }),
      };
      return { row, descX: line.cells[desc]?.x ?? -Infinity, sumX: line.cells[desc + 1]?.x ?? Infinity };
    },
    more(op, text, line) {
      const columns = op.descX !== -Infinity && line.cells.length > 0;
      if (columns && Math.abs(line.cells[0].x - op.descX) > line.size * 1.5) return false;
      const rest = columns ? cellsBetween(line, op.descX, op.sumX) : text;
      op.row.text = `${op.row.text} ${rest}`.trim();
      return true;
    },
  });
  const rows = open.map((o): Row => ({ ...o.row, text: joinLinks(joinHyphens(normalizeSpaces(o.row.text))) }));
  const totals = verify(rows, parseTotals(flat, rows));
  const headIndex = lines.findIndex((l) => TABLE_HEAD.test(lineText(l)));
  return {
    bank: "tbank",
    kind: "card",
    ...totals,
    owner: findOwner(lines.slice(0, headIndex < 0 ? 20 : headIndex)),
    // номера счёта в файле нет, его заменяет номер договора
    tail: /Выписка по договору №? ?\d*(\d{4})(?!\d)/i.exec(flat)?.[1],
    rows: assignKeys(rows, "t"),
  };
}

// «https://site. ru» после переноса снова один адрес
const joinLinks = (text: string) => text.replace(/(https?:\/\/\S*\.) (?=[a-z]{2,12}(?:\s|$))/gi, "$1");

const UNDO = /^(?:отмена|возврат)/i;

function parseTotals(flat: string, rows: Row[]): Totals | null {
  const balances = [...flat.matchAll(new RegExp(`Баланс на (${DAY}) ?:? ?([${DASH}]? ?\\d[\\d ]*[.,]\\d{2})`, "gi"))];
  const inc = new RegExp(`Поступления ?:? ?(${SIGNED})`, "i").exec(flat);
  const out = new RegExp(`Расходы ?:? ?(${SIGNED})`, "i").exec(flat);
  const bonus = new RegExp(`К[еэ]шб[еэ]к ?:? ?(${SIGNED}) ?₽`, "i").exec(flat.slice(0, balances[1]?.index ?? 0));
  if (balances.length < 2 || !inc || !out) return null;
  const from = isoDate(balances[0][1]);
  const to = isoDate(balances[1][1]);
  const inKop = Math.abs(parseKop(inc[1])) + (bonus ? Math.abs(parseKop(bonus[1])) : 0);
  const outKop = Math.abs(parseKop(out[1]));
  // Отменённую покупку банк не считает ни приходом, ни расходом, а строки обе
  // печатает. Разница должна быть одна и та же с двух сторон и найтись в отменах
  const got = sums(rows);
  const undone = got.inKop - inKop;
  const undo = rows.reduce((s, r) => s + (r.kop > 0 && UNDO.test(r.text) ? r.kop : 0), 0);
  const extra = undone > 0 && undone === got.outKop - outKop && undone <= undo ? undone : 0;
  return {
    from,
    to,
    openingKop: parseKop(balances[0][2]),
    closingKop: parseKop(balances[1][2]),
    inKop: inKop + extra,
    outKop: outKop + extra,
  };
}

