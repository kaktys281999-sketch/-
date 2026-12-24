// Разбор «Выписки по договору» Яндекс Банка. Чистая функция от строк документа,
// сам PDF читает lib/statement/pdf.ts.
//
// Таблица в выписке без линий. Операция по карте занимает несколько строк:
// описание переносится, время стоит на второй строке под датой.
//
//   Входящий перевод СБП, Иван   14.01.2026 14.01.2026 +2 060,63 ₽ +2 060,63 ₽
//   Тестовый И., +7 900 …, Т-    в 11:33
//   Банк
//
// Минус в суммах это тире, тысячи разделены пробелом, копейки запятой. Номера
// операции и категории банк не печатает. Строение описано в открытом
// разборщике github.com/hitmman55/yabank-statement-converter (MIT), код свой.
//
// Доверяем разбору, только когда суммы строк сошлись с итогами банка.

export interface PdfCell {
  x: number;
  text: string;
}
export interface PdfLine {
  page: number;
  y: number; // от нижнего края страницы, как в PDF
  size: number; // высота шрифта
  cells: PdfCell[];
}

export interface StatementRow {
  key: string; // постоянный ключ строки, одинаковый в любой выгрузке
  date: string; // ISO, день операции
  time?: string; // «11:33»
  processed?: string; // ISO, день обработки
  card?: string; // «*6839»
  kop: number; // сумма в копейках со знаком, в валюте счёта
  foreign?: string; // сумма в другой валюте, как напечатана
  text: string; // описание одной строкой
}

export interface Statement {
  kind: "card" | "deposit"; // карта или вклад «Сейв»
  from: string;
  to: string;
  openingKop: number;
  closingKop: number;
  inKop: number;
  outKop: number;
  // имя владельца из шапки. Нужно, чтобы узнать переводы самому себе, в данные
  // приложения не попадает
  owner: string;
  rows: StatementRow[];
}

export type StatementErrorCode =
  | "not-statement" // другой документ
  | "no-text" // скан, текста нет
  | "no-totals" // не нашли итоги банка
  | "no-rows" // операций за период нет
  | "mismatch"; // суммы строк не сошлись с итогами

export class StatementError extends Error {
  code: StatementErrorCode;
  constructor(code: StatementErrorCode, message: string) {
    super(message);
    this.name = "StatementError";
    this.code = code;
  }
}

const SPACES = /[\s\u00a0\u2000-\u200b\u202f\u205f\u3000]+/g;
const DASH = "\\-\\u2010-\\u2015\\u2212";
const DATE = "\\d{2}\\.\\d{2}\\.\\d{4}";
const SUM = `[+${DASH}]?\\s?\\d[\\d ]*,\\d{2}`;
const CUR = "(?:₽|руб\\.?|р\\.|[A-Z]{3}|[^\\s\\d.,;:*]{1,3})";

const CARD_ROW = new RegExp(
  `^(.*?) ?(${DATE})(?: в (\\d{2}:\\d{2}))? (${DATE})(?: (\\*{1,4} ?\\d{3,6}))?(?: [${DASH}](?= [+${DASH}\\d]))? (${SUM}) ?(${CUR}) (${SUM}) ?(${CUR})$`
);
const DEPOSIT_ROW = new RegExp(`^(.*?) ?(${DATE}) (${SUM}) ?(${CUR})$`);
const TIME_TAIL = /(?:^| )в (\d{2}:\d{2})$/;
const TIME_CELL = /^в (\d{2}:\d{2})$/;

const DATE_CELL = new RegExp(`^${DATE}`);

// Строки оформления, а не операции
const FURNITURE = [
  /^Описание операции( |$)/,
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
const TABLE_HEAD = /^Описание операции( |$)/;
const TOTALS_START = /^Исходящий остаток за /;

export function normalizeSpaces(s: string): string {
  return s.replace(SPACES, " ").trim();
}

// «–29 000,00» → -2900000
export function parseKop(raw: string): number {
  const s = raw.replace(SPACES, "");
  const m = new RegExp(`^([+${DASH}]?)(\\d+),(\\d{2})$`).exec(s);
  if (!m) throw new StatementError("not-statement", `Не разобрать сумму «${raw}»`);
  const kop = Number(m[2]) * 100 + Number(m[3]);
  return m[1] && m[1] !== "+" ? -kop : kop;
}

function isoDate(ru: string): string {
  const [d, m, y] = ru.split(".");
  return `${y}-${m}-${d}`;
}

// Короткий устойчивый отпечаток строки (cyrb53)
export function fingerprint(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

// Ключ не зависит от того, как описание легло на строки: переносы и пробелы
// выброшены. Одинаковые строки (две поездки в одну минуту на одну сумму)
// различает порядковый номер.
function assignKeys(rows: Omit<StatementRow, "key">[], kind: Statement["kind"]): StatementRow[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const squeezed = r.text.toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]/gu, "");
    const day = r.date.slice(2).replace(/-/g, "");
    const time = (r.time ?? "").replace(":", "");
    const base = `${kind === "card" ? "y" : "s"}${day}${time ? `-${time}` : ""}-${fingerprint(`${r.kop}|${squeezed}`)}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return { ...r, key: n ? `${base}-${n + 1}` : base };
  });
}

function lineText(line: PdfLine): string {
  return normalizeSpaces(line.cells.map((c) => c.text).join(" "));
}

// Продолжает ли строка текущую операцию: стоит вплотную под ней, в колонке
// описания или это одно время под датой. Так подписи внизу страницы не
// прилипают к последней операции.
function continuesRow(prev: PdfLine, line: PdfLine, rowX: number, onlyTime: boolean): boolean {
  if (line.page !== prev.page) return true; // перенос через страницу, шапку уже отсеяли
  const size = Math.max(prev.size, line.size, 1);
  if (prev.y - line.y > size * 2.4) return false;
  return onlyTime || Math.abs((line.cells[0]?.x ?? rowX) - rowX) <= size * 1.5;
}

export function parseStatement(lines: PdfLine[]): Statement {
  const texts = lines.map(lineText);
  const all = texts.join("\n");
  if (all.replace(SPACES, "").length < 40) {
    throw new StatementError(
      "no-text",
      "В файле нет текста, похоже на скан или снимок. Нужен PDF, который прислал сам банк"
    );
  }
  const flat = normalizeSpaces(texts.join(" "));
  const isStatement = /Выписка по договору/i.test(flat) && /Описание операции/i.test(flat);
  if (!isStatement) {
    throw new StatementError(
      "not-statement",
      "Это не «Выписка по договору» Яндекс Банка. Возьмите её в приложении Яндекс Пэй, раздел «Справки»"
    );
  }

  const headIndex = texts.findIndex((t) => TABLE_HEAD.test(t));
  const headBlock = texts.slice(headIndex, headIndex + 4).join(" ");
  const kind: Statement["kind"] = /обработки|Карта/i.test(headBlock) ? "card" : "deposit";

  const totals = parseTotals(flat);

  const rows: Omit<StatementRow, "key">[] = [];
  let last: PdfLine | null = null; // последняя строка текущей операции
  let rowX = 0;
  let dateX = Infinity; // где начинается колонка даты, правее описания нет
  let headSeenOnPage = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const text = texts[i];
    if (!text) continue;
    if (TOTALS_START.test(text)) break;
    if (TABLE_HEAD.test(text)) headSeenOnPage = line.page;
    if (FURNITURE.some((re) => re.test(text))) continue;

    const m = kind === "card" ? CARD_ROW.exec(text) : DEPOSIT_ROW.exec(text);
    if (m) {
      const row: Omit<StatementRow, "key"> =
        kind === "card"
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
      rows.push(row);
      last = line;
      rowX = line.cells[0]?.x ?? 0;
      dateX = line.cells.find((c) => DATE_CELL.test(c.text))?.x ?? Infinity;
      if (dateX <= rowX) dateX = Infinity;
      continue;
    }

    const row = rows[rows.length - 1];
    if (!row || !last) continue; // шапка документа до первой операции
    if (line.page !== last.page && headSeenOnPage !== line.page) continue; // верх новой страницы
    const timeCell = line.cells.map((c) => TIME_CELL.exec(normalizeSpaces(c.text))).find(Boolean);
    if (!continuesRow(last, line, rowX, TIME_CELL.test(text))) {
      last = null; // дальше до следующей операции только оформление
      continue;
    }
    // описание только из своей колонки, соседние тоже переносятся
    let rest = normalizeSpaces(
      line.cells
        .filter((c) => c.x < dateX - 1 && !TIME_CELL.test(normalizeSpaces(c.text)))
        .map((c) => c.text)
        .join(" ")
    );
    if (kind === "card" && !row.time) {
      const tail = timeCell ?? TIME_TAIL.exec(rest);
      if (tail) row.time = tail[1];
      if (tail && !timeCell) rest = rest.slice(0, tail.index).trim();
    }
    if (rest) row.text = `${row.text} ${rest}`.trim();
    last = line;
  }

  // «Т- Банк» и «000-00- 00» после переноса снова вместе
  for (const r of rows) r.text = r.text.replace(/([\p{L}\d])- (?=[\p{L}\d])/gu, "$1-");

  if (!totals) {
    throw new StatementError(
      "no-totals",
      "В файле не нашлось итогов банка, без них нельзя проверить, что прочитаны все операции"
    );
  }

  const inKop = rows.reduce((s, r) => s + (r.kop > 0 ? r.kop : 0), 0);
  const outKop = rows.reduce((s, r) => s + (r.kop < 0 ? -r.kop : 0), 0);
  if (inKop !== totals.inKop || outKop !== totals.outKop) {
    throw new StatementError(
      "mismatch",
      `Прочитано не всё. ${mismatchText("Поступления", inKop, totals.inKop)}${mismatchText(
        "Списания",
        outKop,
        totals.outKop
      )}Загрузка остановлена, чтобы не испортить учёт`
    );
  }
  if (totals.openingKop + inKop - outKop !== totals.closingKop) {
    throw new StatementError(
      "mismatch",
      "Остатки в выписке не сходятся с операциями. Загрузка остановлена, чтобы не испортить учёт"
    );
  }
  if (!rows.length) {
    throw new StatementError("no-rows", "За этот период операций в выписке нет");
  }

  return {
    kind,
    from: totals.from,
    to: totals.to,
    openingKop: totals.openingKop,
    closingKop: totals.closingKop,
    inKop,
    outKop,
    owner: findOwner(texts.slice(0, headIndex < 0 ? 20 : headIndex)),
    rows: assignKeys(rows, kind),
  };
}

function isRouble(cur: string): boolean {
  return /^(₽|руб\.?|р\.|RUB|RUR)$/i.test(cur);
}

function rub(kop: number): string {
  const abs = Math.abs(kop);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");
  return `${kop < 0 ? "\u2212" : ""}${whole},${String(abs % 100).padStart(2, "0")}\u00a0₽`;
}

function mismatchText(name: string, got: number, need: number): string {
  return got === need ? "" : `${name} по строкам ${rub(got)}, у банка ${rub(need)}. `;
}

interface Totals {
  from: string;
  to: string;
  openingKop: number;
  closingKop: number;
  inKop: number;
  outKop: number;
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

// Имя владельца в шапке: строка из трёх слов с заглавной буквы, возможно после
// подписи «Клиент» или «ФИО». Не нашли, переводы самому себе спросим.
function findOwner(head: string[]): string {
  const NAME = "[А-ЯЁ][а-яё]+(?:-[А-ЯЁ][а-яё]+)?";
  const labelled = new RegExp(
    `(?:Клиент|Владелец(?: счёта| счета)?|ФИО|Заказчик|Выдана?)\\s*:?\\s+(${NAME} ${NAME}(?: ${NAME})?)`
  );
  for (const t of head) {
    const m = labelled.exec(t);
    if (m) return m[1];
  }
  const bare = new RegExp(`^(${NAME} ${NAME} ${NAME})$`);
  for (const t of head) {
    const m = bare.exec(t);
    if (m) return m[1];
  }
  return "";
}

// Для проверок и строк без координат: каждая строка текста отдельной строкой PDF
export function linesFromText(pages: string[][]): PdfLine[] {
  return pages.flatMap((page, p) =>
    page.map((text, i) => ({ page: p + 1, y: 800 - i * 12, size: 9, cells: [{ x: 40, text }] }))
  );
}
