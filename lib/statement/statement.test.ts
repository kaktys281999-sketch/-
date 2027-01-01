// Тесты загрузки выписки. Запуск: npm test
// Все имена, места и суммы вымышлены. Настоящих выписок в репозитории нет и
// быть не должно, он открытый.
import { existsSync, readFileSync } from "node:fs";
import { AppState, Operation } from "../types";
import { currentBalance, paymentCalendar, accountBalanceAt } from "../calc";
import { canonicalJson, fromPayload, mergeStates, pull, push, toPayload } from "../sync";
import { startHub } from "../../scripts/mock-hub.mjs";
import { linesFromText, parseKop, parseStatement, PdfLine, Statement, StatementError } from "./parse";
import { itemsToLines, PdfJs, readPdfLines } from "./pdf";
import { describe, placeKey, similarity } from "./places";
import { assign, matchRows, movesOf } from "./match";
import { buildOutlook, dailySpend, outlookStale } from "../outlook";
import { buildPlan, Choices, isOwner, NO_CHOICES, Plan, summarize } from "./plan";
import { accountedUntil, applyPlan, lastImport, undoImport } from "./apply";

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

// Владелец согласился со всем, что предложено в вопросах
const agreed = (p: Plan): Choices => ({ ...NO_CHOICES, groups: Object.fromEntries(p.asks.map((a) => [a.key, a.target])) });

// ----- Образец по карте, как его печатает банк -----
const HEAD = [
  "Описание операции Дата и время Дата Карта Сумма в валюте Сумма в валюте",
  "операции обработки операции Договора",
  "МСК МСК",
];
const CARD = [
  [
    "Выписка по договору Исх. № 202601160000002",
    "Иванов Иван Петрович",
    "«Банковский счёт» (далее — «Договор»).",
    "Входящий остаток на 30.12.2025 0,00 ₽",
    ...HEAD,
    "Оплата товаров и услуг BORK 30.12.2025 01.01.2026 *6839 –1 500,00 ₽ –1 500,00 ₽",
    "в 03:56",
    "Входящий перевод СБП, Анна 14.01.2026 14.01.2026 +2 060,63 ₽ +2 060,63 ₽",
    "Тестовна Т., +7 900 000-00-00, Т- в 11:33",
    "Банк",
    "Перевод между счетами одного 14.01.2026 14.01.2026 – –60,63 ₽ –60,63 ₽",
    "клиента в 11:33",
  ],
  [
    ...HEAD,
    "Оплата СБП QR (AVITO) 16.01.2026 16.01.2026 –94,00 ₽ –94,00 ₽",
    "в 23:53",
    "Входящий перевод по номеру 16.01.2026 16.01.2026 *6839 +1 594,00 ₽ +1 594,00 ₽",
    "карты (avito.ru) в 23:58",
    "Исходящий остаток за 16.01.2026 2 000,00 ₽",
    "Всего расходных операций –1 654,63 ₽",
    "Всего приходных операций +3 654,63 ₽",
    "С уважением,",
  ],
];

eq(parseKop("–29 000,00"), -2900000, "минус тире и тысячи через пробел");
eq(parseKop("+10,95"), 1095, "плюс и копейки");
eq(parseKop("33\u00a0314,09"), 3331409, "неразрывный пробел в тысячах");
eq(parseKop("\u22125,00"), -500, "настоящий знак минуса");

{
  const st = parseStatement(linesFromText(CARD));
  eq([st.kind, st.from, st.to, st.openingKop, st.closingKop], ["card", "2025-12-30", "2026-01-16", 0, 200000], "шапка и итоги карты");
  eq(st.owner, "Иванов Иван Петрович", "владелец из шапки");
  eq(st.rows.length, 5, "пять операций");
  eq(
    st.rows.map((r) => [r.date, r.time, r.kop, r.card ?? ""]),
    [
      ["2025-12-30", "03:56", -150000, "*6839"],
      ["2026-01-14", "11:33", 206063, ""],
      ["2026-01-14", "11:33", -6063, ""],
      ["2026-01-16", "23:53", -9400, ""],
      ["2026-01-16", "23:58", 159400, "*6839"],
    ],
    "дата, время, сумма и карта"
  );
  eq(st.rows[1].text, "Входящий перевод СБП, Анна Тестовна Т., +7 900 000-00-00, Т-Банк", "описание в три строки склеено");
  eq(st.rows[2].text, "Перевод между счетами одного клиента", "прочерк в колонке карты не часть суммы");
  eq(new Set(st.rows.map((r) => r.key)).size, 5, "ключи разные");
}

// Вклад: одна дата, времени нет
{
  const st = parseStatement(
    linesFromText([
      [
        "Выписка по договору Исх. № 1",
        "Входящий остаток на 13.01.2026 0,00 ₽",
        "Описание операции Дата операции Сумма в валюте",
        "МСК Договора",
        "Капитализация процентов 13.01.2026 +42,03 ₽",
        "Исходящий перевод СБП, Анна Тестовна Т., +7 900 000-00-00 15.01.2026 –40,00 ₽",
        "Исходящий остаток за 16.01.2026 2,03 ₽",
        "Итого списаний –40,00 ₽",
        "Итого зачислений +42,03 ₽",
      ],
    ])
  );
  eq([st.kind, st.rows.length, st.rows[0].time ?? "", st.closingKop], ["deposit", 2, "", 203], "выписка по вкладу");
}

// Не то, не сходится, скан
eq(code(() => parseStatement(linesFromText([["Справка о доходах за 2026 год для предъявления по месту требования"]]))), "not-statement", "другой документ");
eq(code(() => parseStatement(linesFromText([[""]]))), "no-text", "скан без текста");
{
  const bad = CARD.map((p) => p.map((l) => l.replace("Всего приходных операций +3 654,63 ₽", "Всего приходных операций +9 999,99 ₽")));
  eq(code(() => parseStatement(linesFromText(bad))), "mismatch", "итоги не сошлись, файл не принимаем");
  const noTotals = CARD.map((p) => p.filter((l) => !l.startsWith("Всего")));
  eq(code(() => parseStatement(linesFromText(noTotals))), "no-totals", "без итогов не принимаем");
}

// Координаты: время в своей колонке, подпись внизу страницы не липнет
{
  const line = (page: number, y: number, cells: [number, string][]): PdfLine => ({
    page,
    y,
    size: 9,
    cells: cells.map(([x, text]) => ({ x, text })),
  });
  const st = parseStatement([
    line(1, 760, [[40, "Выписка по договору"]]),
    line(1, 740, [[40, "Входящий остаток на 01.02.2026 100,00 ₽"]]),
    line(1, 720, [[40, "Описание операции"], [226, "Дата и время"], [303, "Дата"], [358, "Карта"]]),
    line(1, 711, [[226, "операции"], [303, "обработки"]]),
    line(1, 700, [[40, "Оплата товаров и услуг KAFE"], [226, "02.02.2026"], [303, "03.02.2026"], [358, "–"], [383, "–10,00 ₽"], [469, "–10,00 ₽"]]),
    line(1, 691, [[226, "в 12:05"]]),
    line(1, 60, [[40, "АО Банк, лицензия № 1"], [500, "Страница 1 из 2"]]),
    line(2, 760, [[40, "Описание операции"], [226, "Дата и время"], [303, "Дата"]]),
    line(2, 751, [[226, "операции"], [303, "обработки"]]),
    line(2, 740, [[40, "Оплата в 18:00 у моста"], [226, "04.02.2026"], [303, "04.02.2026"], [383, "–5,00 ₽"], [469, "–5,00 ₽"]]),
    line(2, 731, [[40, "KIOSK"], [226, "в 18:20"], [383, "перенос"]]),
    line(2, 700, [[40, "Исходящий остаток за 05.02.2026"], [300, "85,00 ₽"]]),
    line(2, 690, [[40, "Всего расходных операций"], [300, "–15,00 ₽"]]),
    line(2, 680, [[40, "Всего приходных операций"], [300, "+0,00 ₽"]]),
  ]);
  eq(st.rows.map((r) => [r.text, r.time]), [["Оплата товаров и услуг KAFE", "12:05"], ["Оплата в 18:00 у моста KIOSK", "18:20"]], "время из колонки, подвал и соседние колонки не в описании");
}

// Ключ не зависит от переносов, одинаковые строки различимы
{
  const make = (desc: string[]) =>
    parseStatement(
      linesFromText([
        [
          "Выписка по договору",
          "Входящий остаток на 01.03.2026 200,00 ₽",
          ...HEAD,
          `${desc[0]} 02.03.2026 02.03.2026 –55,00 ₽ –55,00 ₽`,
          `${desc[1] ?? ""} в 08:15`.trim(),
          `${desc[0]} 02.03.2026 02.03.2026 –55,00 ₽ –55,00 ₽`,
          `${desc[1] ?? ""} в 08:15`.trim(),
          "Исходящий остаток за 03.03.2026 90,00 ₽",
          "Всего расходных операций –110,00 ₽",
          "Всего приходных операций +0,00 ₽",
        ],
      ])
    );
  const a = make(["Оплата товаров и услуг AVTOBUS GOROD"]);
  const b = make(["Оплата товаров и услуг", "AVTOBUS GOROD"]);
  eq(a.rows.map((r) => r.key), b.rows.map((r) => r.key), "ключ одинаков при другом переносе строк");
  eq(a.rows[0].key !== a.rows[1].key, true, "две одинаковые поездки это две строки");
}

// Куски текста PDF собираются в строки по высоте и промежуткам
{
  const item = (str: string, x: number, y: number, width: number) => ({ str, transform: [9, 0, 0, 9, x, y], width, height: 9 });
  const lines = itemsToLines([item("Оплата", 40, 700, 30), item("KAFE", 73, 700.3, 24), item("02.02.2026", 226, 700, 48), item(" ", 90, 700, 3), item("в 12:05", 226, 690, 30)], 1);
  eq(lines.map((l) => l.cells.map((c) => c.text)), [["Оплата KAFE", "02.02.2026"], ["в 12:05"]], "строки и колонки");
}

// ----- Места -----
const about = (text: string, kop = -100) => {
  const d = describe(text, kop);
  return [d.kind, d.place, d.label];
};
eq(about("Оплата товаров и услуг PYATEROCHKA 18211"), ["shop", "pyaterochka", "Пятерочка"], "сеть с номером магазина");
eq(about("Оплата товаров и услуг PYATEROCHKA 9034")[1], "pyaterochka", "другой магазин той же сети это то же место");
eq(about("Оплата СБП QR (AVITO)"), ["shop", "avito", "Покупки"], "оплата по QR");
eq(about("Исходящий перевод СБП, Анна Тестовна Т., +7 900 000-00-00, Сбербанк"), ["person", "анна тестовна т", "Анна Т."], "перевод человеку, телефона в имени нет");
eq(describe("Исходящий перевод СБП, Анна Тестовна Т., +7 900 000-00-00, Сбербанк", -1).bank, "Сбербанк", "банк получателя");
eq(about("Перевод между счетами одного клиента")[0], "own", "между своими счетами");
eq(about("Капитализация процентов", 100)[0], "interest", "проценты");
eq(about("Снятие наличных в банкомате 0032")[0], "cash", "наличные");
eq(about("Возврат оплаты товаров и услуг OZON", 100), ["refund", "ozon", "Возврат, Озон"], "возврат");
eq(about("Исходящий перевод СБП, ООО Ромашка, +7 900 000-00-00, Сбербанк")[0], "other", "организация не человек");
eq(about("Оплата товаров и услуг ДНС 12")[2], "Покупки", "слово кириллицей узнаётся целиком");
eq(about("Оплата товаров и услуг BARSUK")[2], "Barsuk", "«bar» внутри слова не кафе");
eq(/\d{3}/.test(placeKey("Анна Т., +7 900 123-45-67")), false, "телефон не попадает в имя места");
eq(similarity("KOFE U MOSTA", "Кофе у моста") > 0.9, true, "латиница банка и заметка");
eq(similarity("KRASNOE&BELOE", "Красное белое") > 0.9, true, "амперсанд");
eq(similarity("MISTER SENDVICH", "Мистер сендвич") > 0.9, true, "транслит");
eq(similarity("MAGNIT", "Пятерочка") < 0.5, true, "разные места не похожи");
eq(isOwner("иван петрович и", "Иванов Иван Петрович"), true, "перевод самому себе");
eq(isOwner("иван сергеевич и", "Иванов Иван Петрович"), false, "другое отчество");

// ----- Сопоставление -----
eq(assign([[10, 9], [9, null]]), [1, 0], "лучшая сумма пар, а не первая подходящая");
eq(assign([[null, 5], [null, 6]]), [-1, 1], "без пары тоже можно");

let n = 0;
const op = (date: string, amount: number, p: Partial<Operation> = {}): Operation => ({
  id: `m${++n}`,
  date,
  type: "expense_personal",
  category: "Продукты / еда / вода",
  amount,
  accountId: "yandex",
  note: "",
  updatedAt: 1,
  ...p,
});
function app(operations: Operation[], extra: Partial<AppState> = {}): AppState {
  return {
    accounts: [
      { id: "yandex", name: "Яндекс Банк", baseBalance: 0 },
      { id: "sber", name: "Сбербанк", baseBalance: 0 },
      { id: "cash", name: "Наличные", baseBalance: 0 },
    ],
    operations,
    credits: [],
    goal: { name: "", target: 0, saved: 0 },
    primaryAccountId: "yandex",
    debts: [],
    recurring: [],
    updatedAt: 1,
    ...extra,
  };
}
// Выписка из строк «дата время сумма описание»
function bank(rows: [string, string, number, string][], opening = 0, to?: string): Statement {
  const list = rows.map(([date, time, rub, text]) => ({ date, time, kop: Math.round(rub * 100), text }));
  const inKop = list.reduce((s, r) => s + Math.max(0, r.kop), 0);
  const outKop = list.reduce((s, r) => s + Math.max(0, -r.kop), 0);
  const seen = new Map<string, number>();
  return {
    bank: "yandex",
    kind: "card",
    from: list[0].date,
    to: to ?? list[list.length - 1].date,
    openingKop: opening * 100,
    closingKop: opening * 100 + inKop - outKop,
    inKop,
    outKop,
    owner: "Иванов Иван Петрович",
    rows: list.map((r) => {
      // в настоящих ключах пробелов нет, пробел разделяет ссылки на записи
      const k = `${r.date}-${r.time}-${r.kop}-${r.text}`.replace(/ /g, "_");
      seen.set(k, (seen.get(k) ?? 0) + 1);
      return { ...r, key: `${k}-${seen.get(k)}` };
    }),
  };
}
const SHOP = "Оплата товаров и услуг ";
const matched = (state: AppState, st: Statement) => {
  const moves = movesOf(state, "yandex");
  return matchRows(st.rows, st.rows.map((r) => describe(r.text, r.kop)), moves, new Map())
    .sort((a, b) => a.row - b.row)
    .map((m) => [m.row, m.moves.map((j) => moves[j].ref.slice(3)).join("+"), m.how]);
};

n = 0;
eq(
  matched(app([op("2026-06-02", 312, { note: "Магнит" })]), bank([["2026-06-02", "10:00", -311.6, SHOP + "MAGNIT 1"]])),
  [[0, "m1", "same"]],
  "копейки у банка, целые рубли у владельца"
);
n = 0;
eq(
  matched(app([op("2026-06-05", 55, { note: "Автобус" }), op("2026-06-06", 55, { note: "Автобус" })]), bank([
    ["2026-06-04", "08:00", -55, SHOP + "AVTOBUS"],
    ["2026-06-05", "08:00", -55, SHOP + "AVTOBUS"],
    ["2026-06-06", "08:00", -55, SHOP + "AVTOBUS"],
  ])),
  [[1, "m1", "same"], [2, "m2", "same"]],
  "три одинаковые поездки, две внесены, лишней остаётся та, что не внесена"
);
n = 0;
eq(
  matched(app([op("2026-06-05", 700, { note: "Такси" })]), bank([
    ["2026-06-05", "08:00", -300, SHOP + "YANDEX*4121*GO"],
    ["2026-06-05", "19:00", -400, SHOP + "YANDEX*4121*GO"],
  ])),
  [[0, "m1", "sum"], [1, "m1", "sum"]],
  "две поездки одной записью"
);
n = 0;
eq(
  matched(app([op("2026-06-05", 200), op("2026-06-05", 350, { category: "Остальное / разное" })]), bank([["2026-06-05", "08:00", -549.9, SHOP + "MAGNIT"]])),
  [[0, "m1+m2", "sum"]],
  "один чек двумя записями"
);
n = 0;
eq(
  matched(app([op("2026-06-05", 500, { type: "transfer", category: "", toAccountId: "sber" }), op("2026-06-05", 500, { note: "Магнит" })]), bank([
    ["2026-06-05", "08:00", -500, SHOP + "MAGNIT"],
    ["2026-06-05", "09:00", -500, "Перевод между счетами одного клиента"],
  ])),
  [[0, "m2", "same"], [1, "m1", "same"]],
  "перевод с переводом, магазин с магазином при равных суммах"
);
n = 0;
eq(matched(app([op("2026-06-01", 500)]), bank([["2026-06-09", "08:00", -500, SHOP + "MAGNIT"]])), [], "через неделю это другая покупка");

// ----- План целиком -----
function story(): { state: AppState; st: Statement } {
  n = 0;
  const past: Operation[] = [];
  const rows: [string, string, number, string][] = [];
  // месяц руками: кофе и магазин каждый день, один пропуск
  for (let d = 1; d <= 20; d++) {
    const day = `2026-09-${String(d).padStart(2, "0")}`;
    past.push(op(day, 200, { note: "Утренний кофе", category: "Рестораны и кафе" }));
    rows.push([day, "09:00", -200, SHOP + "KAFE U PARKA 12"]);
    if (d % 2) {
      past.push(op(day, 400 + d, { note: "Магнит" }));
      rows.push([day, "18:00", -(400 + d) + 0.3, SHOP + "MAGNIT 23"]);
    }
  }
  rows.push(["2026-09-10", "21:00", -333, SHOP + "PYATEROCHKA 1"]); // не внесено тогда
  past.push(op("2026-09-04", 550, { id: "rec-sim-2026-09", recurringId: "sim", note: "Связь", category: "Мобильный / подписки" }));
  rows.push(["2026-09-04", "12:00", -550, SHOP + "T2"]);
  // дальше учёта нет
  rows.push(
    ["2026-10-01", "09:00", -220, SHOP + "KAFE U PARKA 12"],
    ["2026-10-04", "12:00", -560, SHOP + "T2"],
    ["2026-10-05", "13:00", -1000, "Исходящий перевод СБП, Иван Петрович И., +7 900 000-00-00, Сбербанк"],
    ["2026-10-09", "13:00", -700, "Исходящий перевод СБП, Анна Тестовна Т., +7 900 000-00-00, Т-Банк"],
    ["2026-10-12", "15:00", 9000, "Входящий перевод СБП, Пётр Тестович К., +7 900 000-00-00, Сбербанк"],
    ["2026-10-29", "03:00", -5000, "Погашение кредита по договору № 1"],
    ["2026-11-05", "20:00", -99.9, SHOP + "NEVEDOMO CHTO"]
  );
  rows.sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : 1));
  const state = app(past, {
    recurring: [{ id: "sim", title: "Связь", type: "expense_personal", category: "Мобильный / подписки", amount: 550, accountId: "yandex", dayOfMonth: 4, startMonth: "2026-09", note: "", kind: "subscription" }],
    credits: [{ id: "loan", name: "Кредит", received: 20000, receivedDate: "2026-09-29", payment: 5000, count: 4, paymentDates: ["2026-10-29", "2026-11-29", "2026-12-29", "2027-01-29"], accountId: "yandex", payments: [] }],
  });
  return { state, st: bank(rows, 50000, "2026-11-10") };
}
{
  const { state, st } = story();
  const plan = buildPlan(state, st, "yandex");
  const s = summarize(plan, NO_CHOICES);
  eq([s.matched, s.old, s.adding, s.asking], [31, 1, 5, 2], "узнано, не внесено тогда, новое и непонятное");
  eq([summarize(plan, agreed(plan)).adding, summarize(plan, agreed(plan)).asking], [7, 0], "с ответами добавится всё");
  eq(plan.manualUntil, "2026-09-20", "до какого дня учёт вели руками");
  const by = (text: string) => plan.rows.find((r) => r.row.text.includes(text) && r.status === "new")!;
  eq(by("KAFE U PARKA").target, { kind: "op", type: "expense_personal", category: "Рестораны и кафе", note: "Утренний кофе" }, "категория и заметка выучены по прошлым записям");
  eq(by("T2").target, { kind: "sub", ruleId: "sim", month: "2026-10" }, "подписка узнана, хотя сумма выросла");
  eq(by("Иван Петрович").target, { kind: "transfer", otherId: "sber", note: "" }, "перевод себе в другой банк");
  eq(by("Погашение кредита").target, { kind: "credit", creditId: "loan" }, "платёж по кредиту");
  eq(plan.asks.map((a) => [a.label, a.income]), [["Пётр К.", true], ["Анна Т.", false]], "спрашиваем только неизвестных, пришедшие деньги первыми, а мелочь не спрашиваем");

  eq(plan.asks[0].target, { kind: "op", type: "income", category: "Прочий доход", note: "Пётр" }, "приход подписан одним именем, по нему пульт узнаёт заказчика");

  const before = JSON.stringify(state);
  const silent = applyPlan(state, plan, NO_CHOICES, 5000, "imp1");
  eq([silent.operations.length - state.operations.length, silent.bankImports![0].asked, currentBalance(silent, "yandex")], [4, 2, st.closingKop! / 100], "непонятное не записано, а остаток всё равно как в банке");
  const after = applyPlan(state, plan, agreed(plan), 5000, "imp1");
  eq(JSON.stringify(state), before, "исходные данные не тронуты");
  eq(currentBalance(after, "yandex"), st.closingKop! / 100, "остаток как в банке");
  eq(state.operations.every((o) => JSON.stringify(o) === JSON.stringify(after.operations.find((x) => x.id === o.id))), true, "записи владельца не изменились");
  eq(after.credits[0].payments.map((p) => [p.date, p.amount]), [["2026-10-29", 5000]], "платёж лёг в кредит");
  eq(after.operations.find((o) => o.id === "rec-sim-2026-10")?.amount, 560, "подписка оплачена настоящей суммой");
  eq(paymentCalendar(after, "2026-10", "2026-11-10").filter((i) => !i.paid).length, 0, "в октябре неоплаченного нет");
  eq(accountedUntil(after), "2026-11-10", "учёт есть по конец выписки");
  const transfer = after.operations.find((o) => o.type === "transfer")!;
  eq([transfer.accountId, transfer.toAccountId, transfer.time], ["yandex", "sber", "13:00"], "направление перевода и время");

  // та же выписка ещё раз, потом более длинная
  const again = buildPlan(after, st, "yandex");
  eq([summarize(again, NO_CHOICES).adding, again.rows.filter((r) => r.status !== "known").map((r) => r.status)], [0, ["old"]], "повторная загрузка ничего не добавляет, пропущенное тогда предложит ещё раз");
  const longer = bank(
    [...st.rows.map((r) => [r.date, r.time!, r.kop / 100, r.text] as [string, string, number, string]), ["2026-11-12", "10:00", -500, "Исходящий перевод СБП, Анна Тестовна Т., +7 900 000-00-00, Т-Банк"], ["2026-11-13", "10:00", -150, SHOP + "NEVEDOMO CHTO"]],
    50000
  );
  const next = buildPlan(after, longer, "yandex");
  eq([summarize(next, agreed(next)).adding, summarize(next, agreed(next)).old], [2, 1], "из длинной выписки добавятся только новые строки");
  eq(next.asks.map((a) => a.label), ["Анна Т."], "магазин второй раз не спрашиваем, человека с одной операцией переспросим");
  const after2 = applyPlan(after, next, NO_CHOICES, 6000, "imp2");
  eq(currentBalance(after2, "yandex"), longer.closingKop! / 100, "остаток по новой выписке");

  // отмена
  const back = undoImport(after, "imp1", 7000);
  eq(currentBalance(back, "yandex"), currentBalance(state, "yandex"), "отмена вернула остаток");
  eq(back.operations.filter((o) => !o.deleted).map((o) => o.id), state.operations.map((o) => o.id), "отмена убрала добавленное и только его");
  eq(back.credits[0].payments, [], "отмена убрала платёж из кредита");
  eq(lastImport(back), undefined, "отменённая загрузка не считается");
  const redo = applyPlan(back, buildPlan(back, st, "yandex"), agreed(plan), 8000, "imp3");
  eq([redo.operations.filter((o) => !o.deleted).length, currentBalance(redo, "yandex")], [after.operations.length, st.closingKop! / 100], "после отмены можно загрузить заново");

  // ответы владельца
  const anna = plan.asks.find((a) => a.label === "Анна Т.")!;
  const answered = applyPlan(state, plan, { groups: { ...agreed(plan).groups, [anna.key]: { kind: "op", type: "credit_loan", category: "Дал в долг", note: "Анна" } }, rows: {}, includeOld: true }, 5000, "imp1");
  eq(answered.operations.find((o) => o.note === "Анна")?.category, "Дал в долг", "ответ владельца сильнее предложения");
  eq(answered.operations.length, after.operations.length + 1, "пропущенное раньше добавляется по галочке");
  eq(currentBalance(answered, "yandex"), st.closingKop! / 100, "остаток от ответов не зависит");

  // запись поменяли руками после загрузки, учимся на новой категории
  const edited = { ...after, operations: after.operations.map((o) => (o.note === "Nevedomo chto" ? { ...o, category: "Продукты / еда / вода", updatedAt: 5500 } : o)) };
  eq(buildPlan(edited, longer, "yandex").rows.find((r) => r.status === "new" && r.row.text.includes("NEVEDOMO"))!.target, { kind: "op", type: "expense_personal", category: "Продукты / еда / вода", note: "Nevedomo chto" }, "следующая загрузка помнит исправление");
}

// День сверки другого счёта: перевод до сверки в остатке уже учтён, после нет
{
  n = 0;
  const at = Date.parse("2026-10-03T16:00:00+03:00");
  const sber = { id: "sber", name: "Сбербанк", baseBalance: 1000, reconciled: { date: "2026-10-03", balance: 1000, at, dayKeys: [], base: 1000 } };
  const state = app([], { accounts: [{ id: "yandex", name: "Яндекс Банк", baseBalance: 0 }, sber] });
  const me = "Исходящий перевод СБП, Иван Петрович И., +7 900 000-00-00, Сбербанк";
  const st = bank([["2026-10-03", "11:00", -300, me], ["2026-10-03", "19:00", -500, me]], 1000);
  const after = applyPlan(state, buildPlan(state, st, "yandex"), NO_CHOICES, at + 1e9, "i");
  eq(currentBalance(after, "sber"), 1500, "учтён только перевод после сверки");
}

// Старая выписка не сбивает свежую сверку
{
  n = 0;
  const state = app([], { accounts: [{ id: "yandex", name: "Яндекс Банк", baseBalance: 777, reconciled: { date: "2026-12-01", balance: 777, at: 9e12, dayKeys: [], base: 777 } }] });
  const st = bank([["2026-10-03", "11:00", -300, SHOP + "MAGNIT"]], 1000);
  const after = applyPlan(state, buildPlan(state, st, "yandex"), NO_CHOICES, 1, "i");
  eq([currentBalance(after, "yandex"), after.bankImports?.[0].before], [777, undefined], "остаток не сдвинулся");
  eq(currentBalance(undoImport(after, "i", 2), "yandex"), 777, "и после отмены тоже");
  eq(accountBalanceAt(after, "yandex", "2026-10-02"), 1077, "история до сверки посчитана с новой записью");
}

// ----- Взгляд вперёд для календаря пульта -----
{
  const { state, st } = story();
  const loaded = applyPlan(state, buildPlan(state, st, "yandex"), NO_CHOICES, 5000, "imp1");
  const withDebt = { ...loaded, debts: [{ id: "d1", direction: "owed_to_me" as const, person: "Пётр", amount: 3000, date: "2026-11-01", dueDate: "2026-11-20", accountId: "yandex", note: "", payments: [] }] };
  const o = buildOutlook(withDebt, "2026-11-11", 1);
  const get = (id: string) => o.items.find((i) => i.id === id);
  eq([o.until, o.onHand], ["2026-11-10", currentBalance(withDebt, "yandex") + currentBalance(withDebt, "sber") - 0], "по какой день учёт и сколько на руках");
  eq([get("sub-sim@2026-10")?.paid, get("sub-sim@2026-11")?.paid, get("sub-sim@2027-02")?.date], [true, undefined, "2027-02-04"], "оплаченная, неоплаченная и будущая подписка");
  eq([get("credit-loan-0")?.paid, get("credit-loan-1")?.date, get("credit-loan-3")?.date], [true, "2026-11-29", "2027-01-29"], "платежи кредита по одному разу");
  eq(new Set(o.items.map((i) => i.id)).size, o.items.length, "перенесённое из прошлого месяца не задвоилось");
  eq([get("debt-d1")?.dir, get("debt-d1")?.title], ["in", "Вернёт Пётр"], "долг мне это приход");
  eq(outlookStale(null, "2026-11-11"), true, "в хабе его ещё нет");
  eq([outlookStale({ outlook: { v: 1, today: "2026-11-11" } }, "2026-11-11"), outlookStale({ outlook: { v: 1, today: "2026-11-10" } }, "2026-11-11")], [false, true], "обновляется раз в день");
  eq(canonicalJson(fromPayload({ ...toPayload(loaded), outlook: o })), canonicalJson(loaded), "в сравнении данных не участвует");
  n = 0;
  const steady = app(Array.from({ length: 30 }, (_, i) => op(`2026-06-${String(i + 1).padStart(2, "0")}`, i === 10 ? 90000 : 1000)));
  eq(dailySpend(steady, "2026-06-30"), 1070, "разовая крупная покупка не задирает траты в день");
}

// ----- Синхронизация -----
async function sync() {
  const { state, st } = story();
  const loaded = applyPlan(state, buildPlan(state, st, "yandex"), NO_CHOICES, 5000, "imp1");
  eq(canonicalJson(fromPayload(JSON.parse(JSON.stringify(toPayload(loaded))))), canonicalJson(loaded), "выписка переживает отправку и чтение");
  eq("bankRows" in toPayload(state), false, "без выписок документ прежний");
  // сравнение выше само идёт через toPayload и пропажу связей не заметило бы
  const trip = fromPayload(JSON.parse(JSON.stringify(toPayload(loaded))));
  eq([trip.bankRows, trip.bankImports], [loaded.bankRows, loaded.bankImports], "связи и загрузки доехали целиком");

  const merged = mergeStates(state, loaded);
  eq(Object.keys(merged.bankRows ?? {}).length, Object.keys(loaded.bankRows!).length, "второй телефон получил связи");
  const undone = undoImport(loaded, "imp1", 9000);
  eq(lastImport(mergeStates(loaded, undone)), undefined, "отмена побеждает при слиянии");
  eq(lastImport(mergeStates(undone, loaded)), undefined, "в обе стороны");

  // старая версия приложения не знает о выписках и пишет документ без них
  const oldApp = { ...toPayload(loaded) };
  delete oldApp.bankRows;
  delete oldApp.bankImports;
  eq(Object.keys(mergeStates(loaded, fromPayload(oldApp)).bankRows ?? {}).length > 0, true, "старая версия связи не стирает");

  // настоящий хаб в Node
  const hub = await startHub({ port: 0 });
  try {
    await push(hub.url, toPayload(loaded));
    const got = await pull(hub.url);
    eq(fromPayload(got.payload!).bankRows, loaded.bankRows, "хаб хранит связи");
    eq(fromPayload(got.payload!).bankImports, loaded.bankImports, "хаб хранит загрузки");
  } finally {
    await hub.close();
  }
}

// Настоящий PDF с вымышленными данными через ту же библиотеку, что в приложении
async function pdf() {
  const file = new URL("./sample.pdf", import.meta.url);
  if (!existsSync(file)) {
    failed++;
    console.error("✗ нет образца lib/statement/sample.pdf");
    return;
  }
  const warn = console.warn;
  const log = console.log;
  console.warn = console.log = () => {}; // библиотека жалуется, что в Node нет холста
  let lib: PdfJs;
  try {
    lib = (await import(new URL("../../public/pdfjs/pdf.min.mjs", import.meta.url).href)) as PdfJs;
    lib.GlobalWorkerOptions.workerSrc = new URL("../../public/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
  } finally {
    console.warn = warn;
    console.log = log;
  }
  const st = parseStatement(await readPdfLines(lib, new Uint8Array(readFileSync(file))));
  const truth = JSON.parse(readFileSync(new URL("./sample.json", import.meta.url), "utf8"));
  eq(st.rows.map((r) => [r.date, r.time, r.kop, r.text]), truth.rows.map((r: { date: string; time: string; kop: number; text: string }) => [r.date, r.time, r.kop, r.text]), "PDF прочитан без расхождений");
  eq(st.owner, truth.owner, "владелец из PDF");
}

(async () => {
  await Promise.all([sync(), pdf()]);
  console.log(`\n${passed} проверок выписки пройдено, ${failed} провалено.`);
  process.exit(failed ? 1 : 0);
})();
