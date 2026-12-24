// «Выписка по платёжному счёту», «по счёту дебетовой карты» и «по счёту
// кредитной карты» СберБанк Онлайн.
//
//   ДАТА ОПЕРАЦИИ (МСК)       КАТЕГОРИЯ            СУММА В ВАЛЮТЕ СЧЁТА   ОСТАТОК
//   31.03.2026   19:24        Перевод СБП                  +28 810,00   35 384,17
//   31.03.2026   832259       Перевод от И. Иван Тестович. Операция по счету
//                             ****0735
//
// В другом варианте код авторизации стоит в первой строке. Плюс есть только у
// прихода, расход без знака. Свежие операции сверху. Остаток напечатан в каждой
// строке, поэтому полноту проверяем и цепочкой остатков.
//
// Варианты выписок с 2024 по 2026 год описаны в открытом конвертере
// github.com/Ev2geny/Sberbank2Excel, код здесь свой.
import {
  accountTail,
  assignKeys,
  cellsBetween,
  DASH,
  DATE,
  findOwner,
  isoDate,
  joinHyphens,
  lineText,
  MONEY,
  normalizeSpaces,
  parseKop,
  PdfLine,
  readTable,
  Row,
  Statement,
  sums,
  Totals,
  TIME,
  verify,
} from "../core";

const CODE = `(?:\\d{4,8}|[${DASH}0])`;
const RUB = "(?: ?(?:₽|руб\\.?|RUB))?";
const START = new RegExp(
  `^(${DATE}) ?(${TIME})(?: ?(${CODE}))? (.+?) (\\+ ?)?(${MONEY})${RUB}(?: ([${DASH}]? ?${MONEY})${RUB})?$`
);
const SECOND = new RegExp(`^(${DATE})(?: ?(${CODE})(?= |$))?(?: (.*))?$`);
const FOREIGN = new RegExp(`(?:^| )(${MONEY}) ?([A-Z]{3}|[^\\s\\d.,;:*]{1,3})$`);
const CARD_TAIL = /[.,;]? ?Операция по (?:карте|сч[её]ту) ?([*•]{2,4} ?\d{4})?\.?$/i;

const TABLE_HEAD = /^ДАТА ОПЕРАЦИИ/i;
const FURNITURE = [
  /^Дата обработки/i,
  /^и код авторизации/i,
  /^код авторизации/i,
  /^Сумма в (?:валюте|рублях)/i,
  /^операции ?[²2]?$/i,
  /^В ВАЛЮТЕ СЧ[ЕЁ]ТА$/i,
  /^Выписка по /i,
  /^Страница \d+/i,
  /^Продолжение на следующей странице/i,
  /^Расшифровка операций/i,
  /^Заказано в /i,
];
const STOP = /^(?:\* ?)?Дата формирования|^Реквизиты |^Дергунова /i;

const TITLE = /Выписка по (плат[её]жному сч[её]ту|сч[её]ту (?:дебетовой|кредитной) карты)/i;
export function isSber(flat: string): boolean {
  return /сбербанк|sberbank/i.test(flat) && TITLE.test(flat);
}

interface Open {
  row: Row;
  balance: number | null; // остаток после операции, напечатан не всегда
  body: boolean; // строка с днём обработки и описанием уже прочитана
  descX: number; // колонка описания, левее дата и код
  sumX: number;
}

export function parseSber(lines: PdfLine[]): Statement {
  const flat = normalizeSpaces(lines.map(lineText).join(" "));
  const headIndex = lines.findIndex((l) => TABLE_HEAD.test(lineText(l)));
  const credit = /Выписка по сч[её]ту кредитной карты/i.test(flat);

  const open = readTable<Open>(lines, {
    head: TABLE_HEAD,
    furniture: FURNITURE,
    stop: STOP,
    start(text, line) {
      const m = START.exec(text);
      if (!m) return null;
      const group = m[4].trim();
      const cat = line.cells.find((c) => group.startsWith(normalizeSpaces(c.text).slice(0, 12)));
      // справа остаток, левее сумма, описание левее суммы
      const money = line.cells.filter((c) => c.x > (cat?.x ?? 0) && /,\d{2}(?:\D|$)/.test(c.text));
      const sums = m[7] ? 2 : 1;
      const kop = parseKop(m[6]);
      return {
        row: { text: "", date: isoDate(m[1]), time: m[2], kop: m[5] ? kop : -kop, group: group.replace(/\.$/, "") },
        balance: m[7] ? parseKop(m[7]) : null,
        body: false,
        descX: cat && cat !== line.cells[0] ? cat.x : -Infinity,
        sumX: money.length >= sums ? money[money.length - sums].x : Infinity,
      };
    },
    more(op, text, line) {
      const { row } = op;
      const columns = op.descX !== -Infinity;
      const inColumn = !columns || Math.abs((line.cells[0]?.x ?? 0) - op.descX) <= line.size * 1.5;
      if (!op.body) {
        const m = SECOND.exec(text);
        if (!m) {
          // длинная категория перенеслась на вторую строку
          if (columns && inColumn) row.group = `${row.group} ${text}`.replace(/\.$/, "");
          return columns && inColumn;
        }
        op.body = true;
        row.processed = isoDate(m[1]);
        let rest = m[3] ?? "";
        const f = FOREIGN.exec(rest);
        if (f && !/^(?:₽|руб|RUB)/i.test(f[2])) {
          row.foreign = `${f[1]} ${f[2]}`;
          rest = rest.slice(0, f.index);
        }
        row.text = rest.replace(/ ₽$/, "").trim();
        return true;
      }
      // дальше только колонка описания
      if (!inColumn) return false;
      const rest = columns ? cellsBetween(line, op.descX, op.sumX) : text;
      row.text = `${row.text} ${rest}`.trim();
      return true;
    },
  });

  const rows = open.map(({ row }) => {
    const text = joinHyphens(normalizeSpaces(row.text));
    const m = CARD_TAIL.exec(text);
    const own = m ? text.slice(0, m.index).trim() : text;
    return {
      ...row,
      text: own || row.group || "",
      ...(m?.[1] ? { card: m[1].replace(/[^\d]/g, "").replace(/^/, "*") } : {}),
    };
  });

  const printed = parseTotals(flat);
  const totals = checkSber(rows, open.map((o) => o.balance), printed);
  const limit = credit ? new RegExp(`Кредитный лимит (${MONEY})`, "i").exec(flat) : null;
  const limitKop = limit ? parseKop(limit[1]) : 0;
  return {
    bank: "sber",
    kind: credit ? "credit_card" : "card",
    ...totals,
    // у кредитной карты «остаток» это доступный лимит, в приложении у неё
    // остаток отрицательный и равен долгу
    ...(credit && limitKop
      ? {
          openingKop: totals.openingKop === null ? null : totals.openingKop - limitKop,
          closingKop: totals.closingKop === null ? null : totals.closingKop - limitKop,
          limitKop,
        }
      : {}),
    owner: findOwner(lines.slice(0, headIndex < 0 ? 30 : headIndex)),
    tail: accountTail(flat),
    rows: assignKeys(rows, credit ? "k" : "b"),
  };
}

// Сбер временами печатает в шапке неверные итоги. Тогда верим цепочке: остаток
// каждой строки равен остатку предыдущей плюс сумма, а края совпали с шапкой.
function checkSber(rows: Row[], balances: (number | null)[], printed: Totals | null): Totals {
  if (printed && rows.length) {
    const { inKop, outKop } = sums(rows);
    if (inKop !== printed.inKop || outKop !== printed.outKop) {
      const newestFirst = chained(rows, balances, 1);
      const oldestFirst = chained(rows, balances, -1);
      const last = newestFirst ? 0 : rows.length - 1;
      const first = newestFirst ? rows.length - 1 : 0;
      if (
        (newestFirst || oldestFirst) &&
        balances[last] === printed.closingKop &&
        balances[first]! - rows[first].kop === printed.openingKop
      ) {
        return { ...printed, inKop, outKop };
      }
    }
  }
  return verify(rows, printed);
}

function chained(rows: Row[], balances: (number | null)[], step: 1 | -1): boolean {
  if (balances.some((b) => b === null)) return false;
  for (let i = 0; i < rows.length; i++) {
    const before = i + step;
    if (before < 0 || before >= rows.length) continue;
    if (balances[before]! + rows[i].kop !== balances[i]) return false;
  }
  return true;
}

function parseTotals(flat: string): Totals | null {
  const S = `([${DASH}]? ?${MONEY})${RUB}`;
  // вариант с таблицей из четырёх колонок
  const wide = new RegExp(
    `ОСТАТОК НА (${DATE}) ВСЕГО ПОПОЛНЕНИЙ ВСЕГО СПИСАНИЙ(?: БАНКА)? ОСТАТОК НА (${DATE}) ${S} ${S} ${S} ${S}`,
    "i"
  ).exec(flat);
  if (wide) {
    return {
      from: isoDate(wide[1]),
      to: isoDate(wide[2]),
      openingKop: parseKop(wide[3]),
      inKop: Math.abs(parseKop(wide[4])),
      outKop: Math.abs(parseKop(wide[5])),
      closingKop: parseKop(wide[6]),
    };
  }
  const rest = [...flat.matchAll(new RegExp(`Остаток на (${DATE}) ${S}`, "gi"))];
  const inc = new RegExp(`Пополнение ${S}`, "i").exec(flat);
  const out = new RegExp(`Списание ${S}`, "i").exec(flat);
  if (rest.length < 2 || !inc || !out) return null;
  const [a, b] = rest;
  const period = new RegExp(`За период (${DATE}) [${DASH}] (${DATE})`, "i").exec(flat);
  return {
    from: isoDate(period?.[1] ?? a[1]),
    to: isoDate(period?.[2] ?? b[1]),
    openingKop: parseKop(a[2]),
    closingKop: parseKop(b[2]),
    inKop: Math.abs(parseKop(inc[1])),
    outKop: Math.abs(parseKop(out[1])),
  };
}
