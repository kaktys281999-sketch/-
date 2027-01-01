// «Выписка по договору» Яндекс Банка: карта Пэй, накопления или кредитная карта.
//
// Таблица без линий. Операция по карте занимает несколько строк, описание
// переносится, время стоит на второй строке под датой.
//
//   Входящий перевод СБП, Иван   14.01.2026 14.01.2026 +2 060,63 ₽ +2 060,63 ₽
//   Тестовый И., +7 900 …, Т-    в 11:33
//   Банк
//
// Минус в суммах это тире. Номера операции и категории банк не печатает.
//
// У кредитной карты («Сплит») дата одна, а знаков и остатков нет. Внизу оборот, долг и
// свободный лимит:
//
//   Оплата СБП QR Кофейня                14.01.2026   250,00 ₽   250,00 ₽
//   Погашение основного долга по договору 15.01.2026 1 000,00 ₽ 1 000,00 ₽
//   Всего расходных операций 250,00 ₽ … Задолженность по лимиту 4 250,00 ₽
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
  StatementError,
  sums,
  Totals,
  verify,
} from "../core";

const SUM = `[+${DASH}]?\\s?\\d[\\d ]*,\\d{2}`;
const CUR = "(?:₽|руб\\.?|р\\.|[A-Z]{3}|[^\\s\\d.,;:*]{1,3})";

const CARD_ROW = new RegExp(
  `^(.*?) ?(${DATE})(?: в (\\d{2}:\\d{2}))? (${DATE})(?: (\\*{1,4} ?\\d{3,6}))?(?: [${DASH}](?= [+${DASH}\\d]))? (${SUM}) ?(${CUR}) (${SUM}) ?(${CUR})$`
);
const DEPOSIT_ROW = new RegExp(`^(.*?) ?(${DATE}) (${SUM}) ?(${CUR})$`);
const DEBT_ROW = new RegExp(`^(.*?) ?(${DATE}) (${SUM}) ?(${CUR}) (${SUM}) ?(${CUR})$`);
// Что в таблице без знаков приход. Ошибиться не даст сверка с оборотом банка
const PAID_BACK = /^(?:погашени|возврат|отмена|пополнени|зачислени|поступлени|к[еэ]шб[еэ]к)/i;
const TIME_TAIL = /(?:^| )в (\d{2}:\d{2})$/;
const TIME_CELL = /^в (\d{2}:\d{2})$/;
const DATE_CELL = new RegExp(`^${DATE}`);

const TABLE_HEAD = /^Описание операции( |$)/;
const TOTALS_START = /^(?:Исходящий остаток за |Всего расходных операций)/;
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

// С августа 2026 карта Пэй живёт на банковском счёте, до этого был электронный
// кошелёк. За период через этот день банк отдаёт две выписки одним файлом, у
// каждой свои итоги. Проверяем каждую отдельно, потом складываем в одну.
const TITLE = new RegExp(`^Выписка по договору(?: Дата ${DATE})?$`);

export function parseYandexFile(lines: PdfLine[]): Statement[] {
  const pages = [...new Set(lines.filter((l) => TITLE.test(lineText(l))).map((l) => l.page))].sort((a, b) => a - b);
  if (pages.length < 2) return [parseYandex(lines)];
  const parts: Statement[] = [];
  for (const [i, page] of pages.entries()) {
    const own = lines.filter((l) => l.page >= page && l.page < (pages[i + 1] ?? Infinity));
    const next = parseYandex(own);
    const prev = parts[parts.length - 1];
    const joined = prev ? joinMoved(prev, next) : null;
    if (joined) parts[parts.length - 1] = joined;
    else parts.push(next);
  }
  return parts;
}

// «Перенос денежных средств с ЭДС на банковский счёт» закрывает одну выписку и
// открывает другую. Это не операция, деньги остались на той же карте
const MOVED = /^перенос денежных средств/i;

function joinMoved(a: Statement, b: Statement): Statement | null {
  const out = a.rows.find((r) => r.kop < 0 && MOVED.test(r.text));
  const inn = out && b.rows.find((r) => r.kop === -out.kop && r.date === out.date && MOVED.test(r.text));
  if (!out || !inn || a.kind !== b.kind || a.closingKop !== 0 || b.openingKop !== 0) return null;
  return {
    ...b,
    from: a.from,
    openingKop: a.openingKop,
    owner: a.owner || b.owner,
    inKop: a.inKop + b.inKop - inn.kop,
    outKop: a.outKop + b.outKop - inn.kop,
    rows: [...a.rows.filter((r) => r !== out), ...b.rows.filter((r) => r !== inn)],
  };
}

// «…заключён договор № … в рамках продукта «Банковский счёт»». По продукту видно, о
// чём выписка, таблица у них бывает одинаковая
const PRODUCT = /в рамках продукта[^«]{0,120}«([^»]{2,60})»/i;

function kindOf(flat: string, table: "card" | "deposit"): Statement["kind"] {
  const product = PRODUCT.exec(flat)?.[1] ?? "";
  if (/сплит|кредитн\S* (?:карт|лимит|сч)|карт\S*.* кредитн/i.test(product)) return "credit_card";
  if (/кредит|займ|рассрочк/i.test(product)) {
    throw new StatementError("not-statement", "Это выписка по кредиту. Она не нужна, платежи по нему видны в выписке карты");
  }
  return /накоп|вклад|сейв|копилк|сберег/i.test(product) ? "deposit" : table;
}
const LETTER = { card: "y", deposit: "s", credit_card: "c", business: "y" };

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
  const kind = kindOf(normalizeSpaces(texts.slice(0, headIndex < 0 ? 40 : headIndex).join(" ")), card ? "card" : "deposit");

  const open = readTable<Open>(lines, {
    head: TABLE_HEAD,
    furniture: FURNITURE,
    stop: TOTALS_START,
    start(text, line) {
      const debt = card || DEPOSIT_ROW.test(text) ? null : DEBT_ROW.exec(text);
      const m = debt ?? (card ? CARD_ROW.exec(text) : DEPOSIT_ROW.exec(text));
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
        : debt
          ? {
              text: m[1].trim(),
              date: isoDate(m[2]),
              kop: signed(m[5], m[1]),
              ...(isRouble(m[4]) ? {} : { foreign: `${m[3].trim()} ${m[4]}` }),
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
  const printed = parseTotals(flat);
  const totals = verify(rows, kind !== "credit_card" ? printed : printed ? asDebt(rows, printed, flat) : parseDebt(flat));
  const list = joinLoanParts(rows);
  const limit = kind === "credit_card" ? limitOf(flat) : 0;
  return {
    bank: "yandex",
    kind,
    ...totals,
    owner: findOwner(lines.slice(0, headIndex < 0 ? 20 : headIndex)),
    tail: accountTail(flat) ?? CONTRACT.exec(flat)?.[1],
    ...(limit ? { limitKop: limit } : {}),
    rows: assignKeys(list, LETTER[kind]),
  };
}

const CONTRACT = /договор\S*[^№]{0,60}№ ?[A-ZА-Я]{1,3}\d{6,}(\d{4})(?!\d)/i;
const sumAfter = (flat: string, words: string) => {
  const m = new RegExp(`${words} ?:? (${SUM})`, "i").exec(flat);
  return m ? Math.abs(parseKop(m[1])) : null;
};
const FREE = "доступный лимит";
const OWED = "задолженность по лимиту";
// лимит целиком или свободный вместе с занятым
const limitOf = (flat: string) => sumAfter(flat, "кредитн\\S* лимит\\S*(?: \\S+){0,3}?") ?? (sumAfter(flat, FREE) ?? 0) + (sumAfter(flat, OWED) ?? 0);

const signed = (raw: string, text: string) => {
  const kop = parseKop(raw);
  return new RegExp(`^ *[+${DASH}]`).test(raw) || PAID_BACK.test(text) ? kop : -kop;
};

// Остатков нет, есть долг на конец и оборот. Долг на начало считаем от них назад
function parseDebt(flat: string): Totals | null {
  const period = new RegExp(`за период с (${DATE}) по (${DATE})`, "i").exec(flat);
  const owed = sumAfter(flat, OWED);
  const turn = turnover(flat);
  if (!period || owed === null || !turn) return null;
  return { from: isoDate(period[1]), to: isoDate(period[2]), openingKop: turn.outKop - turn.inKop - owed, closingKop: -owed, ...turn };
}

// Остаток кредитки в приложении это долг со знаком минус. Банк может напечатать его
// тремя способами: так же, долгом без минуса или остатком лимита. Какой это, видно по
// тому, сходятся ли с ним операции
function asDebt(rows: Row[], t: Totals | null, flat: string): Totals | null {
  if (!t || t.openingKop === null || t.closingKop === null) return t;
  const moved = sums(rows);
  const delta = moved.inKop - moved.outKop;
  const limit = limitOf(flat);
  const shift = (f: (kop: number) => number): Totals => ({ ...t, openingKop: f(t.openingKop!), closingKop: f(t.closingKop!) });
  if (delta && t.openingKop - delta === t.closingKop) return shift((kop) => -kop);
  return limit && t.closingKop >= 0 && t.openingKop >= 0 ? shift((kop) => kop - limit) : t;
}

// Один платёж банк печатает двумя, а то и пятью строками: проценты отдельно, долг
// отдельно, не хватило денег, ещё раз вечером. Для человека это один платёж
const LOAN = /^Погашение (процентов|основного долга).* по договору № ?(\S+)$/i;

function joinLoanParts(rows: Row[]): Row[] {
  const out: Row[] = [];
  const open = new Map<string, Row>();
  for (const r of rows) {
    const m = LOAN.exec(r.text);
    if (!m) {
      out.push(r);
      continue;
    }
    const interest = /процент/i.test(m[1]) ? -r.kop : 0;
    const key = `${r.date}|${m[2]}`;
    const had = open.get(key);
    if (had) {
      had.kop += r.kop;
      had.loan!.interestKop += interest;
      continue;
    }
    const row: Row = { ...r, text: `Погашение кредита по договору № ${m[2]}`, loan: { interestKop: interest } };
    open.set(key, row);
    out.push(row);
  }
  return out;
}

function parseTotals(flat: string): Totals | null {
  const opening = new RegExp(`Входящий остаток на (${DATE}) ?:? (${SUM})`).exec(flat);
  const closing = new RegExp(`Исходящий остаток за (${DATE}) ?:? (${SUM})`).exec(flat);
  const turn = turnover(flat);
  if (!opening || !closing || !turn) return null;
  return {
    from: isoDate(opening[1]),
    to: isoDate(closing[1]),
    openingKop: parseKop(opening[2]),
    closingKop: parseKop(closing[2]),
    ...turn,
  };
}

function turnover(flat: string): { outKop: number; inKop: number } | null {
  const outKop = sumAfter(flat, "(?:Всего расходных операций|Итого списаний)");
  const inKop = sumAfter(flat, "(?:Всего приходных операций|Итого зачислений)");
  return outKop === null || inKop === null ? null : { outKop, inKop };
}
