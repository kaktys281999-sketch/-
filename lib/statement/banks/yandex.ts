// «Выписка по договору» Яндекс Банка, карта Пэй или вклад «Сейв».
//
// Таблица без линий. Операция по карте занимает несколько строк, описание
// переносится, время стоит на второй строке под датой.
//
//   Входящий перевод СБП, Иван   14.01.2026 14.01.2026 +2 060,63 ₽ +2 060,63 ₽
//   Тестовый И., +7 900 …, Т-    в 11:33
//   Банк
//
// Минус в суммах это тире. Номера операции и категории банк не печатает.
// Строение описано в открытом разборщике
// github.com/hitmman55/yabank-statement-converter (MIT), код свой.
import {
  accountTail,
  assignKeys,
  DASH,
  DATE,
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
  Statement,
  Totals,
  verify,
} from "../core";

const SUM = `[+${DASH}]?\\s?\\d[\\d ]*,\\d{2}`;
const CUR = "(?:₽|руб\\.?|р\\.|[A-Z]{3}|[^\\s\\d.,;:*]{1,3})";

const CARD_ROW = new RegExp(
  `^(.*?) ?(${DATE})(?: в (\\d{2}:\\d{2}))? (${DATE})(?: (\\*{1,4} ?\\d{3,6}))?(?: [${DASH}](?= [+${DASH}\\d]))? (${SUM}) ?(${CUR}) (${SUM}) ?(${CUR})$`
);
const DEPOSIT_ROW = new RegExp(`^(.*?) ?(${DATE}) (${SUM}) ?(${CUR})$`);
const TIME_TAIL = /(?:^| )в (\d{2}:\d{2})$/;
const TIME_CELL = /^в (\d{2}:\d{2})$/;
const DATE_CELL = new RegExp(`^${DATE}`);

const TABLE_HEAD = /^Описание операции( |$)/;
const TOTALS_START = /^Исходящий остаток за /;
// Строки оформления, а не операции
const FURNITURE = [
  /^МСК Договора$/,
  /^МСК( МСК)*$/,
  /^операции обработки( |$)/,
  /^операции Договора$/,
  /^Дата и время Дата( |$)/,
  /^Входящий остаток на /,
  /^АО «Яндекс Банк»/,
  /^Страница \d+/,
  /^\d+ ?(из|\/) ?\d+$/,
];

export function isYandex(flat: string): boolean {
  return /Выписка по договору/i.test(flat) && /Описание операции/i.test(flat);
}

interface Open {
  row: Row;
  x: number; // колонка описания
  dateX: number; // где начинается колонка даты, правее описания нет
}

export function parseYandex(lines: PdfLine[]): Statement {
  const texts = lines.map(lineText);
  const flat = normalizeSpaces(texts.join(" "));
  const headIndex = texts.findIndex((t) => TABLE_HEAD.test(t));
  const headBlock = texts.slice(headIndex, headIndex + 4).join(" ");
  const card = /обработки|Карта/i.test(headBlock);

  const open = readTable<Open>(lines, {
    head: TABLE_HEAD,
    furniture: FURNITURE,
    stop: TOTALS_START,
    start(text, line) {
      const m = card ? CARD_ROW.exec(text) : DEPOSIT_ROW.exec(text);
      if (!m) return null;
      const row: Row = card
        ? {
            text: m[1].trim(),
            date: isoDate(m[2]),
            ...(m[3] ? { time: m[3] } : {}),
            processed: isoDate(m[4]),
            ...(m[5] ? { card: m[5].replace(/ /g, "") } : {}),
            kop: parseKop(m[8]),
            ...(isRouble(m[7]) ? {} : { foreign: `${m[6].trim()} ${m[7]}` }),
          }
        : { text: m[1].trim(), date: isoDate(m[2]), kop: parseKop(m[3]) };
      const x = line.cells[0]?.x ?? 0;
      const dateX = line.cells.find((c) => DATE_CELL.test(c.text))?.x ?? Infinity;
      return { row, x, dateX: dateX <= x ? Infinity : dateX };
    },
    more(op, text, line) {
      const { row } = op;
      const onlyTime = TIME_CELL.test(text);
      if (!onlyTime && Math.abs((line.cells[0]?.x ?? op.x) - op.x) > line.size * 1.5) return false;
      const timeCell = line.cells.map((c) => TIME_CELL.exec(normalizeSpaces(c.text))).find(Boolean);
      // описание только из своей колонки, соседние тоже переносятся
      let rest = normalizeSpaces(
        line.cells
          .filter((c) => c.x < op.dateX - 1 && !TIME_CELL.test(normalizeSpaces(c.text)))
          .map((c) => c.text)
          .join(" ")
      );
      if (card && !row.time) {
        const tail = timeCell ?? TIME_TAIL.exec(rest);
        if (tail) row.time = tail[1];
        if (tail && !timeCell) rest = rest.slice(0, tail.index).trim();
      }
      if (rest) row.text = `${row.text} ${rest}`.trim();
      return true;
    },
  });
  const rows = open.map((o) => ({ ...o.row, text: joinHyphens(o.row.text) }));
  const totals = verify(rows, parseTotals(flat));
  return {
    bank: "yandex",
    kind: card ? "card" : "deposit",
    ...totals,
    owner: findOwner(lines.slice(0, headIndex < 0 ? 20 : headIndex)),
    tail: accountTail(flat),
    rows: assignKeys(rows, card ? "y" : "s"),
  };
}

function parseTotals(flat: string): Totals | null {
  const opening = new RegExp(`Входящий остаток на (${DATE}) ?:? (${SUM})`).exec(flat);
  const closing = new RegExp(`Исходящий остаток за (${DATE}) ?:? (${SUM})`).exec(flat);
  const out = new RegExp(`(?:Всего расходных операций|Итого списаний) ?:? (${SUM})`).exec(flat);
  const inc = new RegExp(`(?:Всего приходных операций|Итого зачислений) ?:? (${SUM})`).exec(flat);
  if (!opening || !closing || !out || !inc) return null;
  return {
    from: isoDate(opening[1]),
    to: isoDate(closing[1]),
    openingKop: parseKop(opening[2]),
    closingKop: parseKop(closing[2]),
    outKop: Math.abs(parseKop(out[1])),
    inKop: Math.abs(parseKop(inc[1])),
  };
}
