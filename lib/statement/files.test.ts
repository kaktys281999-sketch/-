// Тесты файлов, которые отдают банки на самом деле: архив, таблица Excel, две
// выписки в одном PDF, выписка по договору. Запуск: npm test
// Все имена, места, номера и суммы вымышлены.
import { deflateRawSync } from "node:zlib";
import { AppState, Operation } from "../types";
import { currentBalance } from "../calc";
import { fromPayload, toPayload } from "../sync";
import { isAlfaTable, parseAlfaTable } from "./banks/alfaTable";
import { answeredAsks, isAnswers, mergeAnswers, parseAnswers, usableAnswers } from "./answers";
import { applyBatch, undoImport } from "./apply";
import { assignAccounts } from "./assign";
import { assignKeys, linesFromText, PdfLine, Row, Statement, StatementError } from "./core";
import { kindOfFile } from "./file";
import { mergeStatements } from "./merge";
import { accountFor, isOwner, newAccountName } from "./owner";
import { parseStatement, parseStatements } from "./parse";
import { describe, describeRow, sameName } from "./places";
import { Batch, buildBatch, Choices, manualEra, NO_CHOICES, PlanRow, summarize, Target, targetOf } from "./plan";
import { readFile } from "./read";
import { readSheet, SheetRow } from "./sheet";
import { unzip } from "./zip";

let passed = 0;
let failed = 0;
function eq(actual: unknown, expected: unknown, name: string) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) passed++;
  else {
    failed++;
    console.error(`✗ ${name}\n   ожидалось ${e}\n   получено  ${a}`);
  }
}
const why = (e: unknown) => (e instanceof StatementError ? e.code : String(e));
function code(f: () => unknown): string {
  try {
    f();
    return "нет ошибки";
  } catch (e) {
    return why(e);
  }
}
const later = (p: Promise<unknown>) => p.then(() => "нет ошибки", why);
const bytes = (s: string) => new TextEncoder().encode(s);
const noPdf = { pdf: () => Promise.reject(new Error("PDF не нужен")) };

// ----- Архив -----
interface Entry {
  name: string;
  data: Uint8Array;
  plain?: boolean; // без сжатия
  locked?: boolean; // под паролем
}
function zip(entries: Entry[], comment = ""): Uint8Array {
  const out: number[] = [];
  const u16 = (n: number) => [n & 255, (n >> 8) & 255];
  const u32 = (n: number) => [...u16(n & 0xffff), ...u16(n >>> 16)];
  const index: number[] = [];
  for (const e of entries) {
    const name = [...bytes(e.name)];
    const body = [...(e.plain ? e.data : new Uint8Array(deflateRawSync(e.data)))];
    const common = [...u16(e.locked ? 1 : 0), ...u16(e.plain ? 0 : 8), ...u32(0), ...u32(0), ...u32(body.length), ...u32(e.data.length), ...u16(name.length), ...u16(0)];
    index.push(...u32(0x02014b50), ...u16(20), ...u16(20), ...common, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(out.length), ...name);
    out.push(...u32(0x04034b50), ...u16(20), ...common, ...name, ...body);
  }
  const at = out.length;
  const tail = [...bytes(comment)];
  out.push(...index, ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length), ...u32(index.length), ...u32(at), ...u16(tail.length), ...tail);
  return new Uint8Array(out);
}

// ----- Таблица Альфы -----
const cell = (ref: string, text: string) => `<c r="${ref}" t="s" s="1"><v>${text}</v></c>`;
function book(rows: Record<string, string>[]): Uint8Array {
  const strings: string[] = [];
  const id = (s: string) => {
    if (!strings.includes(s)) strings.push(s);
    return String(strings.indexOf(s));
  };
  const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const sheet = rows.map((r, i) => `<row r="${i + 1}" ht="15">${Object.entries(r).map(([c, v]) => cell(`${c}${i + 1}`, id(v))).join("")}<c r="Z${i + 1}" s="3"/></row>`).join("");
  return zip([
    { name: "[Content_Types].xml", data: bytes("<Types/>") },
    // длинная строка бывает разрезана на куски с разным шрифтом
    { name: "xl/sharedStrings.xml", data: bytes(`<sst>${strings.map((s) => (s.length > 60 ? `<si><r><t>${xml(s.slice(0, 20))}</t></r><r><rPr/><t xml:space="preserve">${xml(s.slice(20))}</t></r></si>` : `<si><t>${xml(s)}</t></si>`)).join("")}</sst>`) },
    { name: "xl/worksheets/sheet1.xml", data: bytes(`<worksheet><sheetData>${sheet}<row r="99"/></sheetData></worksheet>`) },
  ]);
}
const CARD = (day: string, place: string, mcc: string) =>
  `Операция по карте: 220015******7294, дата создания транзакции: ${day}, место совершения операции: RU/Tula/${place}, MCC: ${mcc}`;
interface Line {
  day: string;
  done: string;
  code: string;
  text: string;
  sum: string;
}
const LINES: Line[] = [
  { day: "05.11.2026", done: "05.11.2026", code: "C16051126000001", text: "Категория: Перевод по СБП.Перевод C160511260000001 через Систему быстрых платежей от +79000000004. Без НДС.", sum: "10\u00a0500" },
  { day: "06.11.2026", done: "09.11.2026", code: "CRD_1AB2CD", text: CARD("06-11-2026", "KIOSK & CO", "5499"), sum: "-4\u00a0100" },
  { day: "07.11.2026", done: "07.11.2026", code: "", text: "Комиссия за перевод", sum: "-0,5" },
  { day: "29.11.2026", done: "HOLD", code: "", text: CARD("29-11-2026", "BELKACAR", "7512"), sum: "-100,50" },
];
function alfaBook(lines: Line[] = LINES, p: Partial<Record<"in" | "out" | "rest" | "made" | "opened", string>> = {}): Uint8Array {
  return book([
    { A: "Выписка по счету" },
    { A: "Номер счета", C: "40817810000000007294", K: "За период с 01.09.2026 по 30.11.2026" },
    { A: "Дата открытия счета", C: p.opened ?? "15.10.2026", K: "Поступления", N: p.in ?? "10\u00a0500 RUR" },
    { A: "Валюта счета", C: "RUR", K: "Расходы", N: p.out ?? "4\u00a0201 RUR" },
    { A: "Дата формирования выписки", C: p.made ?? "30.11.2026", K: "На дату формирования выписки" },
    { A: "Клиент", C: "Иванов И. П." },
    { K: "Текущий баланс", N: p.rest ?? "6\u00a0299 RUR" },
    { A: "Дата операции", B: "Дата проводки", D: "Код", E: "Категория", L: "Описание", M: "Сумма в\u00a0валюте\u00a0счета", O: "Статус" },
    ...lines.map((l) => ({ A: l.day, B: l.done, ...(l.code ? { D: l.code } : {}), E: "Прочие операции", L: l.text, M: l.sum, O: "Выполнен" })),
    { A: "(подпись сотрудника АО «АЛЬФА-БАНК»)" },
  ]);
}

// ----- PDF -----
const YA_HEAD = ["Описание операции Дата и время Дата Карта Сумма в валюте Сумма в валюте", "операции обработки операции Договора", "МСК МСК"];
function yandex(from: string, to: string, opening: string, rows: string[][], totals: [string, string, string], extra: string[] = []): string[] {
  return ["Исх. № 1", "Выписка по договору Дата 01.12.2026", "АО «Яндекс Банк», лицензия Иванов Иван Петрович", ...extra, `Выписка по Договору за период с ${from} по ${to}`, `Входящий остаток на ${from} ${opening} ₽`, ...YA_HEAD, ...rows.flat(), `Исходящий остаток за ${to} ${totals[0]} ₽`, `Всего расходных операций ${totals[1]} ₽`, `Всего приходных операций ${totals[2]} ₽`, "С уважением,"];
}
const y = (text: string, day: string, time: string, sum: string) => [`${text} ${day} ${day} ${sum} ₽ ${sum} ₽`, `в ${time}`];

const col = (y0: number, page: number, cells: [number, string][]): PdfLine => ({ page, y: y0, size: 9, cells: cells.map(([x, text]) => ({ x, text })) });
function contract(rows: PdfLine[], p: { plus: string; minus: string; bonus?: string; open?: string; close: string; from?: string; to?: string }): PdfLine[] {
  return [
    col(700, 1, [[338, "ИВАНОВ ИВАН ПЕТРОВИЧ"]]),
    col(680, 1, [[60, "Выписка по договору №5000001234"]]),
    col(660, 1, [[55, `Баланс на ${p.from ?? "05.03.26"}`], [250, `${p.open ?? "100.00"} ₽`]]),
    col(640, 1, [[55, "•"], [67, "Поступления"], [240, `${p.plus} ₽`]]),
    col(620, 1, [[55, "•"], [67, "Расходы"], [235, `- ${p.minus} ₽`]]),
    ...(p.bonus ? [col(600, 1, [[55, "•"], [67, "Кэшбэк"], [256, `${p.bonus} ₽`]])] : []),
    col(580, 1, [[55, `Баланс на ${p.to ?? "04.04.26"}`], [250, `${p.close} ₽`]]),
    col(560, 1, [[60, "Операции по карте № 220070******1111 ИВАНОВ ИВАН"]]),
    col(540, 1, [[55, `Расходы: ${p.minus} ₽`]]),
    col(520, 1, [[55, "Дата и время"], [135, "Дата"], [433, "Сумма"], [513, "Сумма"]]),
    col(510, 1, [[55, "операции"], [135, "обработки"], [215, "Описание"], [421, "операции"], [481, "в валюте счёта"]]),
    ...rows,
  ];
}
const tb = (at: number, page: number, day: string, text: string, sum: string) => col(at, page, [[55, day], [135, day.slice(0, 8)], [215, text], [420, `${sum} ₽`], [500, `${sum} ₽`]]);

async function files() {
  // архив
  const both = zip([{ name: "a.txt", data: bytes("раз") }, { name: "b/", data: bytes("") }, { name: "b/c.txt", data: bytes("два".repeat(400)), plain: true }], "комментарий банка");
  const got = await unzip(both, () => true);
  eq(got.map((e) => [e.name, new TextDecoder().decode(e.data).length]), [["a.txt", 3], ["b/c.txt", 1200]], "архив распакован, сжатый и нет");
  eq((await unzip(both, (n) => n === "a.txt")).length, 1, "лишние файлы не трогаем");
  eq(await Promise.all([later(unzip(both.slice(0, 40), () => true)), later(unzip(zip([{ name: "x.txt", data: bytes("x"), locked: true }]), () => true))]), ["not-statement", "not-statement"], "битый архив и архив с паролем");
  eq([kindOfFile(both), kindOfFile(alfaBook()), kindOfFile(bytes("%PDF-1.7")), kindOfFile(bytes("1CClientBankExchange")), kindOfFile(bytes('{ "format": "finance-answers" }'))], ["zip", "xlsx", "pdf", "1c", "answers"], "вид файла по содержимому");
  eq(code(() => kindOfFile(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10]))), "not-statement", "снимок экрана не берём");

  // таблица
  const rows: SheetRow[] = await readSheet(alfaBook());
  eq([isAlfaTable(rows), rows[9].get("L")?.includes("KIOSK & CO"), rows[0].get("A")], [true, true, "Выписка по счету"], "ячейки прочитаны, разрезанный текст склеен");
  const st = parseAlfaTable(rows);
  eq([st.bank, st.kind, st.tail, st.from, st.to, st.owner], ["alfa", "card", "7294", "2026-10-15", "2026-11-30", "Иванов И. П."], "счёт, владелец и период, счёт открыли позже начала");
  eq([st.openingKop, st.closingKop, st.inKop, st.outKop, st.held], [0, 629900, 1050000, 410050, { count: 1, kop: 10050 }], "итоги, остаток и непроведённая покупка");
  eq(st.rows.map((r) => [r.date, r.processed, r.kop, r.card ?? "", r.mcc ?? ""]), [["2026-11-05", "2026-11-05", 1050000, "", ""], ["2026-11-06", "2026-11-09", -410000, "*7294", "5499"], ["2026-11-07", "2026-11-07", -50, "", ""]], "день покупки, а не проводки, карта и вид магазина");
  // покупку провели: ключ у неё тот же, что был бы и раньше
  const next = parseAlfaTable(await readSheet(alfaBook(LINES.map((l) => ({ ...l, done: l.done === "HOLD" ? "30.11.2026" : l.done, code: l.code || "CRD_9ZZ9ZZ" })))));
  eq([next.held, next.rows.length, next.rows.slice(0, 3).map((r) => r.key)], [undefined, 4, st.rows.map((r) => r.key)], "проведённая покупка пришла строкой, остальные ключи те же");
  eq([code(() => parseAlfaTable([])), await later(readFile(alfaBook(LINES, { out: "4\u00a0200 RUR" }), noPdf)), await later(readFile(alfaBook(LINES.map((l) => ({ ...l, sum: "много" }))), noPdf))], ["not-statement", "mismatch", "mismatch"], "итоги не сошлись, файл не берём");
  eq([parseAlfaTable(await readSheet(alfaBook(LINES, { made: "03.12.2026" }))).closingKop, await later(readFile(book([{ A: "Прайс" }]), noPdf))], [null, "not-statement"], "остаток на другой день не годится, чужая таблица тоже");

  // архив с выпиской внутри, как его отдаёт банк
  const answers = bytes(JSON.stringify({ format: "finance-answers", groups: { "+пётр": { kind: "skip" } }, rows: {} }));
  const pack = await readFile(zip([{ name: "Счёт.xlsx", data: alfaBook() }, { name: "__MACOSX/._Счёт.xlsx", data: bytes("мусор") }, { name: "ответы.json", data: answers }, { name: "readme.md", data: bytes("# нет") }]), noPdf);
  eq([pack.statements.length, pack.answers.length], [1, 1], "из архива взяты выписка и ответы, служебные файлы нет");
  const lost: string[] = [];
  const part = await readFile(zip([{ name: "a.xlsx", data: alfaBook() }, { name: "b/плохой.txt", data: bytes("просто текст") }]), { ...noPdf, onFail: (n) => lost.push(n) });
  eq([part.statements.length, lost], [1, ["плохой.txt"]], "один негодный файл в архиве остальным не мешает");
  eq(await later(readFile(zip([{ name: "a.doc", data: bytes("x") }]), noPdf)), "not-statement", "архив без выписок");
}

// ----- Две выписки Яндекса в одном файле -----
{
  const MOVE = "Перенос денежных средств с ЭДС на банковский счёт";
  const first = yandex("01.07.2026", "10.08.2026", "1 000,00", [y("Оплата товаров и услуг KIOSK", "05.07.2026", "10:00", "–400,00"), y(MOVE, "10.08.2026", "09:00", "–600,00")], ["0,00", "–1 000,00", "+0,00"]);
  const second = yandex("10.08.2026", "30.11.2026", "0,00", [y(MOVE, "10.08.2026", "09:00", "+600,00"), y("Входящий перевод СБП, Пётр Тестович К., +7 900 000-00-05, Сбербанк", "11.08.2026", "12:00", "+250,50")], ["850,50", "–0,00", "+850,50"], ["открыт счёт 40817810000000005678"]);
  const list = parseStatements(linesFromText([["Файл содержит две выписки"], first, second]));
  eq([list.length, list[0].from, list[0].to, list[0].openingKop, list[0].closingKop, list[0].tail], [1, "2026-07-01", "2026-11-30", 100000, 85050, "5678"], "кошелёк и счёт сложены в одну выписку");
  eq([list[0].rows.map((r) => r.kop), list[0].inKop, list[0].outKop], [[-40000, 25050], 25050, 40000], "перенос денег не операция");
  // не тот случай: вторая выписка про другие деньги
  const other = yandex("10.08.2026", "30.11.2026", "77,00", [y("Оплата товаров и услуг KIOSK", "12.08.2026", "10:00", "–7,00")], ["70,00", "–7,00", "+0,00"]);
  eq(parseStatements(linesFromText([first, other])).map((s) => s.rows.length), [2, 1], "две разные выписки остаются двумя");
  eq(code(() => parseStatements(linesFromText([first, second.map((l) => l.replace("+250,50 ₽ +250,50", "+250,00 ₽ +250,00"))]))), "mismatch", "вторая часть не сошлась, файл не берём");
}
// Платёж по кредиту печатают частями
{
  const LOAN = "по договору № CL20260301000000001111";
  const st = parseStatement(linesFromText([yandex("01.11.2026", "30.11.2026", "10 000,00", [
    y(`Погашение процентов за пользование кредитом ${LOAN}`, "05.11.2026", "09:00", "–100,00"),
    y(`Погашение основного долга ${LOAN}`, "05.11.2026", "09:00", "–2 000,50"),
    y("Погашение основного долга по договору № КС20260301000000002222", "05.11.2026", "09:30", "–500,00"),
    y(`Погашение основного долга ${LOAN}`, "05.11.2026", "21:00", "–899,50"),
    y(`Погашение основного долга ${LOAN}`, "28.11.2026", "09:00", "–3 000,00"),
  ], ["3 500,00", "–6 500,00", "+0,00"])]));
  eq(st.rows.map((r) => [r.date, r.kop, r.loan?.interestKop]), [["2026-11-05", -300000, 10000], ["2026-11-05", -50000, 0], ["2026-11-28", -300000, 0]], "части за день это один платёж, договоры не смешаны");
  eq(st.rows.map((r) => { const d = describeRow(r, "yandex"); return [d.kind, d.place, d.loan ?? "", d.card ?? false]; }), [["credit", "кредит ··1111", "1111", false], ["credit", "кредитная карта", "", true], ["credit", "кредит ··1111", "1111", false]], "кредит узнан по договору, кредитная карта отдельно");
}

// ----- Выписка по договору Т-Банка -----
{
  const ROWS = [
    tb(490, 1, "10.03.26", "Пополнение. Система быстрых платежей", "+ 1 500.00"),
    tb(470, 1, "11.03.26 10:00", "Оплата в MAGNIT MM KIOSK KAZAN", "700.00"),
    col(459, 1, [[215, "RUS"]]),
    tb(440, 1, "11.03.26 10:20", "Отмена операции оплаты", "+ 50.00"),
    col(429, 1, [[215, "MAGNIT MM KIOSK KAZAN RUS"]]),
    tb(410, 1, "12.03.26", "Возврат покупки через СБП. https://site.", "+ 150.00"),
    col(795, 2, [[215, "example"]]),
    tb(770, 2, "13.03.26 22:00", "Кэшбэк за обычные покупки", "+ 25.00"),
    col(740, 2, [[60, "Операции по карте № 220070******2222 ИВАНОВ ИВАН"]]),
    col(720, 2, [[55, "Расходы: 150.00 ₽"]]),
    col(700, 2, [[55, "Дата и время"], [135, "Дата"], [433, "Сумма"], [513, "Сумма"]]),
    tb(680, 2, "14.03.26", "Внешний перевод по номеру телефона", "150.00"),
    col(669, 2, [[215, "+79000000001"]]),
  ];
  const st = parseStatement(contract(ROWS, { plus: "1 650.00", minus: "800.00", bonus: "25.00", close: "975.00" }));
  eq([st.bank, st.tail, st.owner, st.from, st.to, st.openingKop, st.closingKop, st.inKop, st.outKop], ["tbank", "1234", "Иванов Иван Петрович", "2026-03-05", "2026-04-04", 10000, 97500, 172500, 85000], "итоги с кешбэком и отменой");
  eq(st.rows.map((r) => [r.date, r.time ?? "", r.kop, r.card, r.text]), [
    ["2026-03-10", "", 150000, "*1111", "Пополнение. Система быстрых платежей"],
    ["2026-03-11", "10:00", -70000, "*1111", "Оплата в MAGNIT MM KIOSK KAZAN RUS"],
    ["2026-03-11", "10:20", 5000, "*1111", "Отмена операции оплаты MAGNIT MM KIOSK KAZAN RUS"],
    ["2026-03-12", "", 15000, "*1111", "Возврат покупки через СБП. https://site.example"],
    ["2026-03-13", "22:00", 2500, "*1111", "Кэшбэк за обычные покупки"],
    ["2026-03-14", "", -15000, "*2222", "Внешний перевод по номеру телефона +79000000001"],
  ], "знак, карта и перенос описания на новую страницу");
  eq([code(() => parseStatement(contract(ROWS.slice(1), { plus: "1 650.00", minus: "800.00", bonus: "25.00", close: "975.00" }))), code(() => parseStatement(contract(ROWS.filter((_, i) => i !== 1), { plus: "1 650.00", minus: "800.00", bonus: "25.00", close: "975.00" })))], ["mismatch", "mismatch"], "потерянная строка видна по итогам");

  // дыра между месяцами
  const one = (from: string, to: string, open: string, close: string, day: string) => parseStatement(contract([tb(490, 1, day, "Оплата в KIOSK", "10.00")], { plus: "0.00", minus: "10.00", open, close, from, to }));
  const near = mergeStatements([one("05.03.26", "04.04.26", "100.00", "90.00", "10.03.26"), one("05.04.26", "04.05.26", "90.00", "80.00", "10.04.26")]);
  const apart = mergeStatements([one("05.03.26", "04.04.26", "100.00", "90.00", "10.03.26"), one("05.05.26", "04.06.26", "300.00", "290.00", "10.05.26")]);
  eq([near.length, near[0].gaps, near[0].from, near[0].to, near[0].closingKop], [1, undefined, "2026-03-05", "2026-05-04", 8000], "месяцы склеены");
  eq([apart.length, apart[0].gaps], [1, [{ from: "2026-04-04", to: "2026-05-05", kop: 21000 }]], "пропущенный месяц виден по остатку");
}

// ----- Слова банков -----
{
  const alfa = (text: string, kop = -100) => { const d = describe(text, kop, { bank: "alfa" }); return [d.kind, d.place, d.label, d.bank ?? "", d.phone ?? ""]; };
  eq(alfa("Категория: Перевод другому клиенту Альфа-Банка.Перевод от клиента РОМАН БОРИСОВИЧ К.. Перевод денежных средств"), ["person", "роман борисович к", "Роман К.", "Альфа-Банк", ""], "Альфа, перевод человеку");
  eq(alfa("Категория: Перевод другому клиенту Альфа-Банка.Перевод клиенту РОМАН БОРИСОВИЧ К. по номеру 900***0001. Перевод денежных средств", 100), ["person", "роман борисович к", "Роман К.", "Альфа-Банк", ""], "и от него");
  eq(alfa("Категория: Перевод по СБП.Перевод C160511260000001 через Систему быстрых платежей на +7 (900) 000-00-01. Без НДС."), ["other", "перевод ··0001", "Перевод ··0001", "", "9000000001"], "телефон, а не номер операции");
  eq(alfa("Категория: Перевод по номеру телефона в Сбербанк.Перевод C190511260000001 из ПАО Сбербанк по номеру телефона от отправителя Иван И. Без НДС.", 100), ["person", "иван и", "Иван И.", "ПАО Сбербанк", ""], "отправитель из Сбера");
  eq(alfa("Категория: Оплата через Alfa Pay.Платеж C510511260000001 в Сбербанк по QR коду. Получатель ИНДИВИДУАЛЬНЫЙ ПРЕДПРИНИМАТЕЛЬ ВОРОБЬЕВ АНТОН БОРИСОВИЧ"), ["shop", "ип vorobev", "ИП Воробьев", "", ""], "оплата по коду у предпринимателя");
  eq(alfa("Категория: Исходящий платеж QR по СБП C2B.Платеж C210511260000001 в Кофе у моста через Систему быстрых платежей."), ["shop", "кофе у моста", "Кофе", "", ""], "оплата по QR");
  eq(alfa("Категория: Мобильная связь.Платеж A010511260000001 в пользу TELE2,+7900+++0001,05.11.2026,10-00-00")[2], "T2", "оплата телефона");
  eq(alfa("220015++++++7294    900001  /RU/INDIVIDUAL PREDPR>MOSCOW         20.11.26 20.11.26 3000.00       RUR MCC6536", 100).slice(0, 3), ["other", "перевод на карту от ип", "Перевод на карту от ИП"], "деньги на карту от предпринимателя это не возврат из магазина");
  eq([alfa(CARD("06-11-2026", "ALFA ISS", "6011"))[0], alfa("Такси за наш счёт", 100)[0], alfa("Выплата за операции покупок в рамках программы 'Выгодно'", 100)[0], alfa("Комиссия за перевод")[0]], ["cash", "cashback", "cashback", "fee"], "банкомат, подарки банка и комиссия");
  const own = describe("Внутрибанковский перевод между счетами, ИВАНОВ И. П..Со счёта 40817810000000001111 на счёт 40817810000000002222", -100, { bank: "alfa" });
  eq([own.kind, own.inside, describe("Перевод между счетами одного клиента", 100, { bank: "yandex" }).inside], ["own", true, true], "второй счёт в том же банке");

  const sber = (text: string, group: string, kop = -100) => { const d = describe(text, kop, { bank: "sber", group }); return [d.kind, d.label, d.bank ?? ""]; };
  eq([sber("Перевод в Ozon Bank (Ozon)", "Перевод СБП"), sber("Перевод из T-Bank", "Перевод СБП", 100)], [["other", "Перевод в Ozon Bank", "Ozon Bank (Ozon)"], ["other", "Перевод из T-Bank", "T-Bank"]], "Сбер, банк вместо имени");
  eq([sber("СЕРВИСЫ КАФЕ RUS", "Оплата по QR–коду СБП")[1], sber("KIOSK TULA RUS", "Прочие расходы")[1]], ["Кафе", "Kiosk"], "страна отброшена, русское название цело");

  const tbank = (text: string, kop = -100) => { const d = describe(text, kop, { bank: "tbank" }); return [d.kind, d.place]; };
  eq([tbank("Перевод с договора 5000009287", 100), tbank("Внутренний перевод на договор 5000003729"), tbank("Возврат покупки через СБП. https://site.example", 100), tbank("Оплата в https://site.example")], [["other", "договор ··9287"], ["other", "договор ··3729"], ["refund", "site.example"], ["shop", "site.example"]], "Т-Банк, чужой договор и возврат с того же сайта");
  const ip = (t: string) => describe(t, -100, { bank: "yandex" }).place;
  eq([ip("Оплата товаров и услуг IP VOROBJEV A.B."), ip("Оплата товаров и услуг EVO_VOROBJEV A.B"), ip("Оплата товаров и услуг ИП ВОРОБЬЕВ АНТОН БОРИСОВИЧ"), ip("Оплата товаров и услуг STANCIYA KL")], ["ип vorobev", "ип vorobev", "ип vorobev", "stanciya kl"], "один ларёк в разных написаниях");
  eq([describe("Оплата по ЛС 5000000000 за период 202609 Без НДС", -1).label, describe("Оплата СБП QR (superVPN_BOT)", -1).label, describe("Оплата Сбер QR (Кафе у моста_P_QR)", -1).place], ["Коммуналка", "VPN", "кафе у моста"], "квартира, VPN и приписка кассы");
  eq([isOwner("иван и", "Иванов И. П."), isOwner("иван петрович и", "Иванов Иван Петрович"), isOwner("пётр и", "Иванов И. П."), isOwner("и п", "Иванов И. П."), sameName("Ксения Т.", "Ксюша")], [true, true, false, false, true], "владелец с инициалами, чужой и одни инициалы");
}

// ----- План -----
const NOW = 1_790_000_000_000;
const op = (id: string, date: string, amount: number, note: string, extra: Partial<Operation> = {}): Operation => ({ id, date, type: "expense_personal", category: "Остальное / разное", amount, accountId: "yandex", note, ...extra });
function app(operations: Operation[] = [], extra: Partial<AppState> = {}): AppState {
  return {
    accounts: [
      { id: "yandex", name: "Яндекс банк", baseBalance: 0 },
      { id: "sber", name: "Сбербанк", baseBalance: 0 },
      { id: "tinkoff", name: "Тинькофф", baseBalance: 0 },
      { id: "alfa", name: "Альфа-Банк", baseBalance: 0 },
      { id: "alfa-business", name: "Альфа расчётный счёт", baseBalance: 0 },
      { id: "cash", name: "Наличные", baseBalance: 0 },
    ],
    operations, credits: [], debts: [], recurring: [], templates: [], goal: { name: "", target: 0, saved: 0 }, budgets: {}, primaryAccountId: "yandex", updatedAt: 0, ...extra,
  } as unknown as AppState;
}
type Raw = [string, string, number, string, string?];
function stmt(bank: Statement["bank"], rows: Raw[], p: Partial<Statement> = {}): Statement {
  const list = rows.map(([date, time, sum, text, group]): Row => ({ date, ...(time ? { time } : {}), kop: Math.round(sum * 100), text, ...(group ? { group } : {}) }));
  const inKop = list.reduce((s, r) => s + Math.max(0, r.kop), 0);
  const outKop = list.reduce((s, r) => s + Math.max(0, -r.kop), 0);
  return { bank, kind: "card", from: "2026-11-01", to: "2026-11-30", openingKop: 0, closingKop: inKop - outKop, inKop, outKop, owner: "Иванов Иван Петрович", rows: assignKeys(list, bank[0]), ...p };
}
const plan = (state: AppState, parts: [string, Statement][], apart?: Set<string>): Batch =>
  buildBatch(state, parts.map(([id, statement]) => ({ statement, account: state.accounts.find((a) => a.id === id) ?? { id, name: id, baseBalance: 0 } })), apart);
const all = (b: Batch): PlanRow[] => b.plans.flatMap((p) => p.rows);
// Владелец согласился со всем, что предложено в вопросах
const agreed = (b: Batch): Choices => ({ ...NO_CHOICES, groups: Object.fromEntries(b.asks.map((a) => [a.key, a.target])) });
const look = (t: Target) => (t.kind === "op" ? `${t.category}, ${t.note}` : t.kind === "transfer" ? `на ${t.otherId}` : t.kind === "sub" ? `подписка ${t.ruleId}` : t.kind === "debt" ? `${t.act} ${t.person}` : t.kind);
const INSIDE = "Перевод между счетами одного клиента";

// Накопления в том же банке
{
  const rule = { id: "ai", title: "Нейросеть", type: "expense_work", category: "Claude / GPT / нейросети", amount: 25000, accountId: "yandex", dayOfMonth: 11, startMonth: "2026-06", note: "", kind: "subscription" as const };
  const ya = stmt("yandex", [["2026-11-12", "10:00", -25000, INSIDE], ["2026-11-20", "10:00", 5000, INSIDE]]);
  const alfa = stmt("alfa", [["2026-11-20", "", -5000, "Категория: Перевод по СБП.Перевод C160511260000001 через Систему быстрых платежей на +7 (900) 000-00-09. Без НДС."]]);
  const b = plan(app([], { recurring: [rule] as never }), [["yandex", ya], ["alfa", alfa]]);
  eq(b.plans[0].rows.map((r) => [look(r.target), r.sure, Boolean(r.pair)]), [["skip", false, false], ["skip", false, false]], "перевод на накопления не подписка и не пара чужому банку");
  const save = { id: "save", name: "Накопления, Яндекс", baseBalance: 0 };
  const rich = app([], { accounts: [...app().accounts, save] } as Partial<AppState>);
  eq(plan(rich, [["yandex", ya]]).plans[0].rows.map((r) => [look(r.target), r.sure]), [["на save", true], ["на save", true]], "счёт накоплений заведён, перевод идёт туда");
}
// Телефон владельца и людей известен из другой выписки
{
  const ya = stmt("yandex", [
    ["2026-11-03", "12:10", 700, "Входящий перевод СБП, Иван Петрович И., +7 900 000-00-01, Т-Банк"],
    ["2026-11-04", "12:00", 300, "Входящий перевод СБП, Роман Борисович К., +7 900 000-00-02, Альфа-Банк"],
    ["2026-11-05", "09:00", -900, "Исходящий перевод СБП, Иван Петрович И., +7 900 000-00-01, Озон Банк (Ozon)"],
  ]);
  const tb1 = stmt("tbank", [["2026-11-03", "", -700, "Внешний перевод по номеру телефона +79000000001"], ["2026-11-06", "", -2000, "Внешний перевод по номеру телефона +79000000002"], ["2026-11-07", "", -3000, "Внешний перевод по номеру телефона +79000000003"]]);
  const b = plan(app([op("1", "2026-10-01", 500, "Боря"), op("2", "2026-10-02", 500, "Боря")]), [["yandex", ya], ["tinkoff", tb1]]);
  eq(b.plans[1].rows.map((r) => [r.about.label, Boolean(r.pair)]), [["Себе по номеру телефона", true], ["Роман К.", false], ["Перевод ··0003", false]], "по телефону узнаны и владелец, и человек");
  eq(b.plans[1].rows[1].target.kind === "op" && b.plans[1].rows[1].target.note, "Роман К.", "отчество не имя: Роман Борисович это не Боря");
  const ozon = b.plans[0].rows[2];
  eq([ozon.about.place, look(ozon.target), ozon.sure], ["себе, ozon", "skip", false], "себе в банк, которого нет в приложении: не трата и не чужой счёт");
}
// Память о месте
{
  const shop = (d: string, n: number) => [d, "10:00", -n, "Оплата товаров и услуг PROFI.RU"] as Raw;
  const days = ["01", "02", "03", "04", "05", "06", "07", "08"];
  const ops = days.map((d, i) => op(`p${d}`, `2026-11-${d}`, 100 + i, i === 3 ? "Пятерочка" : "", i === 3 ? {} : { type: "expense_work", category: "Profi" }));
  const b = plan(app(ops), [["yandex", stmt("yandex", [...days.map((d, i) => shop(`2026-11-${d}`, 100 + i)), shop("2026-11-20", 777)])]]);
  eq(look(b.plans[0].rows[8].target), "Profi, Profi", "одна случайная подпись место не переименует");
}
// Залог вернулся
{
  const b = plan(app(), [["tinkoff", stmt("tbank", [
    ["2026-11-03", "10:00", -150, "Оплата в https://site.example"], ["2026-11-03", "", 150, "Возврат покупки через СБП. https://site.example"], ["2026-11-03", "10:30", -45, "Оплата в https://site.example"],
    ["2026-11-10", "10:00", -150, "Оплата в https://site.example"], ["2026-11-20", "", 150, "Возврат покупки через СБП. https://site.example"],
  ])]]);
  eq(b.plans[0].rows.map((r) => r.undone ?? false), [true, true, false, false, false], "залог в тот же день не трата и не доход, возврат через неделю это возврат");
  eq([summarize(b, NO_CHOICES).adding, b.asks.length], [3, 0], "мелочь не спрашиваем");
}
// Мелочь и крупное
{
  const b = plan(app(), [["yandex", stmt("yandex", [["2026-11-03", "10:00", -400, "Оплата товаров и услуг KIOSK A"], ["2026-11-04", "10:00", -1400, "Оплата товаров и услуг NEVEDOMO"], ["2026-11-05", "10:00", -300, "Исходящий перевод СБП, Анна Тестовна Т., +7 900 000-00-03, Сбербанк"]])]]);
  eq(b.asks.map((a) => a.label), ["Nevedomo", "Анна Т."], "спрашиваем про людей и про то, что крупнее тысячи");
}
// Память говорит «с Яндекса», а выписка Яндекса это не показывает
{
  const past = [op("a", "2026-11-02", 500, "", { type: "transfer", category: "", toAccountId: "tinkoff" }), op("b", "2026-11-03", 600, "", { type: "transfer", category: "", toAccountId: "tinkoff" })];
  const TOP = "Пополнение. Система быстрых платежей";
  const t = stmt("tbank", [["2026-11-02", "", 500, TOP], ["2026-11-03", "", 600, TOP], ["2026-11-10", "", 3000, TOP]]);
  const ya = stmt("yandex", [["2026-11-02", "10:00", -500, "Исходящий перевод СБП, Иван Петрович И., +7 900 000-00-01, Т-Банк"], ["2026-11-03", "10:00", -600, "Исходящий перевод СБП, Иван Петрович И., +7 900 000-00-01, Т-Банк"]]);
  const last = (b: Batch) => { const r = b.plans.find((p) => p.accountId === "tinkoff")!.rows[2]; return [look(r.target), r.sure]; };
  eq([last(plan(app(past), [["tinkoff", t]])), last(plan(app(past), [["yandex", ya], ["tinkoff", t]]))], [["Прочий доход, Пополнение", false], ["Прочий доход, Пополнение", false]], "под словом «Пополнение» бывают все подряд, по прошлым разам не угадываем");
}
// Перевод внесён руками один раз за два
{
  const two: Raw[] = [["2026-11-03", "10:00", -1000, "Исходящий перевод СБП, Иван Петрович И., +7 900 000-00-01, Сбербанк"], ["2026-11-04", "20:15", -1000, "Исходящий перевод СБП, Иван Петрович И., +7 900 000-00-01, Сбербанк"]];
  const back: Raw[] = [["2026-11-03", "10:00", 1000, "Перевод из Yandex", "Перевод СБП"], ["2026-11-04", "20:15", 1000, "Перевод из Yandex", "Перевод СБП"]];
  const own = (id: string, date: string, to: string) => op(id, date, 1000, "", { type: "transfer", category: "", toAccountId: to });
  const b = plan(app([own("1", "2026-11-03", "sber"), own("2", "2026-11-04", "tinkoff")]), [["yandex", stmt("yandex", two)], ["sber", stmt("sber", back)]]);
  eq(all(b).map((r) => r.status), ["matched", "matched", "matched", "matched"], "вторая сторона внесённого перевода второй записи не даёт");
}
// Реестр с расчётного счёта: номер один в двух файлах
{
  const NO = "770000000012061126AB1C";
  const card = stmt("alfa", [["2026-11-06", "", 9000, `ИНОЙ ПЕРЕВОД, НЕ ОТН К ДР ПЕРЕВОДАМ. Основание ${NO} Платёжное поручение №1 от 06.11.2026.`]]);
  const why0 = `ИНОЙ ПЕРЕВОД, НЕ ОТН К ДР ПЕРЕВОДАМ по //Реестру// от 06.11.2026 № ${NO} к Договору`;
  const biz: Statement = { ...stmt("alfa", []), kind: "business", rows: assignKeys([{ date: "2026-11-06", kop: -900000, text: `АО "АЛЬФА-БАНК". ${why0}`, side: { name: 'АО "АЛЬФА-БАНК"', why: why0, bank: 'АО "АЛЬФА-БАНК"' } }], "r") };
  const b = plan(app(), [["alfa", card], ["alfa-business", biz]]);
  eq([summarize(b, NO_CHOICES).pairs, summarize(b, NO_CHOICES).adding, summarize(b, NO_CHOICES).incomeKop], [1, 1, 0], "зарплата себе по реестру это один перевод, а не доход");
}
// Кредит по номеру договора
{
  const loan = { id: "loan", name: "Кредит", received: 9000, receivedDate: "2026-09-05", payment: 3000, count: 4, paymentDates: ["2026-10-05", "2026-11-05", "2026-12-05", "2027-01-05"], accountId: "yandex", payments: [{ id: "p1", date: "2026-10-05", amount: 3000, accountId: "yandex" }] };
  const pay = (d: string, n: number, no: string) => [d, "09:00", -n, `Погашение кредита по договору № CL${no}`] as Raw;
  const st = stmt("yandex", [pay("2026-10-05", 3000, "20260905000000001111"), pay("2026-11-20", 2900, "20260905000000001111"), pay("2026-11-05", 3000, "20261005000000002222")], { from: "2026-10-01" });
  const b = plan(app([], { credits: [loan] } as never), [["yandex", st]]);
  eq(b.plans[0].rows.map((r) => [r.status, look(r.target)]), [["matched", "skip"], ["new", "credit"], ["new", "credit"]].map((x, i) => (i === 2 ? ["new", look(b.plans[0].rows[2].target)] : x)), "опоздавший и неполный платёж узнан по договору");
  const other = plan(app([], { credits: [{ ...loan, payments: [] }] } as never), [["yandex", stmt("yandex", [pay("2026-11-28", 12000, "20261028000000002222")])]]);
  eq([look(other.plans[0].rows[0].target), other.asks.map((a) => a.label)], ["Платёж по кредиту, ", ["Кредит ··2222"]], "про новый кредит спросим один раз");
}

// ----- До какого дня учёт вели руками -----
{
  const day = (id: string, d: number) => op(`${id}${d}`, `2026-11-${String(d).padStart(2, "0")}`, 100 + d, "Кофе");
  const hand = [1, 2, 3, 4, 5, 6].map((d) => day("h", d));
  const bot = [20, 21, 22, 23, 24, 25, 26].map((d) => day("bot-", d));
  eq([manualEra(app(hand)), manualEra(app([...hand, ...bot]))], ["2026-11-06", "2026-11-06"], "сказанное боту границу не двигает");
}

// ----- Какой файл к какому счёту -----
{
  const past = [op("1", "2026-11-03", 320, "Связь", { accountId: "alfa" }), op("2", "2026-11-04", 600, "Кафе", { accountId: "alfa" })];
  const mine = stmt("alfa", [["2026-11-03", "", -320, "x"], ["2026-11-04", "", -600.4, "y"]], { tail: "1111", from: "2026-10-15" });
  const second = stmt("alfa", [["2026-11-05", "", -10, "z"]], { tail: "2222", from: "2026-09-01" });
  let n = 0;
  const parts = assignAccounts(app(past), [second, mine], () => `new-${++n}`);
  eq(parts.map((p) => [p.statement.tail, p.account.id, p.account.name]), [["1111", "alfa", "Альфа-Банк"], ["2222", "new-1", "Альфа-Банк ··2222"]], "счёт достаётся выписке, где нашлись его записи");
}

// ----- Готовые ответы -----
{
  const raw = {
    format: "finance-answers",
    groups: {
      "+петр тестович к": { kind: "op", type: "income", category: "Проектные выплаты", note: "Сайт для кафе" },
      "-чужое": { kind: "transfer", otherId: "нет такого" },
      "-враньё": { kind: "op", type: "income", category: "Нет такой" },
      "-мусор": 5,
      __proto__x: { kind: "debt", act: "украл", person: "Пётр" },
    },
    rows: { k1: { kind: "sub", ruleId: "ai", month: "2026-13-01" }, k2: { kind: "skip" }, k3: { kind: "debt", act: "back", person: " Пётр " } },
  };
  const data = bytes(JSON.stringify(raw));
  const a = parseAnswers(data);
  eq([isAnswers(data), isAnswers(bytes('{"a":1}')), Object.keys(a.groups), a.rows], [true, false, ["+петр тестович к", "-чужое"], { k1: { kind: "sub", ruleId: "ai" }, k2: { kind: "skip" }, k3: { kind: "debt", act: "back", person: "Пётр" } }], "непонятные ответы отброшены");
  eq(Object.keys(usableAnswers(mergeAnswers([a]), app()).groups), ["+петр тестович к"], "ответ про счёт, которого нет, не считается");
  eq(code(() => parseAnswers(bytes('{"format":"finance-answers",'))), "not-statement", "битый файл ответов");

  const st = stmt("yandex", [["2026-11-03", "10:00", 5000, "Входящий перевод СБП, Пётр Тестович К., +7 900 000-00-05, Сбербанк"], ["2026-11-04", "10:00", 700, "Входящий перевод СБП, Анна Тестовна Т., +7 900 000-00-06, Сбербанк"], ["2026-11-05", "10:00", 800, "Входящий перевод СБП, Анна Тестовна Т., +7 900 000-00-06, Сбербанк"]]);
  const state = app();
  const b = plan(state, [["yandex", st]]);
  const some = { ...NO_CHOICES, ...usableAnswers(a, state), rows: { [st.rows[1].key]: { kind: "skip" } as Target } };
  eq([b.asks.length, [...answeredAsks(b, some)]], [2, ["+петр тестович к"]], "ответ не на все строки человека ещё не ответ");
  const full = { ...some, rows: { ...some.rows, [st.rows[2].key]: { kind: "skip" } as Target } };
  eq([answeredAsks(b, full).size, all(b).map((r) => look(targetOf(r, full)))], [2, ["Проектные выплаты, Сайт для кафе", "skip", "skip"]], "ответы по строкам сложились в ответ про человека");
  const after = applyBatch(state, b, full, NOW, "B");
  eq([after.operations.map((o) => [o.amount, o.note]), currentBalance(after, "yandex")], [[[5000, "Сайт для кафе"]], 6500], "записано по ответам, остаток как в банке");
  eq(undoImport(after, "B", NOW + 1).operations.filter((o) => !o.deleted).length, 0, "и отменяется");
  eq(JSON.stringify(fromPayload(JSON.parse(JSON.stringify(toPayload(after))) as never).bankRows) === JSON.stringify(after.bankRows), true, "синхронизация ничего не теряет");
}

// ----- Одни дни в двух документах Т-Банка -----
{
  const month = parseStatement(contract([
    tb(490, 1, "10.03.26", "Пополнение. Система быстрых платежей", "+ 1 500.00"),
    tb(470, 1, "11.03.26 10:00", "Оплата в KIOSK KAZAN RUS", "700.00"),
    tb(450, 1, "11.03.26 10:00", "Оплата в KIOSK KAZAN RUS", "700.00"),
    tb(430, 1, "14.03.26", "Внешний перевод по номеру телефона +79000000003", "150.00"),
  ], { plus: "1 500.00", minus: "1 550.00", close: "50.00" }));
  const row = (day: string, time: string, sum: string, text: string) => [`${day} ${day} ${sum} ₽ ${sum} ₽ ${text} 1111`, `${time} ${time}`];
  const spravka = (from: string, to: string, rows: string[][], plus: string, minus: string) =>
    parseStatement(linesFromText([[
      "Справка о движении средств", "АО «ТБанк»", "Иванов Иван Петрович", "Дата заключения договора: 01.02.2020", "Номер договора: 5000001234", "Номер лицевого счета: 40817810000000009794",
      `Движение средств за период с ${from} по ${to}`, "Дата и время Дата Сумма в валюте Сумма операции Описание Номер", "операции списания операции в валюте карты операции карты", ...rows.flat(), `Пополнения: ${plus} ₽`, `Расходы: ${minus} ₽`, "С уважением,",
    ]]));
  const same = [
    row("14.03.2026", "12:40", "-150.00", "Внешний перевод на другую карту, +79000000003"),
    row("11.03.2026", "10:00", "-700.00", "Оплата в KIOSK KAZAN RUS"), row("11.03.2026", "10:00", "-700.00", "Оплата в KIOSK KAZAN RUS"),
    row("10.03.2026", "18:35", "+1 500.00", "Пополнение через СБП"),
  ];
  const fresh = spravka("08.03.2026", "20.04.2026", [row("10.04.2026", "09:00", "-20.50", "Оплата в KIOSK KAZAN RUS"), ...same], "1 500.00", "1 570.50");
  eq([month.tail, fresh.tail], ["1234", "1234"], "счёт узнан по номеру договора в обоих документах");
  const [one, ...others] = mergeStatements([fresh, month]);
  eq([others.length, one.from, one.to, one.closingKop, one.printed, one.gaps, one.inKop, one.outKop], [0, "2026-03-05", "2026-04-20", null, { date: "2026-04-04", kop: 5000 }, undefined, 150000, 157050], "общие дни не задвоены, остаток помним с последнего раза, когда его печатали");
  eq(one.rows.map((r) => [r.date, r.time, r.kop]).sort(), [["2026-03-10", "18:35", 150000], ["2026-03-11", "10:00", -70000], ["2026-03-11", "10:00", -70000], ["2026-03-14", "12:40", -15000], ["2026-04-10", "09:00", -2050]], "время взято из того документа, где оно есть");
  const load = (state: AppState, st: Statement, id: string, at: number) => { const b = plan(state, [["tinkoff", st]]); return { b, after: applyBatch(state, b, agreed(b), at, id) }; };
  const both = load(app(), one, "A", NOW);
  eq([both.after.operations.length, currentBalance(both.after, "tinkoff")], [5, 29.5], "остаток посчитан от напечатанного");

  // те же файлы, но по одному и в разные дни
  const first = load(app(), month, "A", NOW);
  const second = load(first.after, fresh, "B", NOW + 1000);
  const live = (s: AppState) => s.operations.filter((o) => !o.deleted).length;
  eq([second.b.plans[0].rows.map((r) => r.status).sort(), live(second.after), currentBalance(second.after, "tinkoff")], [["known", "known", "known", "known", "new"], 5, 29.5], "загруженное по выписке справка не задваивает");
  eq([second.b.plans[0].missed, load(second.after, fresh, "C", NOW + 2000).b.plans[0].rows.every((r) => r.status === "known"), load(second.after, month, "D", NOW + 3000).b.plans[0].rows.every((r) => r.status === "known")], [null, true, true], "и в третий раз тоже, в любом порядке");
  const undone = undoImport(second.after, "B", NOW + 4000);
  eq([live(undone), currentBalance(undone, "tinkoff"), load(undone, fresh, "E", NOW + 5000).b.plans[0].rows.filter((r) => r.status === "new").length], [4, 50, 1], "отмена второй загрузки первую не трогает");
  // то, что решили не учитывать, второй раз не спросят
  const skipped = applyBatch(app(), plan(app(), [["tinkoff", month]]), { ...NO_CHOICES, rows: { [month.rows[3].key]: { kind: "skip" } } }, NOW, "A");
  eq(load(skipped, fresh, "B", NOW + 1000).b.asks.length, 0, "решение не учитывать помнится");
  // другая операция на ту же сумму в тот же день: время разное
  const extra = spravka("08.03.2026", "20.04.2026", [...same, row("11.03.2026", "15:00", "-700.00", "Оплата в KIOSK KAZAN RUS")], "1 500.00", "2 250.00");
  eq(load(first.after, extra, "B", NOW + 1000).b.plans[0].rows.map((r) => [r.row.time, r.status]).filter(([, s]) => s === "new"), [["15:00", "new"]], "третья покупка на ту же сумму это новая");

  const renamed = spravka("08.03.2026", "20.04.2026", [row("11.03.2026", "15:00", "-700.00", "Оплата в KIOSK N2"), row("11.03.2026", "10:00", "-700.00", "Оплата в KIOSK N1"), row("11.03.2026", "10:00", "-700.00", "Оплата в KIOSK N1")], "0.00", "2 100.00");
  eq(load(first.after, renamed, "B", NOW + 1000).b.plans[0].rows.map((r) => [r.row.time, r.status]), [["15:00", "new"], ["10:00", "known"], ["10:00", "known"]], "при одинаковой сумме решает время");

  // пропуск между файлами и между загрузками
  const late = spravka("10.04.2026", "20.04.2026", [row("10.04.2026", "09:00", "-20.50", "Оплата в KIOSK KAZAN RUS")], "0.00", "20.50");
  const GAP = { from: "2026-04-04", to: "2026-04-10", kop: null };
  eq([mergeStatements([month, late])[0].gaps, load(first.after, late, "B", NOW + 1000).b.plans[0].missed], [[GAP], GAP], "пропущенные дни видно и без остатков");
  const next = spravka("05.04.2026", "20.04.2026", [row("10.04.2026", "09:00", "-20.50", "Оплата в KIOSK KAZAN RUS")], "0.00", "20.50");
  eq([mergeStatements([month, next])[0].gaps, load(first.after, next, "B", NOW + 1000).b.plans[0].missed], [undefined, null], "следующий день это не пропуск");
  const ya1 = stmt("yandex", [["2026-11-05", "10:00", 500, "Пополнение"]], { to: "2026-11-10" });
  const ya2 = stmt("yandex", [["2026-11-21", "10:00", -100, "Оплата товаров и услуг KIOSK"]], { from: "2026-11-20", openingKop: 30000, closingKop: 20000 });
  const was = applyBatch(app(), plan(app(), [["yandex", ya1]]), NO_CHOICES, NOW, "A");
  eq([plan(was, [["yandex", ya2]]).plans[0].missed, plan(was, [["yandex", { ...ya2, openingKop: 50000, closingKop: 40000 }]]).plans[0].missed], [{ from: "2026-11-10", to: "2026-11-20", kop: -20000 }, null], "остаток прежний, значит, за эти дни ничего и не было");
}

// ----- Продукты Яндекса -----
{
  const about = (product: string, no: string) => ["сообщает, что между Вами и Банком заключён договор Дата рождения 01.01.1990", `№ ${no} от 01.03.2026 в рамках продукта Паспорт РФ № 0000 000000`, `«${product}» (далее — «Договор»).`];
  const PAY = "Погашение основного долга по договору № КС20260301000000002222";
  const rows = [y("Оплата товаров и услуг KIOSK", "03.11.2026", "10:00", "–700,00"), y(PAY, "05.11.2026", "09:31", "+500,00")];
  const read = (product: string, opening: string, totals: [string, string, string], extra: string[] = [], list = rows) => parseStatement(linesFromText([yandex("01.11.2026", "30.11.2026", opening, list, totals, [...about(product, "КС20260301000000002222"), ...extra])]));
  const look3 = (s: Statement) => [s.kind, s.tail, s.openingKop, s.closingKop, s.limitKop];
  const debt = read("Кредитная карта Пэй", "–1 000,00", ["–1 200,00", "–700,00", "+500,00"]);
  eq(look3(debt), ["credit_card", "2222", -100000, -120000, undefined], "кредитка узнана по названию продукта, долг с минусом");
  eq(look3(read("Кредитная карта Пэй", "1 000,00", ["1 200,00", "–700,00", "+500,00"])), ["credit_card", "2222", -100000, -120000, undefined], "долг напечатан без минуса");
  eq(look3(read("Карта с кредитным лимитом", "9 000,00", ["8 800,00", "–700,00", "+500,00"], ["Кредитный лимит 10 000,00 ₽"])), ["credit_card", "2222", -100000, -120000, 1000000], "вместо долга напечатан остаток лимита");
  eq(code(() => read("Потребительский кредит", "1 000,00", ["800,00", "–700,00", "+500,00"])), "not-statement", "выписка по самому кредиту не нужна");
  const save = read("Накопительный счёт", "1 000,00", ["1 500,00", "–0,00", "+500,00"], [], [y(INSIDE, "05.11.2026", "09:31", "+500,00")]);
  eq([save.kind, newAccountName(app(), save), accountFor(app(), save)], ["deposit", "Яндекс Банк, накопления", null], "накопления с такой же таблицей не садятся на карту");

  const split = (name: string, more: AppState["accounts"] = []) => app([], { accounts: [...app().accounts, { id: "cc", name, baseBalance: 0, kind: "credit_card", creditLimit: 10000 }, ...more] } as Partial<AppState>);
  eq(accountFor(split("Сплит", [{ id: "x", name: "Кредитка", baseBalance: 0, kind: "credit_card" }]), debt), "cc", "из двух кредиток Яндексу подходит Сплит");
  eq([accountFor(split("Сплит"), debt), accountFor(split("Кредитка"), debt), accountFor(split("Сбер, кредитка"), debt), accountFor(app(), debt)], ["cc", "cc", null, null], "кредитка ложится на свой счёт, даже если банк в имени не назван");

  // погашение видно и в карте, и в кредитке
  const card = stmt("yandex", [["2026-11-05", "09:30", -500, PAY], ["2026-11-06", "10:00", -90, "Оплата товаров и услуг KIOSK"]]);
  const s = split("Сплит");
  const b = plan(s, [["yandex", card], ["cc", debt]]);
  const after = applyBatch(s, b, NO_CHOICES, NOW, "A");
  eq([summarize(b, NO_CHOICES).pairs, summarize(b, NO_CHOICES).incomeKop, currentBalance(after, "cc"), after.operations.filter((o) => o.type === "transfer").map((o) => [o.accountId, o.toAccountId, o.amount])], [1, 0, -1200, [["yandex", "cc", 500]]], "погашение это один перевод, а не доход");
  const alone = applyBatch(s, plan(s, [["yandex", card]]), NO_CHOICES, NOW, "A");
  const then = plan(alone, [["cc", debt]]);
  eq([then.plans[0].rows.map((r) => r.status), applyBatch(alone, then, NO_CHOICES, NOW + 1000, "B").operations.length], [["new", "matched"], 3], "и если кредитку догрузили потом");

  // «Сплит»: дата одна, знаков и остатков нет, внизу оборот, долг и свободный лимит
  const slip = (list: string[], out: string, inn: string, owed = "800,00", low = [`Доступный лимит 9 200,00 ₽`, `Задолженность по лимиту ${owed} ₽`]) => parseStatement(linesFromText([[
    "Исх. № 000000000000001", "Выписка по договору Дата 30.11.2026", ...about("Супер Сплит (ранее «Сплит»)", "КС20260301000000002222"), "Выписка по Договору за период с 01.11.2026 по 30.11.2026",
    "Описание операции Дата операции Сумма в валюте Сумма в валюте", "операции Договора", ...list,
    `Всего расходных операций ${out} ₽`, `Всего приходных операций ${inn} ₽`, ...low, "С уважением,",
  ]]));
  const LIST = ["Оплата СБП QR ИП ПРОБНИКОВА АННА 03.11.2026 250,00 ₽ 250,00 ₽", "ПЕТРОВНА", "Погашение основного долга по договору 05.11.2026 500,00 ₽ 500,00 ₽", "Возврат по операции KIOSK 06.11.2026 50,00 ₽ 50,00 ₽", "Оплата товаров и услуг SHOP 07.11.2026 10,00 USD 900,00 ₽"];
  const sl = slip(LIST, "1 150,00", "550,00");
  eq([...look3(sl), sl.from, sl.to], ["credit_card", "2222", -20000, -80000, 1000000, "2026-11-01", "2026-11-30"], "Сплит: долг на начало посчитан по обороту");
  eq(sl.rows.map((r) => [r.kop, r.foreign ?? "", r.text]), [[-25000, "", "Оплата СБП QR ИП ПРОБНИКОВА АННА ПЕТРОВНА"], [50000, "", "Погашение основного долга по договору"], [5000, "", "Возврат по операции KIOSK"], [-90000, "10,00 USD", "Оплата товаров и услуг SHOP"]], "Сплит: что приход, а что трата, видно по словам");
  eq([code(() => slip(LIST, "1 150,00", "500,00")), code(() => slip(LIST.slice(1), "1 150,00", "550,00")), code(() => slip(LIST, "1 150,00", "550,00", "800,00", []))], ["mismatch", "mismatch", "no-totals"], "Сплит: не сошлось с оборотом или нет долга, файл не принят");
  const both = applyBatch(s, plan(s, [["yandex", card], ["cc", sl]]), NO_CHOICES, NOW, "A");
  eq([currentBalance(both, "cc"), both.operations.filter((o) => o.type === "transfer").map((o) => [o.accountId, o.toAccountId, o.amount])], [-800, [["yandex", "cc", 500]]], "Сплит: погашение нашло пару на карте");

  // накопления догрузили потом: переводы, которые тогда пропустили, теперь видны
  const main = stmt("yandex", [["2026-11-05", "09:31", -500, INSIDE]], { openingKop: 90000, closingKop: 40000 });
  const one = applyBatch(app(), plan(app(), [["yandex", main]]), NO_CHOICES, NOW, "A");
  const two = buildBatch(one, [{ statement: save, account: { id: "save", name: "Яндекс Банк, накопления", baseBalance: 1000 } }]);
  const done = applyBatch(one, two, NO_CHOICES, NOW + 1000, "B");
  eq([one.operations.length, done.operations.map((o) => [o.type, o.accountId, o.toAccountId]), currentBalance(done, "yandex"), currentBalance(done, "save")], [0, [["transfer", "yandex", "save"]], 400, 1500], "накопления приходят отдельно, остаток карты не сдвигается");
}

// ----- Операции, переписанные со снимков экрана -----
async function screens() {
  type Line = [string, string, string, string?];
  const file = (rows: Line[], closing: string, more: Record<string, unknown> = {}) => bytes(JSON.stringify({ format: "finance-rows", bank: "tbank", tail: "1234", from: "2026-04-05", to: "2026-04-20", opening: "50.00", closing, rows: rows.map(([date, sum, text, time]) => ({ date, sum, text, ...(time ? { time } : {}) })), ...more }));
  const read = async (data: Uint8Array) => (await readFile(data, noPdf)).statements[0];
  const ROWS: Line[] = [
    ["2026-04-08", "3000.00", "Себе из другого банка, Яндекс"], ["2026-04-09", "-150.00", "Оплата в samokat.test"], ["2026-04-09", "150.00", "Возврат, samokat.test"], ["2026-04-09", "-70.50", "Оплата в samokat.test"],
    ["2026-04-10", "-1000.00", "Снятие в банкомате Т-Банк"], ["2026-04-11", "700.00", "Борис К."], ["2026-04-12", "-200.00", "Себе в другой банк, Сбербанк"],
  ];
  const data = file(ROWS, "2479.50");
  const st = await read(data);
  eq([kindOfFile(data), st.bank, st.kind, st.tail, st.openingKop, st.closingKop, st.rows.length], ["rows", "tbank", "card", "1234", 5000, 247950, 7], "файл со снимков читается как выписка");
  const later2 = (d: Uint8Array) => later(readFile(d, noPdf));
  eq(await Promise.all([later2(file(ROWS, "2479.51")), later2(file(ROWS.slice(1), "2479.50"))]), ["mismatch", "mismatch"], "не сошлось до копейки, не принят");
  eq(
    await Promise.all([later2(bytes('{"format":"finance-rows",')), later2(file(ROWS, "2479.50", { bank: "нет такого" })), later2(file(ROWS, "2479.50", { to: "2026-04-11" })), later2(file(ROWS, "2479.50", { opening: 50 })), later2(file([["2026-04-08", "1.00", " "]], "51.00")), later2(file([], "50.00"))]),
    ["not-statement", "not-statement", "not-statement", "not-statement", "not-statement", "no-rows"],
    "битый файл не принят"
  );
  eq(["Оплата по ЛС 5000000001 за период 202601", "Платеж по QR ЛС-5000000001-1 Без НДС"].map((x) => [describe(x, -1, { bank: "alfa" }).place, describe(x, -1).label]), [["коммуналка", "Коммуналка"], ["по лицевому счету", "По лицевому счёту"]], "номер лицевого счёта в запись не попадает, квартиру выдаёт период");
  const of = (text: string, kop: number) => { const d = describe(text, kop, { bank: "tbank" }); return [d.kind, d.toSelf ?? false, d.bank ?? "", d.label]; };
  eq([of("Себе в другой банк, Сбербанк", -1), of("Себе из другого банка", 1), of("Борис К.", 1), of("Снятие в банкомате Т-Банк", -1), of("Оплата в Борис К.", -1)[0]], [["other", true, "Сбербанк", "Себе"], ["other", true, "", "Себе"], ["person", false, "", "Борис К."], ["cash", false, "", "Наличные"], "shop"], "слова из приложения банка понятны");

  // вместе с выпиской Яндекса: перевод себе это одна запись, залог за самокат не трата
  const ya = stmt("yandex", [["2026-04-08", "10:00", -3000, "Исходящий перевод СБП, Иван Петрович И., +7 900 000-00-01, Т-Банк"]], { from: "2026-04-01", to: "2026-04-20" });
  const state = app();
  const b = plan(state, [["yandex", ya], ["tinkoff", st]]);
  const after = applyBatch(state, b, NO_CHOICES, NOW, "A");
  eq([after.operations.filter((o) => o.type === "transfer").map((o) => [o.accountId, o.toAccountId, o.amount]).sort(), currentBalance(after, "tinkoff")], [[["tinkoff", "cash", 1000], ["tinkoff", "sber", 200], ["yandex", "tinkoff", 3000]], 2479.5], "переводы себе и наличные");
  eq(all(b).filter((r) => r.undone).length, 2, "залог вернули, это не трата");

  // потом пришла настоящая выписка за те же дни, словами банка и со временем
  const real = stmt("tbank", [
    ["2026-04-08", "10:00", 3000, "Пополнение. Система быстрых платежей"], ["2026-04-09", "12:00", -150, "Оплата в SAMOKAT Kazan RUS"], ["2026-04-09", "12:40", 150, "Возврат. SAMOKAT Kazan RUS"], ["2026-04-09", "12:41", -70.5, "Оплата в SAMOKAT Kazan RUS"],
    ["2026-04-10", "15:00", -1000, "Снятие наличных. Т-Банк"], ["2026-04-11", "16:00", 700, "Внутрибанковский перевод с договора 5000009287"], ["2026-04-12", "17:00", -200, "Внешний перевод по номеру телефона +79000000001"], ["2026-04-18", "18:00", -99, "Оплата в KIOSK KAZAN RUS"],
  ], { from: "2026-04-05", to: "2026-04-30", tail: "1234", openingKop: 5000, closingKop: 238050 });
  const then = plan(after, [["tinkoff", real]]);
  eq(then.plans[0].rows.map((r) => r.status), ["known", "known", "known", "known", "known", "known", "known", "new"], "настоящая выписка тех же дней ничего не задвоит");
  eq(currentBalance(applyBatch(after, then, NO_CHOICES, NOW + 1000, "B"), "tinkoff"), 2380.5, "и остаток дальше по ней");
}

files()
  .then(screens)
  .catch((e) => {
    failed++;
    console.error(e);
  })
  .finally(() => {
    console.log(`\n${passed} проверок файлов пройдено, ${failed} провалено.`);
    if (failed) process.exit(1);
  });
