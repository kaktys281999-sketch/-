// «Справка о движении средств» Т-Банка.
//
//   Дата и время  Дата        Сумма в валюте  Сумма операции  Описание    Номер
//   операции      списания    операции        в валюте карты  операции    карты
//   31.12.2023    31.12.2023  +3 000.00 ₽     +3 000.00 ₽     Пополнение. 6774
//   18:35         18:36                                       Сбербанк Онлайн
//
// Копейки через точку. Итоги «Пополнения» и «Расходы» стоят в конце, остатков
// на начало и конец банк не печатает. Имён в переводах нет, только телефон.
// Строение сверено с открытыми разборщиками dllpl/tbank-cash-flow-pdf-parser и
// kexan/tbank-pdf-to-csv, код свой.
import {
  accountTail,
  assignKeys,
  cellsBetween,
  DASH,
  DATE,
  findOwner,
  isoDate,
  isRouble,
  joinHyphens,
  lineText,
  MONEY,
  normalizeSpaces,
  parseKop,
  PdfLine,
  readTable,
  Row,
  SIGNED,
  Statement,
  TIME,
  Totals,
  verify,
} from "../core";

const CUR = "(₽|руб\\.?|[A-Z]{3}|[^\\s\\d.,;:*+-]{1,3})";
const START = new RegExp(
  `^(${DATE})(?: (${TIME}))? (${DATE})(?: ${TIME})? (${SIGNED}) ?${CUR} (${SIGNED}) ?${CUR}(?: (.*))?$`
);
const SECOND = new RegExp(`^(${TIME})(?: ${TIME})?(?: (.*))?$`);
const CARD = new RegExp(`(?:^| )(\\d{4}|[${DASH}])$`);
const DATED = new RegExp(`^${DATE}`);

const TABLE_HEAD = /^Дата и время/i;
const FURNITURE = [
  /^операции (?:списания|операции|Дата)/i,
  /^операции$/i,
  /^карты$/i,
  /^АО «Т-?Банк»/i,
  /^АО «Тинькофф/i,
  /^БИК \d/i,
  /^\d{1,4}$/,
  /^Страница \d+/i,
];
const STOP = /^(?:Пополнения|Расходы|С уважением)/i;

export function isTbank(flat: string): boolean {
  return /Справка о движении средств/i.test(flat) && /т-?банк|тинькофф|tbank|tinkoff/i.test(flat);
}

interface Open {
  row: Row;
  first: string; // описание с первой строки, к нему прилипает номер карты
  rest: string[];
  descX: number;
}

export function parseTbank(lines: PdfLine[]): Statement {
  const flat = normalizeSpaces(lines.map(lineText).join(" "));
  const headIndex = lines.findIndex((l) => TABLE_HEAD.test(lineText(l)));
  // колонка номера карты: заголовок «Номер» самый правый в шапке таблицы
  const headLine = headIndex < 0 ? undefined : lines[headIndex];
  const cardX = headLine?.cells.find((c) => /^Номер/i.test(normalizeSpaces(c.text)))?.x ?? Infinity;
  const cards = new Set<string>();

  const open = readTable<Open>(lines, {
    head: TABLE_HEAD,
    furniture: FURNITURE,
    stop: STOP,
    start(text, line) {
      const m = START.exec(text);
      if (!m) return null;
      const row: Row = {
        text: "",
        date: isoDate(m[1]),
        ...(m[2] ? { time: m[2] } : {}),
        processed: isoDate(m[3]),
        kop: parseKop(m[6]),
        ...(isRouble(m[5]) ? {} : { foreign: `${normalizeSpaces(m[4])} ${m[5]}` }),
      };
      const desc = line.cells.find(
        (c) => c.x < cardX - 1 && /\p{L}/u.test(c.text) && !/[.,]\d{2}(?: |$|₽)/.test(normalizeSpaces(c.text)) && !DATED.test(c.text)
      );
      const columns = line.cells.length > 1 && desc !== undefined && cardX !== Infinity;
      if (!columns) return { row, first: normalizeSpaces(m[8] ?? ""), rest: [], descX: -Infinity };
      const card = /^\d{4}$/.exec(cellsBetween(line, cardX, Infinity));
      if (card) {
        row.card = `*${card[0]}`;
        cards.add(card[0]);
      }
      return { row, first: cellsBetween(line, desc.x, cardX), rest: [], descX: desc.x };
    },
    more(op, text, line, nth) {
      const columns = op.descX !== -Infinity;
      if (nth === 1) {
        const m = SECOND.exec(text);
        if (!m && !op.row.time) return false;
        if (m) {
          op.row.time = op.row.time ?? m[1];
          op.rest.push(columns ? cellsBetween(line, op.descX, cardX) : (m[2] ?? ""));
          return true;
        }
      }
      if (columns && Math.abs((line.cells[0]?.x ?? 0) - op.descX) > line.size * 1.5) return false;
      op.rest.push(columns ? cellsBetween(line, op.descX, cardX) : text);
      return true;
    },
  });

  const rows = open.map(({ row, first, rest }): Row => {
    // длинное описание встаёт вплотную к номеру карты, и они читаются одним
    // куском. Отрезаем число, только если это и правда номер карты из справки
    const tail = row.card ? null : CARD.exec(first);
    const glued = tail && (cards.size === 0 || !/\d/.test(tail[1]) || cards.has(tail[1])) ? tail : null;
    const head = glued ? first.slice(0, glued.index) : first;
    return {
      ...row,
      ...(glued && /\d/.test(glued[1]) ? { card: `*${glued[1]}` } : {}),
      text: joinHyphens(normalizeSpaces([head, ...rest].join(" "))),
    };
  });
  const totals = verify(rows, parseTotals(flat));
  return {
    bank: "tbank",
    kind: "card",
    ...totals,
    owner: findOwner(lines.slice(0, headIndex < 0 ? 20 : headIndex)),
    // «Выписка по договору» печатает только номер договора. Берём его и здесь,
    // иначе два документа одного счёта разойдутся по разным счетам
    tail: /Номер договора ?:? ?\d*(\d{4})(?!\d)/i.exec(flat)?.[1] ?? accountTail(flat),
    rows: assignKeys(rows, "t"),
  };
}

function parseTotals(flat: string): Totals | null {
  const period = new RegExp(`Движение средств за период с (${DATE}) по (${DATE})`, "i").exec(flat);
  const inc = new RegExp(`Пополнения ?:? ?(${SIGNED})`, "i").exec(flat);
  const out = new RegExp(`Расходы ?:? ?(${SIGNED})`, "i").exec(flat);
  if (!period || !inc || !out) return null;
  const from = isoDate(period[1]);
  const to = isoDate(period[2]);
  // «доступный остаток» печатают по отдельной просьбе и на день справки.
  // Годится, только если период закончился тем же днём
  const rest = new RegExp(`доступн\\S+ остат\\S+ на (${DATE}) ?:? ?([${DASH}]? ?${MONEY})`, "i").exec(flat);
  const inKop = Math.abs(parseKop(inc[1]));
  const outKop = Math.abs(parseKop(out[1]));
  const closingKop = rest && isoDate(rest[1]) === to ? parseKop(rest[2]) : null;
  return {
    from,
    to,
    openingKop: closingKop === null ? null : closingKop - inKop + outKop,
    closingKop,
    inKop,
    outKop,
  };
}
