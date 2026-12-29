// Общее для выписок всех банков: строки PDF, итог разбора, ошибки, проверка
// суммами. Сам PDF читает lib/statement/pdf.ts, раскладку каждого банка знает
// свой файл в lib/statement/banks.
//
// Доверяем разбору, только когда суммы строк сошлись с итогами банка.

export type BankId = "yandex" | "sber" | "tbank" | "alfa";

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
  time?: string; // «11:33», московское
  processed?: string; // ISO, день обработки
  card?: string; // «*6839»
  kop: number; // сумма в копейках со знаком, в валюте счёта
  foreign?: string; // сумма в другой валюте, как напечатана
  text: string; // описание одной строкой
  group?: string; // категория, которую напечатал сам банк (Сбер)
  mcc?: string; // код вида магазина (Альфа)
  side?: Side; // вторая сторона, если банк её назвал (расчётный счёт)
  loan?: { interestKop: number }; // платёж по кредиту: сколько из него проценты
}

// Вторая сторона платёжного документа. На карте её приходится угадывать по
// описанию, у расчётного счёта она записана отдельно
export interface Side {
  name: string;
  why: string; // назначение платежа
  bank?: string;
  self?: boolean; // это сам владелец, тот же ИНН или то же имя
}

export interface Statement {
  bank: BankId;
  // карта или счёт, накопления, кредитная карта, расчётный счёт
  kind: "card" | "deposit" | "credit_card" | "business";
  from: string;
  to: string;
  // Т-Банк остатков в справке не печатает
  openingKop: number | null;
  closingKop: number | null;
  inKop: number;
  outKop: number;
  // имя владельца из шапки. Нужно, чтобы узнать переводы самому себе, в данные
  // приложения не попадает
  owner: string;
  tail?: string; // последние цифры номера счёта, чтобы не путать два счёта банка
  limitKop?: number; // лимит кредитной карты
  // покупки, которые банк ещё не провёл. Из остатка он их уже вычел, а строками
  // они придут со следующей выпиской
  held?: { count: number; kop: number };
  // дни между склеенными файлами, за которые выписки нет, а остаток изменился.
  // Остатка банк не печатает, тогда и на сколько изменился, неизвестно
  gaps?: Gap[];
  // последний остаток, который банк напечатал внутри периода, если на его конец
  // остатка нет
  printed?: { date: string; kop: number };
  rows: StatementRow[];
}

export interface Gap {
  from: string;
  to: string;
  kop: number | null;
}

export type Row = Omit<StatementRow, "key">;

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

export const BANK_NAME: Record<BankId, string> = {
  yandex: "Яндекс Банк",
  sber: "Сбербанк",
  tbank: "Т-Банк",
  alfa: "Альфа-Банк",
};

const SPACES = /[\s\u00a0\u2000-\u200b\u202f\u205f\u3000]+/g;
export const DASH = "\\-\\u2010-\\u2015\\u2212";
export const DATE = "\\d{2}\\.\\d{2}\\.\\d{4}";
export const TIME = "\\d{2}:\\d{2}";
// «1 234,56» или «1234,56», у Т-Банка копейки через точку. Группы тысяч строгие,
// чтобы номер в конце описания не прилип к сумме
export const MONEY = "(?:\\d{1,3}(?: \\d{3})+|\\d+)[.,]\\d{2}";
export const SIGNED = `[+${DASH}]? ?${MONEY}`;

export function normalizeSpaces(s: string): string {
  return s.replace(SPACES, " ").trim();
}

export function lineText(line: PdfLine): string {
  return normalizeSpaces(line.cells.map((c) => c.text).join(" "));
}

// «–29 000,00» → -2900000
export function parseKop(raw: string): number {
  const s = raw.replace(SPACES, "");
  const m = new RegExp(`^([+${DASH}]?)(\\d+)[.,](\\d{2})$`).exec(s);
  if (!m) throw new StatementError("not-statement", `Не разобрать сумму «${raw}»`);
  const kop = Number(m[2]) * 100 + Number(m[3]);
  return m[1] && m[1] !== "+" ? -kop : kop;
}

// «05.02.2026» и «05.02.26»
export function isoDate(ru: string): string {
  const [d, m, y] = ru.split(".");
  return `${y.length === 2 ? `20${y}` : y}-${m}-${d}`;
}

export function isRouble(cur: string): boolean {
  return /^(₽|руб\.?|р\.|RUB|RUR)$/i.test(cur);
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
// различает порядковый номер. Первая буква это банк. У платёжных документов
// вместо описания берётся их номер.
export function assignKeys(rows: Row[], letter: string, nameOf = (r: Row) => r.text): StatementRow[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const squeezed = nameOf(r).toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]/gu, "");
    const day = r.date.slice(2).replace(/-/g, "");
    // платёж по кредиту за день один, даже если его внесли частями
    const time = r.loan ? "" : (r.time ?? "").replace(":", "");
    const base = `${letter}${day}${time ? `-${time}` : ""}-${fingerprint(`${r.loan ? "" : r.kop}|${squeezed}`)}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return { ...r, key: n ? `${base}-${n + 1}` : base };
  });
}

// День и время операции записаны в самом ключе
export function momentOfKey(key: string): { date: string; time?: string } | null {
  const m = /^[a-z]+(\d{2})(\d{2})(\d{2})-(?:(\d{2})(\d{2})-(?=[0-9a-z]{5}))?/.exec(key);
  return m && { date: `20${m[1]}-${m[2]}-${m[3]}`, ...(m[4] ? { time: `${m[4]}:${m[5]}` } : {}) };
}

// ----- Операции, занимающие несколько строк -----

export interface TableRules<R> {
  // начало операции
  start(text: string, line: PdfLine): R | null;
  // следующая строка той же операции. false, если строка к ней не относится
  more(row: R, text: string, line: PdfLine, nth: number): boolean;
  head: RegExp; // верхняя строка шапки таблицы, повторяется на каждой странице
  furniture: RegExp[]; // шапки, подвалы и номера страниц
  stop?: RegExp; // после этой строки операций нет
  once?: boolean; // шапка только в начале таблицы, на новой странице сразу строки
}

// Продолжением считаем только строку вплотную под предыдущей. После разрыва
// страницы продолжение возможно, только если шапка таблицы уже повторилась,
// иначе к операции прилипнет подвал.
export function readTable<R>(lines: PdfLine[], rules: TableRules<R>): R[] {
  const rows: R[] = [];
  let last: PdfLine | null = null;
  let nth = 0;
  let headPage = -1;
  for (const line of lines) {
    const text = lineText(line);
    if (!text) continue;
    if (rows.length && rules.stop?.test(text)) break;
    if (rules.head.test(text)) {
      headPage = line.page;
      continue;
    }
    if (rules.furniture.some((re) => re.test(text))) continue;
    const row = rules.start(text, line);
    if (row) {
      rows.push(row);
      last = line;
      nth = 0;
      continue;
    }
    const current = rows[rows.length - 1];
    if (!current || !last) continue;
    // верх новой страницы до шапки пропускаем, операция может продолжиться ниже
    if (line.page !== last.page && headPage !== line.page && !rules.once) continue;
    const far =
      line.page === last.page && last.y - line.y > Math.max(last.size, line.size, 1) * 2.4;
    if (far || !rules.more(current, text, line, nth + 1)) {
      last = null; // дальше до следующей операции только оформление
      continue;
    }
    nth++;
    last = line;
  }
  return rows;
}

// Описание из своей колонки: ячейки правее границы и левее следующей колонки
export function cellsBetween(line: PdfLine, from: number, to: number): string {
  return normalizeSpaces(
    line.cells
      .filter((c) => c.x >= from - line.size && c.x < to - 1)
      .map((c) => c.text)
      .join(" ")
  );
}

// «Т- Банк» и «000-00- 00» после переноса снова вместе
export function joinHyphens(text: string): string {
  return text.replace(/([\p{L}\d])- (?=[\p{L}\d])/gu, "$1-");
}

// ----- Проверка суммами -----

export function rub(kop: number): string {
  const abs = Math.abs(kop);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");
  return `${kop < 0 ? "\u2212" : ""}${whole},${String(abs % 100).padStart(2, "0")}\u00a0₽`;
}

function mismatchText(name: string, got: number, need: number): string {
  return got === need ? "" : `${name} по строкам ${rub(got)}, у банка ${rub(need)}. `;
}

export interface Totals {
  from: string;
  to: string;
  openingKop: number | null;
  closingKop: number | null;
  inKop: number;
  outKop: number;
}

export function sums(rows: Row[]): { inKop: number; outKop: number } {
  return {
    inKop: rows.reduce((s, r) => s + (r.kop > 0 ? r.kop : 0), 0),
    outKop: rows.reduce((s, r) => s + (r.kop < 0 ? -r.kop : 0), 0),
  };
}

export function verify(rows: Row[], totals: Totals | null): Totals {
  if (!totals) {
    throw new StatementError(
      "no-totals",
      "В файле не нашлось итогов банка, без них нельзя проверить, что прочитаны все операции"
    );
  }
  const { inKop, outKop } = sums(rows);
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
  if (
    totals.openingKop !== null &&
    totals.closingKop !== null &&
    totals.openingKop + inKop - outKop !== totals.closingKop
  ) {
    throw new StatementError(
      "mismatch",
      "Остатки в выписке не сходятся с операциями. Загрузка остановлена, чтобы не испортить учёт"
    );
  }
  if (!rows.length) throw new StatementError("no-rows", "За этот период операций в выписке нет");
  return totals;
}

// ----- Шапка -----

const NAME = "[А-ЯЁ][а-яё]+(?:-[А-ЯЁ][а-яё]+)?";
const CAPS = "[А-ЯЁ]{2,}(?:-[А-ЯЁ]{2,})?";
const LABEL =
  "(?:Клиент|Владелец(?: сч[её]та)?|Держатель карты|ФИО|Заказчик|Выдана?|Уважаемый|Уважаемая)";

export function title(name: string): string {
  return name
    .toLowerCase()
    .replace(/(^|[\s-])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());
}

// Имя владельца: после подписи «Клиент» или «Владелец счёта», иначе отдельной
// строкой из трёх слов. Банк печатает его и обычными, и заглавными буквами. Не
// нашли, переводы самому себе спросим.
export function findOwner(head: PdfLine[]): string {
  // после подписи имя может делить строку с соседним блоком
  const full = new RegExp(`^(${NAME} ${NAME}(?: ${NAME})?|${CAPS} ${CAPS}(?: ${CAPS})?)(?= |$)`);
  const three = new RegExp(`^(${NAME} ${NAME} ${NAME}|${CAPS} ${CAPS} ${CAPS})$`);
  const inline = new RegExp(`${LABEL}\\s*:?\\s+(${NAME} ${NAME}(?: ${NAME})?|${CAPS} ${CAPS}(?: ${CAPS})?)`);
  const alone = new RegExp(`^${LABEL}\\s*:?$`);
  const cells = head.map((l) => l.cells.map((c) => normalizeSpaces(c.text)).filter(Boolean));
  for (const l of head) {
    const m = inline.exec(lineText(l));
    if (m) return title(m[1]);
  }
  for (let i = 0; i < cells.length; i++) {
    if (!cells[i].some((c) => alone.test(c))) continue;
    for (const c of [...cells[i], ...(cells[i + 1] ?? [])]) {
      const m = full.exec(c);
      if (m) return title(m[1]);
    }
  }
  for (const line of cells) {
    for (const c of line) {
      const m = three.exec(c);
      if (m) return title(m[1]);
    }
  }
  return "";
}

// Двадцатизначный номер счёта из шапки, середина бывает закрыта звёздочками
export function accountNumber(flat: string): string | undefined {
  const m = /(?:^|[^\d])(4\d{4}) ?(\d{3}) ?([\d*•]) ?([\d*•]{4}) ?([\d*•]{3}\d{4})(?!\d)/.exec(flat);
  return m ? m.slice(1).join("") : undefined;
}

export function accountTail(flat: string): string | undefined {
  return accountNumber(flat)?.slice(-4);
}

// Для проверок и строк без координат: каждая строка текста отдельной строкой PDF
export function linesFromText(pages: string[][]): PdfLine[] {
  return pages.flatMap((page, p) =>
    page.map((text, i) => ({ page: p + 1, y: 800 - i * 12, size: 9, cells: [{ x: 40, text }] }))
  );
}
