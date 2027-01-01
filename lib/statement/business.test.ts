// Тесты расчётного счёта, файл 1С. Запуск: npm test
// Все имена, номера и суммы вымышлены.
import { AppState } from "../types";
import { currentBalance } from "../calc";
import { decodeOneC, isOneC, parseOneC } from "./banks/onec";
import { assignKeys, linesFromText, Row, Statement, StatementError } from "./core";
import { kindOfFile } from "./file";
import { parseStatement } from "./parse";
import { describe, describeRow, fullPerson } from "./places";
import { accountFor, newAccountName } from "./owner";
import { Batch, buildBatch, Choices, NO_CHOICES, summarize } from "./plan";
import { applyBatch, undoImport } from "./apply";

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

// ----- Файл как у банка -----
const ME = "40802810000000001234";
const MY_INN = "770000000012";
const ALFA = 'АО "АЛЬФА-БАНК"';
interface Doc {
  n: string;
  date: string; // 05.11.2026
  sum: string; // «-25000.00» это расход
  who: string;
  inn?: string;
  bank?: string;
  why: string;
  extra?: string[];
}
const DOCS: Doc[] = [
  { n: "17", date: "05.11.2026", sum: "25000.00", who: 'ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ "РОМАШКА"', inn: "7700000001", bank: "ПАО СБЕРБАНК", why: "Оплата по счету № 5 от 01.11.2026 за сайт для кафе. НДС не облагается" },
  { n: "3", date: "06.11.2026", sum: "-20000.00", who: "Иванов Иван Петрович", inn: MY_INN, bank: ALFA, why: "Перевод собственных средств. НДС не облагается" },
  { n: "901", date: "06.11.2026", sum: "-49.00", who: ALFA, inn: "7728168971", bank: ALFA, why: "Комиссия за перевод согласно тарифам" },
  { n: "44", date: "20.11.2026", sum: "7000.5", who: "ИП ПЕТРОВА ЗОЯ СЕРГЕЕВНА", inn: "770000000099", bank: 'АО "ТБАНК"', why: "Доплата по договору" },
];
function file(docs: Doc[] = DOCS, p: { opening?: number; plus?: string; minus?: string; closing?: string; head?: string[]; sections?: string[]; account?: string } = {}): string {
  const num = (s: string) => Number(s);
  const plus = docs.reduce((s, d) => s + Math.max(0, num(d.sum)), 0);
  const minus = docs.reduce((s, d) => s + Math.max(0, -num(d.sum)), 0);
  const opening = p.opening ?? 5000;
  const account = p.account ?? ME;
  const side = (who: string, name: string, acc: string, inn: string, bank: string) => [
    `${who}Счет=${acc}`,
    `${who}=ИНН ${inn} ${name}`,
    `${who}ИНН=${inn}`,
    `${who}1=${name}`,
    `${who}Банк1=${bank}`,
  ];
  return [
    "1CClientBankExchange",
    "ВерсияФормата=1.03",
    "Кодировка=Windows",
    "Отправитель=Интернет-банк",
    ...(p.head ?? ["ДатаСоздания=01.12.2026", "ВремяСоздания=10:00:00"]),
    "ДатаНачала=01.11.2026",
    "ДатаКонца=30.11.2026",
    `РасчСчет=${account}`,
    ...(p.sections ?? [
      "СекцияРасчСчет",
      "ДатаНачала=01.11.2026",
      "ДатаКонца=30.11.2026",
      `РасчСчет=${account}`,
      `НачальныйОстаток=${opening.toFixed(2)}`,
      `ВсегоПоступило=${p.plus ?? plus.toFixed(2)}`,
      `ВсегоСписано=${p.minus ?? minus.toFixed(2)}`,
      `КонечныйОстаток=${p.closing ?? (opening + plus - minus).toFixed(2)}`,
      "КонецРасчСчет",
    ]),
    ...docs.flatMap((d) => {
      const out = d.sum.startsWith("-");
      const me = side(out ? "Плательщик" : "Получатель", "ИП Иванов Иван Петрович", account, MY_INN, ALFA);
      const them = side(out ? "Получатель" : "Плательщик", d.who, "40702810000000005678", d.inn ?? "", d.bank ?? "ПАО СБЕРБАНК");
      return [
        "СекцияДокумент=Платежное поручение",
        `Номер=${d.n}`,
        // день самого документа бывает раньше, чем деньги дошли
        "Дата=04.11.2026",
        `Сумма=${d.sum.replace("-", "")}`,
        ...(out ? [`ДатаСписано=${d.date}`, "ДатаПоступило="] : ["ДатаСписано=", `ДатаПоступило=${d.date}`]),
        ...me,
        ...them,
        `НазначениеПлатежа=${d.why}`,
        ...(d.extra ?? []),
        "КонецДокумента",
      ];
    }),
    "КонецФайла",
    "",
  ].join("\r\n");
}
// обратная таблица кодировки: какой байт какую букву даёт
function encode(text: string, name: string): Uint8Array {
  const map = new Map<string, number>();
  for (let i = 0; i < 256; i++) map.set(new TextDecoder(name).decode(new Uint8Array([i])), i);
  return new Uint8Array([...text].map((c) => map.get(c) ?? 63));
}
const one = (text: string): Statement => parseOneC(text)[0];

{
  const st = one(file());
  eq(
    [st.bank, st.kind, st.from, st.to, st.openingKop, st.inKop, st.outKop, st.closingKop, st.owner, st.tail],
    ["alfa", "business", "2026-11-01", "2026-11-30", 500000, 3200050, 2004900, 1695150, "Иванов Иван Петрович", "1234"],
    "шапка, остатки и владелец"
  );
  eq(
    st.rows.map((r) => [r.date, r.kop, r.side!.name, Boolean(r.side!.self)]),
    [
      ["2026-11-05", 2500000, 'ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ "РОМАШКА"', false],
      ["2026-11-06", -2000000, "Иванов Иван Петрович", true],
      ["2026-11-06", -4900, ALFA, false],
      ["2026-11-20", 700050, "ИП ПЕТРОВА ЗОЯ СЕРГЕЕВНА", false],
    ],
    "день прихода и списания, знак по стороне, себя узнали"
  );
  eq(JSON.stringify(st).includes(MY_INN) || JSON.stringify(st).includes(ME), false, "ИНН и номер счёта дальше разбора не идут");

  // кодировки
  const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(file())]);
  const all = [encode(file(), "windows-1251"), encode(file(), "ibm866"), new TextEncoder().encode(file()), bom];
  eq(all.map((d) => isOneC(d) && JSON.stringify(one(decodeOneC(d))) === JSON.stringify(st)), [true, true, true, true], "Windows, DOS и UTF-8 читаются одинаково");
  eq([kindOfFile(all[0]), kindOfFile(new TextEncoder().encode("%PDF-1.7 ...")), kindOfFile(new TextEncoder().encode("PK\u0003\u0004")), code(() => kindOfFile(new TextEncoder().encode("просто текст")))], ["1c", "pdf", "zip", "not-statement"], "файл узнаётся по содержимому");
}

// Доверяем, только когда сошлось
eq(
  [
    code(() => one(file(DOCS, { plus: "32001.50" }))),
    code(() => one(file(DOCS, { closing: "16951.51" }))),
    code(() => one(file(DOCS.slice(1), { plus: "32000.50" }))),
    code(() => one(file(DOCS, { sections: [] }))),
    code(() => one(file([]))),
    code(() => one("1CClientBankExchange\r\nКодировка=Windows\r\nКонецФайла")),
    code(() => one(file([{ ...DOCS[0], sum: "abc" }]))),
  ],
  ["mismatch", "mismatch", "mismatch", "no-totals", "no-rows", "not-statement", "mismatch"],
  "обороты, остатки, пропавший документ, нет итогов, пусто, не выписка, сумма не читается"
);
{
  const section = (day: string, a: string, plus: string, minus: string, b: string) => ["СекцияРасчСчет", `ДатаНачала=${day}`, `ДатаКонца=${day}`, `РасчСчет=${ME}`, `НачальныйОстаток=${a}`, ...(plus ? [`ВсегоПоступило=${plus}`, `ВсегоСписано=${minus}`] : []), `КонечныйОстаток=${b}`, "КонецРасчСчет"];
  const daily = [...section("20.11.2026", "9951.00", "7000.50", "0.00", "16951.50"), ...section("05.11.2026", "5000.00", "25000.00", "0.00", "30000.00"), ...section("06.11.2026", "30000.00", "0", "20049", "9951.00")];
  const st = one(file(DOCS, { sections: daily }));
  eq([st.from, st.to, st.openingKop, st.closingKop, st.inKop], ["2026-11-05", "2026-11-20", 500000, 1695150, 3200050], "остатки по дням складываются, порядок не важен");
  const bare = one(file(DOCS, { sections: section("01.11.2026", "5000.00", "", "", "16951.50") }));
  eq([bare.inKop, bare.outKop], [3200050, 2004900], "оборотов нет, сверяем по остаткам");
  eq(code(() => one(file(DOCS, { sections: section("01.11.2026", "5000.00", "", "", "16951.51") }))), "mismatch", "и по остаткам тоже строго");
  eq(one(file(DOCS, { head: ["ДатаСоздания=25.11.2026"] })).to, "2026-11-25", "период выбран вперёд, остаток всё равно на день выгрузки");
}
{
  // номер документа держит ключ, даже если назначение напечатали иначе
  const keys = (docs: Doc[]) => one(file(docs)).rows.map((r) => r.key);
  eq(keys(DOCS), keys(DOCS.map((d) => ({ ...d, why: `${d.why.slice(0, 9)}…` }))), "другое назначение, тот же ключ");
  const twice = keys([DOCS[2], DOCS[2]]);
  eq([twice.length, new Set(twice).size, twice[0].startsWith("r2611")], [2, 2, true], "два одинаковых документа не сливаются");
  const long = one(file([{ ...DOCS[0], why: "Оплата по счету", extra: ["№ 5 от 01.11.2026", "НазначениеПлатежа1=Оплата"] }]));
  eq(long.rows[0].side!.why, "Оплата по счету № 5 от 01.11.2026", "назначение на двух строках собрано");
  const parts = file([DOCS[0]]).replace(/НазначениеПлатежа=.*/, "НазначениеПлатежа1=Оплата по\r\nНазначениеПлатежа2=договору 7");
  eq(one(parts).rows[0].side!.why, "Оплата по договору 7", "назначение только частями");
  const second = file([DOCS[0]], { account: "40802810000000009999" }).split("\r\n");
  const both = file([DOCS[1]]).replace("КонецФайла", second.slice(second.indexOf("СекцияРасчСчет")).join("\r\n"));
  eq(parseOneC(both).map((s) => [s.tail, s.rows.length]), [["1234", 1], ["9999", 1]], "два счёта в одном файле это две выписки");
  const nameless = file(DOCS).replace(new RegExp(MY_INN, "g"), "");
  eq(one(nameless).rows.map((r) => Boolean(r.side!.self)), [false, true, false, false], "без ИНН себя узнаём по имени");
  const twin = one(file([DOCS[0], { ...DOCS[1], inn: "770000000077" }, { ...DOCS[1], n: "4", who: "Иванов И.П." }]));
  eq(twin.rows.map((r) => Boolean(r.side!.self)), [false, false, true], "полный тёзка с другим ИНН это другой человек, а свой ИНН важнее написания имени");
}
{
  const noBank = file(DOCS).replace(/(Плательщик|Получатель)Банк1=.*\r\n/g, "");
  eq(code(() => one(noBank)), "not-statement", "банк неизвестен, не угадываем");
  eq([one(noBank.replace("Отправитель=Интернет-банк", "Отправитель=Альфа-Бизнес Онлайн")).bank, one(noBank.replace(/ПлательщикСчет=/g, "ПлательщикБИК=044525593\r\nПлательщикСчет=")).bank], ["alfa", "alfa"], "банк по отправителю и по БИК");
}

// ----- Кто на другой стороне -----
eq(
  ["ИП Петрова Зоя Сергеевна", "ПЕТРОВА ЗОЯ СЕРГЕЕВНА (ИП)", "Индивидуальный предприниматель Петрова Зоя Сергеевна", "Петрова Зоя Сергеевна", "Зоя Сергеевна Петрова", "ПАО СБЕРБАНК//Петрова Зоя Сергеевна//РФ, г Тула//", "Мамедов Али Вагиф оглы", "ИП Ким Анна", "ИП Иванов И.П.", 'ООО "Ромашка"', "Студия Анна Плюс", 'АО "АЛЬФА-БАНК"'].map(fullPerson),
  ["Петрова Зоя Сергеевна", "Петрова Зоя Сергеевна", "Петрова Зоя Сергеевна", "Петрова Зоя Сергеевна", "Петрова Зоя Сергеевна", "Петрова Зоя Сергеевна", "Мамедов Али Вагиф Оглы", "Ким Анна", "Иванов И. П.", "", "", ""],
  "имя человека из платёжки"
);
const doc = (name: string, why: string, kop: number, more = {}) => {
  const d = describeRow({ text: "", kop, side: { name, why, ...more } }, "alfa");
  return [d.kind, d.label];
};
eq(
  [
    doc('ООО "СЕЛЕКТЕЛ"', "Оплата услуг", -100),
    doc("Общество с ограниченной ответственностью «Студия Вега»", "Сайт для кафе", 100),
    doc("ООО Ромашка", "Оплата", -100),
    doc("Казначейство России (ФНС России)", "Единый налоговый платеж", -100),
    doc(ALFA, "Плата за обслуживание счета", -100),
    doc(ALFA, "Выплата процентов на остаток", 100),
    doc(ALFA, "Погашение задолженности по овердрафту", -100),
    doc('ООО "РОМАШКА"', "Возврат излишне перечисленных средств", 100),
    doc(ALFA, "Операция по карте: 220015++++++7294, место совершения: RU\\TULA\\KOFE MCC5814", -100),
    doc(ALFA, "Выдача наличных в банкомате", -100),
    doc("Иванов Иван Петрович", "Взнос наличных через банкомат", 100, { self: true }),
    doc('ООО "РОМАШКА"', "Безналичный расчет по договору, оплата наличными не принимается", 100),
    doc("Иванов Иван Петрович", "что угодно", -100, { self: true }),
  ],
  [["shop", "Selectel"], ["other", "Студия Вега"], ["shop", "Ромашка"], ["shop", "Налог"], ["fee", "Комиссия банка"], ["interest", "Проценты"], ["credit", "Кредит"], ["refund", "Возврат, Ромашка"], ["shop", "Кофе"], ["cash", "Наличные"], ["cash", "Наличные"], ["other", "Ромашка"], ["own", "Между своими счетами"]],
  "виды документов"
);
eq([describeRow({ text: "", kop: 1, side: { name: "ИП ПЕТРОВА ЗОЯ СЕРГЕЕВНА", why: "" } }, "alfa").place, describe("Входящий перевод СБП, Зоя Сергеевна П., +7 900 000-00-04, Т-Банк", 1, { bank: "yandex" }).place], ["зоя сергеевна п", "зоя сергеевна п"], "человек на карте и на расчётном счёте один и тот же");
eq(
  ["Перевод собственных средств. НДС не облагается", "Перечисление личных средств на карту", "Вывод средств от предпринимательской деятельности на личные нужды", "Собственные средства"].map((t) => describe(t, 100, { bank: "alfa" }).kind),
  ["own", "own", "own", "own"],
  "свои деньги на карте узнаём по словам"
);
eq(["Оплата по договору. Перевод за услуги", "Перевод через Систему быстрых платежей от отправителя", "Перевод от К. Борис Тестович", "Оплата в LICHNYI STIL", "Безналичный перевод по договору"].map((t) => ["own", "cash"].includes(describe(t, 100, { bank: "alfa" }).kind)), [false, false, false, false, false], "чужие деньги своими не считаем");

// ----- В учёт -----
type R = [date: string, rub: number, text: string, time?: string];
function card(bank: "yandex" | "alfa" | "tbank", rows: R[], opening = 1000): Statement {
  const raw = rows.map(([date, rub, text, time]): Row => ({ date, kop: Math.round(rub * 100), text, ...(time ? { time } : {}) }));
  const inKop = raw.reduce((s, r) => s + Math.max(0, r.kop), 0);
  const outKop = raw.reduce((s, r) => s + Math.max(0, -r.kop), 0);
  return { bank, kind: "card", from: "2026-11-01", to: "2026-11-30", openingKop: opening * 100, closingKop: opening * 100 + inKop - outKop, inKop, outKop, owner: "Иванов Иван Петрович", tail: { yandex: "0001", alfa: "7294", tbank: "9794" }[bank], rows: assignKeys(raw, bank[0]) };
}
function app(extra: Partial<AppState> = {}): AppState {
  return {
    accounts: [
      { id: "yandex", name: "Яндекс банк", baseBalance: 1000 },
      { id: "tinkoff", name: "Тинькофф", baseBalance: 1000 },
      { id: "cash", name: "Наличные", baseBalance: 0 },
      { id: "alfa-business", name: "Альфа расчётный счёт", baseBalance: 5000 },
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
function plan(s: AppState, list: Statement[]): Batch {
  const busy = new Set<string>();
  return buildBatch(s, list.map((statement) => {
    const id = accountFor(s, statement, busy)!;
    busy.add(id);
    return { statement, account: s.accounts.find((a) => a.id === id)! };
  }));
}
// Владелец согласился со всем, что предложено в вопросах
const agreed = (b: Batch): Choices => ({ ...NO_CHOICES, groups: Object.fromEntries(b.asks.map((a) => [a.key, a.target])) });
const load = (s: AppState, list: Statement[], id = "B", now = NOW) => {
  const b = plan(s, list);
  return applyBatch(s, b, agreed(b), now, id);
};
const live = (s: AppState) => s.operations.filter((o) => !o.deleted);
const total = (s: AppState, type: string) => live(s).filter((o) => o.type.startsWith(type)).reduce((sum, o) => Math.round((sum + o.amount) * 100) / 100, 0);
const picture = (s: AppState) => ({
  доход: total(s, "income"),
  траты: total(s, "expense"),
  переводы: live(s).filter((o) => o.type === "transfer").map((o) => `${o.date} ${o.accountId}>${o.toAccountId} ${o.amount}`).sort(),
  остатки: ["yandex", "tinkoff", "alfa-business", "alfa"].map((id) => currentBalance(s, id)),
});

{
  const s = app();
  const biz = one(file());
  const alfa = card("alfa", [["2026-11-06", 20000, "Перевод собственных средств. НДС не облагается"], ["2026-11-10", -500, "Операция по карте: 220015++++++7294, место совершения: RU\\TULA\\MAGNIT MCC5411"]]);
  eq([accountFor(s, biz), accountFor(s, alfa)], ["alfa-business", "alfa"], "расчётный счёт и карта одного банка не путаются");
  const none = { ...s, accounts: s.accounts.filter((a) => a.id !== "alfa-business") };
  eq([accountFor(none, biz), newAccountName(none, biz), accountFor({ ...s, accounts: s.accounts.filter((a) => a.id !== "alfa") }, alfa)], [null, "Альфа-Банк, расчётный", null], "нет такого счёта, заведём новый, в чужой не положим");

  const b = plan(s, [biz, alfa]);
  eq([summarize(b, NO_CHOICES).incomeKop, summarize(b, NO_CHOICES).asking], [0, 2], "пока не ответили, заказчик это ещё вопрос, а не доход");
  eq([summarize(b, agreed(b)).pairs, summarize(b, agreed(b)).incomeKop, b.asks.map((a) => [a.label, a.target.kind === "op" ? `${a.target.category}, ${a.target.note}` : a.target.kind])], [1, 3200050, [["Ромашка", "Проектные выплаты, Ромашка"], ["Зоя П.", "Проектные выплаты, Зоя"]]], "доход это только заказчики, перевод себе сложился");
  const together = picture(applyBatch(s, b, agreed(b), NOW, "B"));
  eq(together, { доход: 32000.5, траты: 549, переводы: ["2026-11-06 alfa-business>alfa 20000"], остатки: [1000, 1000, 16951.5, 20500] }, "деньги не задвоились, остатки как в банке");
  eq(picture(undoImport(applyBatch(s, b, agreed(b), NOW, "B"), "B", NOW + 1)), picture(s), "отмена возвращает к началу");

  // по одному файлу в любом порядке
  for (const order of [[biz, alfa], [alfa, biz]]) {
    const step1 = load(s, [order[0]], "S1");
    const step2 = load(step1, [order[1]], "S2", NOW + 1000);
    eq([picture(step2), picture(undoImport(undoImport(step2, "S2", NOW + 2000), "S1", NOW + 3000))], [together, picture(s)], `по одному, сначала ${order[0].kind}`);
  }
  eq([load(s, [biz]), load(load(s, [biz]), [one(file())], "C", NOW + 5)].map((x) => live(x).length), [4, 4], "тот же файл второй раз ничего не добавит");

  // только карта: не доход, а перевод со своего расчётного, и об этом спросим
  const alone = plan(s, [alfa]);
  eq(alone.asks.map((a) => [a.label, a.target]), [["Собственные средства", { kind: "transfer", otherId: "alfa-business", note: "" }]], "без расчётного счёта предлагаем перевод с него");
  eq(plan(none, [alfa]).asks.map((a) => a.target.kind === "transfer" ? a.target.otherId : a.target.kind), ["yandex"], "расчётного в приложении нет, тогда с другого своего счёта");
}
{
  // Прежняя версия записала перевод себе доходом. Выписка расчётного счёта это исправит
  const s = app();
  const alfa = card("alfa", [["2026-11-06", 20000, "Перевод собственных средств. НДС не облагается"]]);
  const old = applyBatch(s, plan(s, [alfa]), { ...NO_CHOICES, groups: { "+собственные средства": { kind: "op", type: "income", category: "Прочий доход", note: "Перевод собственных средств" } } }, NOW, "S1");
  eq(picture(old).доход, 20000, "сначала это доход");
  eq([picture(load(old, [one(file())], "S2", NOW + 1000)).доход, live(load(old, [one(file())], "S2", NOW + 1000)).length], [32000.5, 4], "потом перевод, новой записи нет");
}
{
  // Заказчик заплатил столько же, сколько ушло с карты без имени в тот же день
  const tb = card("tbank", [["2026-11-05", -25000, "Внешний перевод по номеру телефона +79000000009", "12:00"]]);
  const b = plan(app(), [tb, one(file())]);
  eq([summarize(b, agreed(b)).pairs, summarize(b, agreed(b)).incomeKop], [0, 3200050], "платёж заказчика не принят за перевод себе");
}
{
  // ИП на карте другого банка: я сам или заказчик
  const ya = card("yandex", [["2026-11-07", 3000, "Входящий перевод СБП, ИП Иванов Иван Петрович, +7 900 000-00-01, Альфа-Банк", "10:00"], ["2026-11-08", 4000, "Входящий перевод СБП, ИП Петрова Зоя Сергеевна, +7 900 000-00-04, Т-Банк", "10:00"]]);
  const b = plan(app(), [ya]);
  eq(b.plans[0].rows.map((r) => [r.target, r.sure]), [[{ kind: "transfer", otherId: "alfa-business", note: "" }, true], [{ kind: "op", type: "income", category: "Прочий доход", note: "Зоя" }, false]], "со своего ИП это перевод, от чужого приход");
}
{
  // PDF расчётного счёта: говорим, какой файл нужен, а не кладём на карту
  const pdf = (account: string) => linesFromText([["Выписка по счету", `Номер счета ${account} За период с 01.11.2026 по 30.11.2026`, "Входящий остаток 5 000,00 RUR", "Поступления 0,00 RUR", "Расходы 49,00 RUR", "Исходящий остаток 4 951,00 RUR", "Дата проводки Код операции Описание Сумма", "06.11.2026 MO901 Комиссия за перевод на счет 40802810000000001234 -49,00 RUR", "АО «АЛЬФА-БАНК» alfabank.ru"]]);
  eq([code(() => parseStatement(pdf("40802810000000001234"))), parseStatement(pdf("40817810000000007294")).kind], ["not-statement", "card"], "выписка ИП в PDF не ложится на карту, а карта с чужим счётом в описании читается");
}

console.log(`\n${passed} проверок расчётного счёта пройдено, ${failed} провалено.`);
process.exit(failed ? 1 : 0);
