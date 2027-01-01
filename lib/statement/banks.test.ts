// Тесты загрузки выписок нескольких банков. Запуск: npm test
// Все имена, места и суммы вымышлены.
import { readFileSync } from "node:fs";
import { AppState, Debt, Operation } from "../types";
import { currentBalance } from "../calc";
import { fromPayload, toPayload } from "../sync";
import { assignKeys, linesFromText, PdfLine, Row, Statement, StatementError } from "./core";
import { parseStatement } from "./parse";
import { PdfJs, readPdfLines } from "./pdf";
import { describe, sameName } from "./places";
import { mergeStatements } from "./merge";
import { accountFor } from "./owner";
import { Batch, buildBatch, Choices, NO_CHOICES, PlanRow, summarize, Target, targetOf } from "./plan";
import { applyBatch, lastImport, loadedBatches, undoImport } from "./apply";
import { findChanges } from "./changes";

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
function code(f: () => unknown): string {
  try {
    f();
    return "нет ошибки";
  } catch (e) {
    return e instanceof StatementError ? e.code : String(e);
  }
}
const text = (pages: string[][]) => parseStatement(linesFromText(pages));
const rowsOf = (st: Statement) => st.rows.map((r) => [r.date, r.time ?? "", r.kop, r.text]);

// ----- Сбер -----
const SBER_HEAD = [
  "ДАТА ОПЕРАЦИИ (МСК) КАТЕГОРИЯ СУММА В ВАЛЮТЕ СЧЁТА ОСТАТОК СРЕДСТВ",
  "Дата обработки¹ Описание операции Сумма в валюте В валюте счёта",
  "и код авторизации операции²",
];
const SBER = [
  [
    "900 www.sberbank.ru Заказано в СберБанк Онлайн",
    "Выписка по платёжному счёту",
    "За период 01.03.2026 — 31.03.2026",
    "Владелец счёта",
    "Иванов Иван Петрович ИТОГО ПО ОПЕРАЦИЯМ ЗА ПЕРИОД:",
    "Остаток на 01.03.2026 1 000,00",
    "Номер счёта 40817 810 1 2345 6780735 Пополнение 28 810,00",
    "Валюта Российский рубль Списание 1 389,90",
    "Дата открытия счёта 06.06.2024 Остаток на 31.03.2026 28 420,10",
    "Расшифровка операций",
    ...SBER_HEAD,
    "31.03.2026 19:24 Перевод СБП +28 810,00 28 420,10",
    "31.03.2026 832259 Перевод от К. Борис Тестович. Операция по счету",
    "****0735",
    "30.03.2026 10:00 Супермаркеты 1 313,78 −389,90",
    "31.03.2026 310850 MAGNIT 1234 TULA RUS. Операция по карте ****6118",
    "Продолжение на следующей странице",
  ],
  [
    "Выписка по платёжному счёту Страница 2 из 2",
    ...SBER_HEAD,
    "22.03.2026 05:23 Рестораны и кафе 76,12 923,88",
    "24.03.2026 697482 KAFE U MOSTA Minsk BLR. Операция по 2,50 BYN",
    "карте ****3506",
    "Дата формирования документа 07.04.2026",
  ],
];
{
  const st = text(SBER);
  eq([st.bank, st.kind, st.from, st.to, st.openingKop, st.closingKop, st.owner, st.tail], ["sber", "card", "2026-03-01", "2026-03-31", 100000, 2842010, "Иванов Иван Петрович", "0735"], "Сбер: шапка");
  eq(
    rowsOf(st),
    [
      ["2026-03-31", "19:24", 2881000, "Перевод от К. Борис Тестович"],
      ["2026-03-30", "10:00", -131378, "MAGNIT 1234 TULA RUS"],
      ["2026-03-22", "05:23", -7612, "KAFE U MOSTA Minsk BLR"],
    ],
    "Сбер: плюс это приход, без знака расход, перенос через страницу"
  );
  eq(st.rows.map((r) => [r.group, r.card, r.foreign ?? "", r.processed]), [["Перевод СБП", "*0735", "", "2026-03-31"], ["Супермаркеты", "*6118", "", "2026-03-31"], ["Рестораны и кафе", "*3506", "2,50 BYN", "2026-03-24"]], "Сбер: категория, карта, валюта, день обработки");
}
{
  // прежний вид: итоги таблицей, код авторизации в первой строке
  const wide = (closing: string, plus = "0,00") =>
    text([
      [
        "900 www.sberbank.ru",
        "Выписка по платёжному счёту",
        "ИВАНОВ ИВАН ПЕТРОВИЧ",
        "ОСТАТОК НА 30.06.2025 ВСЕГО ПОПОЛНЕНИЙ ВСЕГО СПИСАНИЙ ОСТАТОК НА 30.07.2025",
        `99 766,45 ${plus} 4 538,30 ${closing}`,
        ...SBER_HEAD,
        "30.07.2025 22:50 417367 Перевод с карты 27,00 95 228,15",
        "30.07.2025 Комиссия за операцию. Операция по счету",
        "****1111",
        "10.07.2025 19:27 473559 Оплата по QR–коду СБП 4 511,30 95 255,15",
        "10.07.2025 Билеты 7. Операция по карте ****4838",
        "Дата формирования 15.10.2025",
      ],
    ]);
  eq([wide("95 228,15").owner, wide("95 228,15").rows.map((r) => r.kop)], ["Иванов Иван Петрович", [-2700, -451130]], "Сбер: вид с таблицей итогов и имя заглавными");
  eq(wide("95 228,15", "13,00").inKop, 0, "Сбер: неверный итог в шапке не страшен, если цепочка остатков сходится");
  eq(code(() => wide("95 000,00", "13,00")), "mismatch", "Сбер: не сходится ни шапка, ни цепочка");
}
{
  const card = text([
    [
      "Заказано в СберБанк Онлайн www.sberbank.ru",
      "Выписка по счёту кредитной карты",
      "За период 27.04.2026 — 25.05.2026",
      "Кредитный лимит 350 000,00 ₽ Остаток на 27.04.2026 346 101,00",
      "Пополнение 1 000,00",
      "Списание 2 932,86",
      "Остаток на 25.05.2026 344 168,14",
      "ДАТА ОПЕРАЦИИ (МСК) КАТЕГОРИЯ СУММА В РУБЛЯХ ОСТАТОК СРЕДСТВ",
      "25.05.2026 16:29 Супермаркеты 2 932,86 344 168,14",
      "25.05.2026 967268 LENTA TULA RUS. Операция по карте ****7942",
      "02.05.2026 10:00 Прочие операции +1 000,00 347 101,00",
      "02.05.2026 967269 Погашение задолженности. Операция по карте ****7942",
    ],
  ]);
  eq([card.kind, card.openingKop, card.closingKop, card.limitKop], ["credit_card", -389900, -583186, 35000000], "Кредитная карта Сбера: остаток это лимит минус долг");
}

{
  // длинная категория переносится, у свежей операции остаток ещё не напечатан
  const line = (y: number, cells: [number, string][]): PdfLine => ({ page: 1, y, size: 7, cells: cells.map(([x, t]) => ({ x, text: t })) });
  const st = parseStatement([
    line(700, [[48, "Выписка по платёжному счёту"], [165, "www.sberbank.ru"]]),
    line(680, [[60, "Владелец счёта"], [353, "Остаток на 01.05.2026"], [530, "500,00"]]),
    line(670, [[60, "Иванов Иван Петрович"], [353, "Пополнение"], [530, "0,00"]]),
    line(660, [[353, "Списание"], [530, "150,00"]]),
    line(650, [[353, "Остаток на 31.05.2026"], [530, "350,00"]]),
    line(600, [[48, "ДАТА ОПЕРАЦИИ (МСК)"], [155, "КАТЕГОРИЯ"], [400, "СУММА В ВАЛЮТЕ СЧЁТА"], [500, "ОСТАТОК СРЕДСТВ"]]),
    line(580, [[48, "31.05.2026"], [105, "10:00"], [155, "Перевод с использованием"], [440, "100,00"]]),
    line(570, [[155, "реквизитов счёта"]]),
    line(560, [[48, "31.05.2026"], [105, "123456"], [155, "Перевод для К. Борис"]]),
    line(550, [[155, "Тестович. Операция по карте ****1111"]]),
    line(530, [[48, "30.05.2026"], [105, "09:00"], [155, "Транспорт"], [440, "50,00"], [530, "450,00"]]),
    line(520, [[48, "30.05.2026"], [105, "123457"], [155, "METRO MOSCOW RUS"]]),
  ]);
  eq([st.owner, st.rows.map((r) => [r.kop, r.group, r.text])], ["Иванов Иван Петрович", [[-10000, "Перевод с использованием реквизитов счёта", "Перевод для К. Борис Тестович"], [-5000, "Транспорт", "METRO MOSCOW RUS"]]], "Сбер: перенос категории и строка без остатка");
}

// ----- Т-Банк -----
const TBANK = (extra: string[] = [], rest = "Оплата в MAGNIT 6774") => [
  [
    "АКЦИОНЕРНОЕ ОБЩЕСТВО «ТБАНК»",
    "Справка о движении средств",
    "Исх. № 55e5be7e 31.05.2026",
    "Иванов Иван Петрович",
    "Номер лицевого счета: 40817810400001819794",
    ...extra,
    "Движение средств за период с 01.05.2026 по 31.05.2026",
    "Дата и время Дата Сумма в валюте Сумма операции Описание Номер",
    "операции списания операции в валюте карты операции карты",
    "31.05.2026 31.05.2026 +3 000.00 ₽ +3 000.00 ₽ Пополнение. Система быстрых 6774",
    "18:35 18:36 платежей",
    `30.05.2026 31.05.2026 -149.00 ₽ -149.00 ₽ ${rest}`,
    "23:05 06:22 TULA RUS",
    "АО «ТБанк» универсальная лицензия Банка России № 2673",
    "БИК 044525974 ИНН 7710140679 КПП 771301001",
    "1",
  ],
  [
    "Дата и время Дата Сумма в валюте Сумма операции Описание Номер",
    "операции списания операции в валюте карты операции карты",
    "29.05.2026 29.05.2026 -10.00 $ -955.50 ₽ Внешний перевод по номеру —",
    "11:24 11:25 телефона +79000000000",
    "Пополнения: 3 000.00 ₽",
    "Расходы: 1 104.50 ₽",
    "С уважением,",
  ],
];
{
  const st = text(TBANK());
  eq([st.bank, st.from, st.to, st.openingKop, st.closingKop, st.owner, st.tail], ["tbank", "2026-05-01", "2026-05-31", null, null, "Иванов Иван Петрович", "9794"], "Т-Банк: остатков в справке нет");
  eq(
    rowsOf(st),
    [
      ["2026-05-31", "18:35", 300000, "Пополнение. Система быстрых платежей"],
      ["2026-05-30", "23:05", -14900, "Оплата в MAGNIT TULA RUS"],
      ["2026-05-29", "11:24", -95550, "Внешний перевод по номеру телефона +79000000000"],
    ],
    "Т-Банк: копейки через точку, номер карты не в описании"
  );
  eq([st.rows[2].foreign, st.rows[2].card, st.rows[0].card], ["-10.00 $", undefined, "*6774"], "Т-Банк: сумма в валюте и прочерк вместо карты");
  eq(text(TBANK(["Сумма доступного остатка на 31.05.2026: 2 000.00 ₽"])).closingKop, 200000, "Т-Банк: доступный остаток на последний день периода");
  eq(text(TBANK(["Сумма доступного остатка на 02.06.2026: 2 000.00 ₽"])).closingKop, null, "Т-Банк: остаток на другой день не подходит");
  const wrong = TBANK().map((p) => p.map((l) => l.replace("Расходы: 1 104.50", "Расходы: 1 105.50")));
  eq(code(() => text(wrong)), "mismatch", "Т-Банк: итоги не сошлись");
}
{
  // длинное описание встаёт вплотную к номеру карты и читается с ним одним куском
  const line = (y: number, cells: [number, string][], page = 1): PdfLine => ({ page, y, size: 6, cells: cells.map(([x, t]) => ({ x, text: t })) });
  const st = parseStatement([
    line(700, [[56, "Справка о движении средств"], [314, "АО «ТБАНК»"]]),
    line(690, [[56, "Движение средств за период с 01.05.2026 по 31.05.2026"]]),
    line(680, [[56, "Дата и время"], [126, "Дата"], [199, "Сумма в валюте"], [294, "Сумма операции"], [389, "Описание"], [499, "Номер"]]),
    line(672, [[56, "операции"], [126, "списания"], [199, "операции"], [294, "в валюте карты"], [389, "операции"], [499, "карты"]]),
    line(660, [[56, "03.05.2026"], [126, "03.05.2026"], [199, "-50.00 ₽"], [294, "-50.00 ₽"], [389, "Оплата в KIOSK 9034"], [499, "6774"]]),
    line(652, [[56, "10:00"], [126, "10:00"], [389, "TULA RUS"]]),
    line(640, [[56, "02.05.2026"], [126, "02.05.2026"], [199, "-60.00 ₽"], [294, "-60.00 ₽"], [389, "Оплата в DLINNOE IMYA 9034 6774"]]),
    line(632, [[56, "11:00"], [126, "11:00"], [389, "TULA RUS"]]),
    line(600, [[56, "Пополнения:"], [150, "0.00 ₽"]]),
    line(590, [[56, "Расходы:"], [150, "110.00 ₽"]]),
  ]);
  eq(st.rows.map((r) => [r.text, r.card]), [["Оплата в KIOSK 9034 TULA RUS", "*6774"], ["Оплата в DLINNOE IMYA 9034 TULA RUS", "*6774"]], "Т-Банк: номер магазина остаётся, номер карты уходит");
}

// ----- Альфа -----
const ALFA = [
  [
    "Выписка по счету",
    "Номер счета 40817810********7294 За период с 01.06.2026 по 15.07.2026",
    "Входящий остаток 1 000,00 RUR",
    "Поступления 185 000,00 RUR",
    "Расходы 17 612,50 RUR",
    "Исходящий остаток 168 387,50 RUR",
    "Клиент Иванов Иван Петрович",
    "Операции по счету",
    "Дата проводки Код операции Описание Сумма",
    "в валюте счета",
    "15.07.2026 HOLD 220015++++++7294 KIOSK -99,00 RUR",
    "15.07.2026 OP15JUL260041 ОПЛАТА ПО ДОГОВОРУ. Платежное поручение № 1542 от 15.07.2026. 185 000,00 RUR",
    "12.07.2026 CRD_8BK2M4 Операция по карте: 220015++++++7294, место совершения: -2 490,00 RUR",
    "RU\\TULA\\KNIGI MCC5942",
    "(подпись сотрудника АО «АЛЬФА-БАНК») (Ф.И.О. сотрудника АО «АЛЬФА-БАНК»)",
    "alfabank.ru АО «АЛЬФА-БАНК»",
    "Страница 1 из 2",
  ],
  [
    "Дата проводки Код операции Описание Сумма",
    "в валюте счета",
    "05.07.2026 C050705260341 Перевод через Систему быстрых платежей по номеру телефона. Без НДС. -15 000,00 RUR",
    "28.06.2026 CRD_1AA2B3 220015++++++7294 25079012\\RU\\TULA\\MAGNIT 26.06.26 24.06.26 122.50 RUR MCC5411 -122,50 RUR",
    "Страница 2 из 2",
  ],
];
{
  const st = text(ALFA);
  eq([st.bank, st.from, st.to, st.openingKop, st.closingKop, st.owner, st.tail], ["alfa", "2026-06-01", "2026-07-15", 100000, 16838750, "Иванов Иван Петрович", "7294"], "Альфа: шапка");
  eq(st.rows.map((r) => [r.date, r.kop, r.mcc ?? "", r.card ?? ""]), [["2026-07-15", 18500000, "", ""], ["2026-07-12", -249000, "5942", "*7294"], ["2026-07-05", -1500000, "", ""], ["2026-06-24", -12250, "5411", "*7294"]], "Альфа: HOLD пропущен, подпись внизу страницы не конец, день покупки из описания");
}

// Документ того же банка, но не тот
eq(code(() => text([["АО «ТБанк» Выписка по кредитной карте за месяц, очень длинный текст документа для проверки"]])), "not-statement", "другой документ Т-Банка");

// ----- Места и люди -----
const at = (bank: "sber" | "tbank" | "alfa" | "yandex", t: string, kop = -100, more = {}) => {
  const d = describe(t, kop, { bank, ...more });
  return [d.kind, d.place, d.label];
};
eq(at("sber", "Перевод от К. Борис Тестович", 100, { group: "Перевод СБП" }), at("yandex", "Входящий перевод СБП, Борис Тестович К., +7 900 000-00-02, Сбербанк", 100), "человек из Сбера и из Яндекса это один человек");
eq(at("sber", "SBOL перевод 1234****5678 К. БОРИС ТЕСТОВИЧ", -100, { group: "Перевод с карты" }), ["person", "борис тестович к", "Борис К."], "имя заглавными");
eq(describe("Перевод для К. Борис Тестович в Т-Банк", -100, { bank: "sber", group: "Перевод СБП" }).bank, "Т-Банк", "банк получателя в Сбере");
eq(at("sber", "MAGNIT 1234 TULA RUS", -100, { group: "Супермаркеты" }), at("tbank", "Оплата в MAGNIT Tula RUS"), "магазин из двух банков это одно место, город не мешает");
eq(at("sber", "ATM 60012345 TULA RUS", -100, { group: "Выдача наличных" })[0], "cash", "наличные по категории Сбера");
eq(at("sber", "OZON MOSCOW RUS", 100, { group: "Возврат, отмена операции" }), ["refund", "ozon", "Возврат, Озон"], "возврат по категории Сбера");
eq(at("sber", "Комиссия за операцию", -100, { group: "Перевод с карты" })[0], "fee", "комиссия, хотя категория «Перевод»");
eq(at("tbank", "Внешний перевод по номеру телефона +79000001234"), ["other", "перевод ··1234", "Перевод ··1234"], "от телефона остаются четыре цифры");
eq(at("alfa", "Операция по карте: 220015++++++7294, место совершения: RU\\TULA\\KNIGI MCC5942"), ["shop", "knigi", "Knigi"], "место в Альфе");
eq(describe("NEVEDOMO CHTO TULA RUS", -100, { bank: "sber", group: "Рестораны и кафе" }).guess?.category, "Рестораны и кафе", "незнакомое место, помогает категория Сбера");
eq(describe("220015++++++7294 RU\\TULA\\NEVEDOMO MCC4121", -100, { bank: "alfa", mcc: "4121" }).guess?.category, "Проезд / транспорт", "незнакомое место, помогает код магазина");
eq(describe("220015++++++7294 RU\\TULA\\BANK MCC6011", -100, { bank: "alfa", mcc: "6011" }).guess, undefined, "банковский код ни о чём не говорит");
eq([sameName("Борис К.", "Боря"), sameName("Александра Т.", "Саша"), sameName("Ольга П.", "Елена"), sameName("Мария И.", "Мама"), sameName("Анна Т.", "Анна Котова")], [true, true, false, false, false], "домашние имена и фамилии");

// ----- Несколько выписок сразу -----
type R = [date: string, time: string, rub: number, text: string, group?: string];
const LETTER = { yandex: "y", sber: "b", tbank: "t", alfa: "a" };
const TAIL = { yandex: "0001", sber: "0735", tbank: "9794", alfa: "7294" };
function stmt(bank: Statement["bank"], rows: R[], opening = 1000, period?: [string, string]): Statement {
  const list = [...rows].sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : 1));
  const raw = list.map(([date, time, rub, t, group]): Row => ({ date, ...(time ? { time } : {}), kop: Math.round(rub * 100), text: t, ...(group ? { group } : {}) }));
  const inKop = raw.reduce((s, r) => s + Math.max(0, r.kop), 0);
  const outKop = raw.reduce((s, r) => s + Math.max(0, -r.kop), 0);
  const blind = bank === "tbank";
  return {
    bank,
    kind: "card",
    from: period?.[0] ?? list[0][0],
    to: period?.[1] ?? list[list.length - 1][0],
    openingKop: blind ? null : opening * 100,
    closingKop: blind ? null : opening * 100 + inKop - outKop,
    inKop,
    outKop,
    owner: "Иванов Иван Петрович",
    tail: TAIL[bank],
    rows: assignKeys(raw, LETTER[bank]),
  };
}
let n = 0;
const op = (date: string, amount: number, p: Partial<Operation> = {}): Operation => ({ id: `m${++n}`, date, type: "expense_personal", category: "Продукты / еда / вода", amount, accountId: "yandex", note: "", updatedAt: 1, ...p });
const debt = (id: string, p: Partial<Debt>): Debt => ({ id, direction: "owed_to_me", person: "Боря", amount: 1000, date: "2026-10-01", accountId: "sber", note: "", payments: [], updatedAt: 1, ...p });
function app(extra: Partial<AppState> = {}): AppState {
  return {
    accounts: [
      { id: "yandex", name: "Яндекс банк", baseBalance: 1000 },
      { id: "sber", name: "Сбербанк", baseBalance: 1000 },
      { id: "tinkoff", name: "Тинькофф", baseBalance: 1000 },
      { id: "cash", name: "Наличные", baseBalance: 0 },
      { id: "alfa-business", name: "Альфа расчётный счёт", baseBalance: 0 },
      { id: "alfa", name: "Альфа-Банк", baseBalance: 1000 },
    ],
    operations: [],
    credits: [],
    goal: { name: "", target: 0, saved: 0 },
    primaryAccountId: "yandex",
    debts: [],
    recurring: [],
    updatedAt: 1,
    ...extra,
  };
}
const NOW = Date.parse("2026-12-01T10:00:00+03:00");
const plan = (s: AppState, list: Statement[], apart?: Set<string>): Batch => {
  const busy = new Set<string>();
  return buildBatch(s, list.map((statement) => {
    const id = accountFor(s, statement, busy)!;
    busy.add(id);
    return { statement, account: s.accounts.find((a) => a.id === id)! };
  }), apart);
};
// Владелец согласился со всем, что предложено в вопросах
const agreed = (b: Batch): Choices => ({ ...NO_CHOICES, groups: Object.fromEntries(b.asks.map((a) => [a.key, a.target])) });
const load = (s: AppState, list: Statement[], choices: Choices | typeof agreed = NO_CHOICES, id = "B", now = NOW) => {
  const b = plan(s, list);
  return applyBatch(s, b, typeof choices === "function" ? choices(b) : choices, now, id);
};
const live = (s: AppState) => s.operations.filter((o) => !o.deleted);
const all = (b: Batch) => b.plans.flatMap((p) => p.rows);
const find = (b: Batch, t: string): PlanRow => all(b).find((r) => r.row.text.includes(t))!;
const total = (s: AppState, f: (o: Operation) => boolean) => live(s).filter(f).reduce((sum, o) => Math.round((sum + o.amount) * 100) / 100, 0);
const picture = (s: AppState) => ({
  траты: total(s, (o) => o.type.startsWith("expense")),
  доход: total(s, (o) => o.type === "income"),
  переводы: live(s).filter((o) => o.type === "transfer").map((o) => `${o.date} ${o.accountId}>${o.toAccountId} ${o.amount}`).sort(),
  остатки: ["yandex", "sber", "tinkoff", "alfa"].map((id) => currentBalance(s, id)),
});

const ME_OUT = (bank: string) => `Исходящий перевод СБП, Иван Петрович И., +7 900 000-00-01, ${bank}`;
const ME_IN = (bank: string) => `Входящий перевод СБП, Иван Петрович И., +7 900 000-00-01, ${bank}`;
const PHONE_OUT = "Внешний перевод по номеру телефона +79000000001";
const TOPUP = "Пополнение. Система быстрых платежей";
const ALFA_OUT = "Перевод через Систему быстрых платежей по номеру телефона. Без НДС.";
const ALFA_IN = "Перевод через Систему быстрых платежей от отправителя. Без НДС.";

// Счёт по имени банка и по памяти
{
  const s = app();
  eq((["yandex", "sber", "tbank", "alfa"] as const).map((b) => accountFor(s, stmt(b, [["2026-11-01", "10:00", -1, "X"]]))), ["yandex", "sber", "tinkoff", "alfa"], "каждая выписка нашла свой счёт, расчётный счёт не тронут");
  const other = { ...stmt("sber", [["2026-11-01", "10:00", -1, "X"]]), tail: "1111" };
  const loaded = load(s, [stmt("sber", [["2026-11-01", "10:00", -1, "X"]])]);
  eq([accountFor(loaded, other), accountFor(loaded, stmt("sber", [["2026-11-02", "10:00", -1, "X"]]))], [null, "sber"], "второй счёт того же банка не путается с первым");
}

// Один перевод в двух выписках это одна запись
{
  const ya = stmt("yandex", [["2026-11-03", "12:10", -5000, ME_OUT("Сбербанк")], ["2026-11-03", "18:00", -5000, ME_OUT("Сбербанк")], ["2026-11-04", "10:00", -300, "Оплата товаров и услуг MAGNIT"]], 20000);
  const sb = stmt("sber", [["2026-11-03", "12:11", 5000, "Перевод от И. Иван Петрович", "Перевод СБП"], ["2026-11-03", "18:02", 5000, "Перевод от И. Иван Петрович", "Перевод СБП"], ["2026-11-05", "10:00", -200, "MAGNIT TULA RUS", "Супермаркеты"]]);
  const b = plan(app(), [ya, sb]);
  eq([summarize(b, NO_CHOICES).adding, summarize(b, NO_CHOICES).pairs, all(b).filter((r) => r.status === "pair").length], [4, 2, 2], "два перевода, две покупки, вторые стороны не добавляются");
  const after = applyBatch(app(), b, NO_CHOICES, NOW, "B");
  eq(picture(after), { траты: 500, доход: 0, переводы: ["2026-11-03 yandex>sber 5000", "2026-11-03 yandex>sber 5000"], остатки: [9700, 10800, 1000, 1000] }, "перевод не попал ни в траты, ни в доход, остатки как в банках");
  eq(ya.rows.map((r, i) => after.bankRows![r.key].to === (sb.rows[i] ? after.bankRows![sb.rows[i].key].to : "")).slice(0, 2), [true, true], "обе строки ссылаются на одну запись, ближайшую по времени");
  eq(after.bankImports!.map((i) => [i.accountId, i.added, i.matched, i.batch, i.bank, i.tail]), [["yandex", 3, 0, "B", "yandex", "0001"], ["sber", 1, 2, "B", "sber", "0735"]], "загрузка каждого счёта записана отдельно");
  eq([loadedBatches(after).length, loadedBatches(after)[0].imports.length], [1, 2], "в списке это одна загрузка");
  const again = plan(after, [ya, sb]);
  eq([summarize(again, NO_CHOICES).adding, all(again).every((r) => r.status === "known")], [0, true], "те же файлы второй раз ничего не добавят");
  const back = undoImport(after, "B", NOW + 1);
  eq([live(back).length, picture(back).остатки, lastImport(back)], [0, [1000, 1000, 1000, 1000], undefined], "отмена убрала всю пачку и вернула оба остатка");

  // владелец сказал, что это разные операции
  const lead = all(b).find((r) => r.pair?.lead)!;
  const split = plan(app(), [ya, sb], new Set([lead.row.key]));
  eq([summarize(split, NO_CHOICES).pairs, all(split).find((r) => r.row.key === lead.row.key)!.pair], [1, undefined], "разъединённая пара больше не пара");
}

// Чужие люди с одинаковой суммой в одну минуту не перевод себе
{
  const b = plan(app(), [
    stmt("yandex", [["2026-11-03", "12:10", -5000, "Исходящий перевод СБП, Анна Тестовна Т., +7 900 000-00-03, Сбербанк"]]),
    stmt("sber", [["2026-11-03", "12:10", 5000, "Перевод от К. Пётр Тестович", "Перевод СБП"]]),
  ]);
  eq([summarize(b, NO_CHOICES).pairs, b.asks.length], [0, 2], "разные люди");
}
// Имён нет ни там, ни там: верим близкому времени или тому же дню
{
  const pairs = (day: string, tm: string) =>
    summarize(plan(app(), [stmt("tbank", [["2026-11-03", "12:10", -700, "Внешний перевод по номеру телефона +79000000009"]]), stmt("alfa", [["2026-11-03", "", 1, "x"], [day, "", 700, ALFA_IN]])]), NO_CHOICES).pairs +
    summarize(plan(app(), [stmt("tbank", [["2026-11-03", tm, 800, TOPUP]]), stmt("sber", [["2026-11-03", "12:10", -800, "Перевод на карту", "Перевод на карту"]])]), NO_CHOICES).pairs;
  eq([pairs("2026-11-04", "12:12"), pairs("2026-11-07", "16:30")], [2, 0], "без имён пара только рядом по времени");
}

// Загрузка разом и по одному файлу в любом порядке даёт одно и то же
{
  const files = [
    stmt("yandex", [["2026-11-03", "12:10", -5000, ME_OUT("Сбербанк")], ["2026-11-12", "20:05", -3000, ME_OUT("Альфа-Банк")], ["2026-11-18", "14:42", 1200, ME_IN("Т-Банк")], ["2026-11-20", "09:00", -450, "Оплата товаров и услуг MAGNIT"]], 20000, ["2026-11-01", "2026-11-30"]),
    stmt("sber", [["2026-11-03", "12:11", 5000, "Перевод от И. Иван Петрович", "Перевод СБП"], ["2026-11-10", "09:30", -2500, "Перевод для И. Иван Петрович", "Перевод СБП"], ["2026-11-21", "", 700, "Перевод от И. Иван Петрович", "Перевод СБП"], ["2026-11-22", "10:00", -100, "MAGNIT TULA RUS", "Супермаркеты"]], 1000, ["2026-11-01", "2026-11-30"]),
    stmt("tbank", [["2026-11-10", "09:31", 2500, TOPUP], ["2026-11-18", "14:41", -1200, PHONE_OUT], ["2026-11-25", "10:00", -60, "Оплата в KIOSK Tula RUS"]], 1000, ["2026-11-01", "2026-11-30"]),
    stmt("alfa", [["2026-11-12", "", 3000, ALFA_IN], ["2026-11-21", "", -700, ALFA_OUT], ["2026-11-26", "", -90, "Операция по карте: 220015++++++7294, место совершения: RU\\TULA\\KNIGI MCC5942"]], 1000, ["2026-11-01", "2026-11-30"]),
  ];
  const together = picture(load(app(), files));
  eq(together, { траты: 700, доход: 0, переводы: ["2026-11-03 yandex>sber 5000", "2026-11-10 sber>tinkoff 2500", "2026-11-12 yandex>alfa 3000", "2026-11-18 tinkoff>yandex 1200", "2026-11-21 alfa>sber 700"], остатки: [12750, 4100, 2240, 3210] }, "четыре банка разом");
  const orders: number[][] = [];
  const walk = (left: number[], done: number[]) => (left.length ? left.forEach((x) => walk(left.filter((y) => y !== x), [...done, x])) : orders.push(done));
  walk([0, 1, 2, 3], []);
  const wrong = orders.filter((order) => {
    let s = app();
    order.forEach((i, k) => (s = load(s, [files[i]], NO_CHOICES, `S${k}`, NOW + k * 1000)));
    if (JSON.stringify(picture(s)) !== JSON.stringify(together)) return true;
    for (let k = 3; k >= 0; k--) s = undoImport(s, `S${k}`, NOW + 10000 - k);
    return live(s).length > 0 || JSON.stringify(picture(s)) !== JSON.stringify(picture(app()));
  });
  eq([orders.length, wrong], [24, []], "по одному в любом из 24 порядков то же самое, и отмена по одной возвращает к началу");
}

// Т-Банк загрузили первым, владелец назвал перевод тратой. Яндекс показал, что это перевод
{
  const tb = stmt("tbank", [["2026-11-18", "14:41", -1200, PHONE_OUT]]);
  const ya = stmt("yandex", [["2026-11-18", "14:42", 1200, ME_IN("Т-Банк")]]);
  const first = load(app(), [tb], agreed, "S1");
  eq(live(first).map((o) => [o.type, o.accountId]), [["expense_personal", "tinkoff"]], "пока это трата");
  const second = load(first, [ya], NO_CHOICES, "S2", NOW + 1000);
  eq(live(second).map((o) => [o.type, o.accountId, o.toAccountId]), [["transfer", "tinkoff", "yandex"]], "вторая выписка превратила её в перевод, новой записи нет");
  const back = undoImport(second, "S2", NOW + 2000);
  eq(live(back).map((o) => [o.type, o.accountId, o.toAccountId, o.category]), [["expense_personal", "tinkoff", undefined, "Остальное / разное"]], "отмена вернула трату");
  const edited = { ...first, operations: first.operations.map((o) => ({ ...o, category: "Продукты / еда / вода", updatedAt: NOW + 500 })) };
  eq(live(load(edited, [ya], NO_CHOICES, "S2", NOW + 1000)).find((o) => o.accountId === "tinkoff" && o.type !== "transfer")?.category, "Продукты / еда / вода", "запись, которую поправил владелец, не трогаем");
}

// Перевод владелец внёс руками. Обе выписки его узнают, даже если грузить по одной
{
  n = 0;
  const s = app({ operations: [op("2026-11-03", 5000, { type: "transfer", category: "", toAccountId: "sber" })] });
  const first = load(s, [stmt("yandex", [["2026-11-03", "12:10", -5000, ME_OUT("Сбербанк")]], 20000)], NO_CHOICES, "S1");
  const b = plan(first, [stmt("sber", [["2026-11-03", "12:11", 5000, "Перевод от И. Иван Петрович", "Перевод СБП"]])]);
  eq([all(b)[0].status, all(b)[0].refs, live(applyBatch(first, b, NO_CHOICES, NOW + 1, "S2")).length], ["matched", ["op:m1"], 1], "вторая выписка узнала ручной перевод");
}

// Записали на Яндекс, а платили Сбером
{
  n = 0;
  const s = app({ operations: [op("2026-11-05", 640, { note: "Магнит" })] });
  const files = [stmt("yandex", [["2026-11-01", "10:00", -10, "Оплата товаров и услуг KIOSK"], ["2026-11-10", "10:00", -10, "Оплата товаров и услуг KIOSK"]]), stmt("sber", [["2026-11-05", "19:00", -639.9, "MAGNIT TULA RUS", "Супермаркеты"], ["2026-11-09", "19:00", -50, "MAGNIT TULA RUS", "Супермаркеты"]])];
  const b = plan(s, files);
  eq([find(b, "MAGNIT").status, find(b, "MAGNIT").elsewhere, b.plans[0].onlyInApp.length], ["matched", "yandex", 0], "узнано на другом счёте");
  const after = applyBatch(s, b, NO_CHOICES, NOW, "B");
  eq([JSON.stringify(after.operations.find((o) => o.id === "m1")), live(after).length], [JSON.stringify(s.operations[0]), 4], "запись прежняя, второй нет");
  eq(find(plan(after, [stmt("yandex", [["2026-11-05", "19:00", -640, "Оплата товаров и услуг MAGNIT"]])]), "MAGNIT").status, "new", "занятая запись Яндексу уже не подойдёт");
}

// Счёта этого банка ещё нет
{
  const s = { ...app(), accounts: app().accounts.filter((a) => a.id !== "alfa" && a.id !== "alfa-business") };
  const st = stmt("alfa", [["2026-11-12", "", 3000, ALFA_IN]], 500);
  const b = buildBatch(s, [{ statement: st, account: { id: "new1", name: "Альфа-Банк", baseBalance: 500 } }]);
  eq([accountFor(s, st), b.plans[0].fresh], [null, true], "счёт предстоит завести");
  const after = applyBatch(s, b, NO_CHOICES, NOW, "B");
  eq([after.accounts.at(-1)?.name, currentBalance(after, "new1")], ["Альфа-Банк", 3500], "счёт заведён с остатком банка");
  const back = undoImport(after, "B", NOW + 1);
  eq([back.accounts.some((a) => a.id === "new1"), back.deletedAccountIds?.new1], [false, NOW + 1], "отмена убрала и счёт");
}

// Остаток, который ввёл владелец
{
  const st = stmt("tbank", [["2026-11-25", "10:00", -60, "Оплата в KIOSK Tula RUS"]]);
  const plainly = load(app(), [st]);
  eq([currentBalance(plainly, "tinkoff"), plainly.bankImports![0].closing, plainly.bankImports![0].before], [940, null, undefined], "банк остатка не дал, считаем по операциям");
  const typed = load(app(), [st], { ...NO_CHOICES, balances: { tinkoff: { value: 777.5, date: "2026-12-01" } } });
  eq([currentBalance(typed, "tinkoff"), currentBalance(undoImport(typed, "B", NOW + 1), "tinkoff")], [777.5, 1000], "остаток со слов владельца, отмена возвращает прежний");
}

// ----- Долги -----
{
  const s = app({ debts: [debt("d1", { direction: "i_owe", person: "Мама", amount: 11000, date: "2026-07-26" }), debt("d2", { direction: "i_owe", person: "Мама", amount: 10000, date: "2026-08-04" }), debt("d3", { payments: [{ id: "p", date: "2026-10-02", amount: 1000, accountId: "sber" }] }), debt("d4", { payments: [{ id: "p", date: "2026-10-02", amount: 1000, accountId: "sber" }] })] });
  const st = stmt("sber", [["2026-11-02", "10:00", -3000, "Перевод для К. Борис Тестович", "Перевод СБП"], ["2026-11-20", "10:00", 3000, "Перевод от К. Борис Тестович", "Перевод СБП"], ["2026-11-22", "10:00", -12500, "Перевод для Т. Мария Тестовна", "Перевод СБП"]], 50000);
  const b = plan(s, [st]);
  eq([find(b, "для К. Борис").target, find(b, "от К. Борис").target, find(b, "для К. Борис").sure], [{ kind: "debt", act: "lend", person: "Боря" }, { kind: "debt", act: "back", person: "Боря" }, false], "Борис из банка это Боря из долгов, но переспросим");
  const mama: Target = { kind: "debt", act: "repay", person: "Мама" };
  const after = applyBatch(s, b, { ...agreed(b), groups: { ...agreed(b).groups, [find(b, "Мария").group]: mama } }, NOW, "B");
  const show = (x: AppState) => (x.debts ?? []).filter((d) => !d.deleted).map((d) => [d.person, d.direction, d.amount, d.payments.reduce((m, p) => m + p.amount, 0)]);
  eq(show(after), [["Мама", "i_owe", 11000, 11000], ["Мама", "i_owe", 10000, 1500], ["Боря", "owed_to_me", 1000, 1000], ["Боря", "owed_to_me", 1000, 1000], ["Боря", "owed_to_me", 3000, 3000]], "новый долг погашен возвратом, платёж маме закрыл старый долг и часть второго");
  eq([live(after).length, currentBalance(after, "sber")], [0, 37500], "долги не траты, остаток как в банке");
  eq([show(undoImport(after, "B", NOW + 1)), JSON.stringify(undoImport(after, "B", NOW + 1).debts!.slice(0, 2).map((d) => d.payments))], [show(s), "[[],[]]"], "отмена вернула долги");
  // в следующий раз маму узнаем сами: она запомнилась по прошлой загрузке
  const next = plan(after, [stmt("sber", [["2026-11-29", "10:00", -500, "Перевод для Т. Мария Тестовна", "Перевод СБП"]])]);
  eq(find(next, "Мария").target, mama, "маму по имени не узнать, но помним по связи");
  // открытых долгов нет, возврат всё равно не доход
  const stray = applyBatch(app(), plan(app(), [stmt("sber", [["2026-11-20", "10:00", 900, "Перевод от Т. Мария Тестовна", "Перевод СБП"]])]), { ...NO_CHOICES, groups: { "+мария тестовна т": { kind: "debt", act: "back", person: "Мария" } } }, NOW, "B");
  eq(live(stray).map((o) => [o.type, o.category]), [["credit_loan", "Возврат долга мне"]], "возврат без открытого долга");
}
// «Возврат долга мне» это приход, тратам такую категорию не предлагаем
{
  n = 0;
  const s = app({ operations: [op("2026-10-01", 500, { type: "credit_loan", category: "Возврат долга мне", note: "Пётр" }), op("2026-10-02", 500, { type: "credit_loan", category: "Возврат долга мне", note: "Пётр" })] });
  eq(find(plan(s, [stmt("sber", [["2026-11-02", "10:00", -3000, "Перевод для К. Пётр Тестович", "Перевод СБП"]])]), "Пётр").target, { kind: "op", type: "expense_personal", category: "Остальное / разное", note: "Пётр К." }, "категория подходит по направлению денег");
}

// ----- Новый кредит прямо при проверке -----
{
  const st = stmt("sber", [["2026-10-15", "10:00", -5400, "Погашение кредита по договору", "Прочие операции"], ["2026-11-15", "10:00", -5400, "Погашение кредита по договору", "Прочие операции"]], 50000);
  const b = plan(app(), [st]);
  eq(b.asks.map((a) => [a.kind, a.count]), [["credit", 2]], "про незнакомый кредит спросим");
  const choices: Choices = { ...NO_CHOICES, groups: { [b.asks[0].key]: { kind: "credit", creditId: "c1" } }, credits: [{ id: "c1", name: "Кредит, Сбербанк", payment: 5400, count: 12, first: "2026-10-15", accountId: "sber" }] };
  const after = applyBatch(app(), b, choices, NOW, "B");
  const c = after.credits[0];
  eq([c.name, c.count, c.payments.length, c.paymentDates[0], c.paymentDates[11], after.bankImports![0].credits], ["Кредит, Сбербанк", 12, 2, "2026-10-15", "2027-09-15", ["c1"]], "кредит заведён, платежи в нём");
  eq([live(after).length, undoImport(after, "B", NOW + 1).credits[0].deleted], [0, true], "отмена убрала кредит");
}

// ----- «Это аренда» -----
{
  const s = app({ recurring: [{ id: "rent", title: "Квартира", type: "expense_personal", category: "Остальное / разное", amount: 22000, accountId: "yandex", dayOfMonth: 1, startMonth: "2026-07", note: "", kind: "subscription" }] });
  const st = stmt("sber", [["2026-11-02", "10:00", -30000, "Перевод для Н. Новый Хозяин", "Перевод СБП"], ["2026-11-20", "10:00", -1500, "Перевод для Н. Новый Хозяин", "Перевод СБП"], ["2026-11-30", "10:00", -30000, "Перевод для Н. Новый Хозяин", "Перевод СБП"]], 90000);
  const b = plan(s, [st]);
  const rent: Target = { kind: "sub", ruleId: "rent" };
  const after = applyBatch(s, b, { ...NO_CHOICES, groups: { [b.asks[0].key]: rent } }, NOW, "B");
  eq(live(after).map((o) => [o.id.startsWith("rec-") ? o.id : "обычная", o.amount]).sort(), [["rec-rent-2026-11", 30000], ["rec-rent-2026-12", 30000], ["обычная", 1500]], "месяц берётся по дню платежа, 30 ноября это уже декабрь, лишний платёж это обычная трата");
  const next = plan(after, [stmt("sber", [["2026-12-30", "10:00", -30000, "Перевод для Н. Новый Хозяин", "Перевод СБП"]])]);
  eq(find(next, "Хозяин").target, { kind: "sub", ruleId: "rent", month: "2027-01" }, "дальше аренда узнаётся сама");
}

// ----- Что поменялось -----
{
  n = 0;
  const rule = (id: string, title: string, amount: number, day: number) => ({ id, title, type: "expense_personal" as const, category: "Мобильный / подписки", amount, accountId: "yandex", dayOfMonth: day, startMonth: "2026-06", note: "", kind: "subscription" as const });
  const s = app({ recurring: [rule("a", "Музыка", 300, 5), rule("b", "Облако", 500, 7), rule("c", "Связь", 550, 9)], operations: [op("2026-09-07", 500, { id: "rec-b-2026-09", recurringId: "b" })] });
  const st = stmt(
    "yandex",
    [
      ["2026-10-05", "10:00", -300, "Оплата товаров и услуг MUZYKA"], ["2026-11-05", "10:00", -390, "Оплата товаров и услуг MUZYKA"],
      ["2026-10-09", "10:00", -550, "Оплата товаров и услуг SVYAZ"], ["2026-11-09", "10:00", -555, "Оплата товаров и услуг SVYAZ"],
      ["2026-10-14", "10:00", -890, "Оплата товаров и услуг TRENAZHER"], ["2026-11-15", "10:00", -890, "Оплата товаров и услуг TRENAZHER"],
      ["2026-10-03", "10:00", -200, "Оплата товаров и услуг KIOSK"], ["2026-10-13", "10:00", -200, "Оплата товаров и услуг KIOSK"], ["2026-11-13", "10:00", -200, "Оплата товаров и услуг KIOSK"],
    ],
    50000,
    ["2026-10-01", "2026-11-30"]
  );
  const after = load(s, [st], agreed);
  eq(
    findChanges(after).map((c) => (c.kind === "price" ? [c.title, c.was, c.now] : c.kind === "gone" ? [c.title, "нет с", c.last] : [c.title, "новый", c.amount, c.day])),
    [["Trenazher", "новый", 890, 14], ["Облако", "нет с", "2026-09-07"], ["Музыка", 300, 390]],
    "подорожала, пропала, появилась. Связь дороже на копейки и киоск два раза в месяц не в счёт"
  );
  eq(findChanges(s), [], "без выписок ничего не утверждаем");
}

// ----- Когда вели руками -----
{
  n = 0;
  const steady = Array.from({ length: 20 }, (_, i) => op(`2026-10-${String(i + 1).padStart(2, "0")}`, 100 + i, { note: "Кофе" }));
  const s = app({ operations: [...steady, op("2026-11-15", 70, { note: "Сувенир" })] });
  const st = stmt("sber", [["2026-10-10", "10:00", -77, "MAGNIT TULA RUS", "Супермаркеты"], ["2026-11-10", "10:00", -88, "MAGNIT TULA RUS", "Супермаркеты"]]);
  const b = plan(s, [st]);
  eq([b.plans[0].manualUntil, all(b).map((r) => r.status)], ["2026-10-20", ["old", "new"]], "редкая запись в ноябре не делает ноябрь ручным");
  const after = applyBatch(s, b, NO_CHOICES, NOW, "B");
  eq([live(after).length, all(plan(after, [st])).map((r) => r.status)], [22, ["old", "known"]], "не внесённое тогда предлагается снова, а не пропадает");
  eq(live(applyBatch(s, b, { ...NO_CHOICES, includeOld: true }, NOW, "B")).length, 23, "по галочке добавится");
}

// ----- Несколько файлов одного счёта -----
{
  const oct: R[] = [["2026-10-05", "10:00", -10, "A TULA RUS"], ["2026-10-28", "10:00", -20, "B TULA RUS"]];
  const nov: R[] = [["2026-10-28", "10:00", -20, "B TULA RUS"], ["2026-11-05", "10:00", -30, "C TULA RUS"]];
  const [one, ...rest] = mergeStatements([stmt("sber", nov, 90, ["2026-10-25", "2026-11-30"]), stmt("sber", oct, 100, ["2026-10-01", "2026-10-31"]), stmt("alfa", [["2026-11-01", "", -1, "X"]])]);
  eq([one.from, one.to, one.openingKop, one.closingKop, one.rows.map((r) => r.text[0]).join(""), rest.length], ["2026-10-01", "2026-11-30", 10000, 4000, "ABC", 1], "месяцы склеены, повтор убран");
}

// ----- Синхронизация новых полей -----
{
  const first = load(app(), [stmt("tbank", [["2026-11-18", "14:41", -1200, PHONE_OUT]])], agreed, "S1");
  const second = load(first, [stmt("yandex", [["2026-11-18", "14:42", 1200, ME_IN("Т-Банк")]])], NO_CHOICES, "S2", NOW + 1);
  const trip = fromPayload(JSON.parse(JSON.stringify(toPayload(second))));
  eq([trip.bankRows, trip.bankImports], [second.bankRows, JSON.parse(JSON.stringify(second.bankImports))], "прежний вид записи и банк доехали до хаба");
  eq(live(undoImport(trip, "S2", NOW + 2)).map((o) => o.type), ["expense_personal"], "отменить можно и с другого телефона");
}

// ----- Настоящие PDF с вымышленными данными -----
async function pdf() {
  const { warn, log } = console;
  console.warn = console.log = () => {}; // библиотека жалуется, что в Node нет холста
  let lib: PdfJs;
  try {
    lib = (await import(new URL("../../public/pdfjs/pdf.min.mjs", import.meta.url).href)) as PdfJs;
    lib.GlobalWorkerOptions.workerSrc = new URL("../../public/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
  } finally {
    console.warn = warn;
    console.log = log;
  }
  const truth = JSON.parse(readFileSync(new URL("./samples/truth.json", import.meta.url), "utf8"));
  for (const bank of ["sber", "tbank", "alfa"] as const) {
    const st = parseStatement(await readPdfLines(lib, new Uint8Array(readFileSync(new URL(`./samples/${bank}.pdf`, import.meta.url)))));
    const t = truth[bank];
    eq([st.bank, st.owner, st.from, st.to], [bank, truth.owner, t.from, t.to], `${bank}: шапка PDF`);
    if (bank !== "tbank") eq([st.openingKop, st.closingKop], [t.opening, t.closing], `${bank}: остатки PDF`);
    // банки печатают свежие операции сверху
    eq(st.rows.map((r) => [r.date, r.time ?? "", r.kop, r.text, r.group ?? ""]).reverse(), t.rows.map((r: Row) => [r.date, r.time ?? "", r.kop, r.text, r.group ?? ""]), `${bank}: PDF прочитан без расхождений`);
  }
}

pdf().then(() => {
  console.log(`\n${passed} проверок выписок четырёх банков пройдено, ${failed} провалено.`);
  process.exit(failed ? 1 : 0);
});
