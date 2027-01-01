// Вопросы про непонятные операции: что ждёт ответа, что записано наугад, что внесено
// дважды. Запуск: npm test. Имена, места и суммы вымышлены, репозиторий открытый.
import { AppState, Credit, Debt, Operation, RecurringRule } from "../types";
import { currentBalance, monthSummary, reconcileAccount, reconcileGap, withReconcileStart } from "../calc";
import { canonicalJson, fromPayload, mergeStates, toPayload } from "../sync";
import { applyBatch, lastImport, undoImport } from "./apply";
import { findChanges, sameService } from "./changes";
import { assignKeys, Row, Statement } from "./core";
import { describe, isNameless, kindOfPlace, labelOfPlace } from "./places";
import { Batch, buildBatch, Choices, isWaiting, NO_CHOICES, PlanRow, summarize, Target } from "./plan";
import { Answer, answerRows, cashGap, Question, questionsOf, revertAnswer, sameHere, waitingCount } from "./questions";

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

// ----- Заготовки -----
const NOW = 1_795_000_000_000;
let n = 0;
const op = (date: string, amount: number, note: string, p: Partial<Operation> = {}): Operation => ({ id: `m${++n}`, date, type: "expense_personal", category: "Остальное / разное", amount, accountId: "yandex", note, updatedAt: 1, ...p });
const debt = (id: string, p: Partial<Debt>): Debt => ({ id, direction: "owed_to_me", person: "Боря", amount: 1000, date: "2026-10-01", accountId: "yandex", note: "", payments: [], updatedAt: 1, ...p });
const rule = (id: string, title: string, amount: number, p: Partial<RecurringRule> = {}): RecurringRule => ({ id, title, type: "expense_personal", category: "Остальное / разное", amount, accountId: "yandex", dayOfMonth: 1, startMonth: "2026-09", note: "", kind: "subscription", ...p });
function app(p: Partial<AppState> = {}): AppState {
  return {
    accounts: [
      { id: "yandex", name: "Яндекс банк", baseBalance: 1000 },
      { id: "sber", name: "Сбербанк", baseBalance: 1000 },
      { id: "tinkoff", name: "Тинькофф", baseBalance: 1000 },
      { id: "cash", name: "Наличные", baseBalance: 500 },
    ],
    operations: [], credits: [], debts: [], recurring: [], templates: [], goal: { name: "", target: 0, saved: 0 }, budgets: {}, primaryAccountId: "yandex", updatedAt: 0, ...p,
  } as unknown as AppState;
}
type R = [string, string, number, string, string?];
const ACCOUNT: Record<string, string> = { yandex: "yandex", sber: "sber", tbank: "tinkoff" };
function stmt(bank: Statement["bank"], rows: R[], p: Partial<Statement> = {}): Statement {
  const list = rows.map(([date, time, sum, text, group]): Row => ({ date, ...(time ? { time } : {}), kop: Math.round(sum * 100), text, ...(group ? { group } : {}) }));
  const inKop = list.reduce((s, r) => s + Math.max(0, r.kop), 0);
  const outKop = list.reduce((s, r) => s + Math.max(0, -r.kop), 0);
  return { bank, kind: "card", from: "2026-11-01", to: "2026-11-30", openingKop: 100000, closingKop: 100000 + inKop - outKop, inKop, outKop, owner: "Иванов Иван Петрович", tail: `000${bank.length}`, rows: assignKeys(list, bank[0]), ...p };
}
const plan = (s: AppState, list: Statement[]): Batch => buildBatch(s, list.map((statement) => ({ statement, account: s.accounts.find((a) => a.id === ACCOUNT[statement.bank])! })));
const load = (s: AppState, list: Statement[], id = "A", now = NOW, choices: Choices = NO_CHOICES) => applyBatch(s, plan(s, list), choices, now, id);
const all = (b: Batch): PlanRow[] => b.plans.flatMap((p) => p.rows);
const find = (b: Batch, t: string) => all(b).find((r) => r.row.text.includes(t))!;
const live = (s: AppState) => s.operations.filter((o) => !o.deleted);
const look = (o: Operation) => `${o.date} ${o.type === "transfer" ? `${o.accountId}>${o.toAccountId}` : o.category} ${o.amount} ${o.note}`.trim();
const balances = (s: AppState) => s.accounts.map((a) => currentBalance(s, a.id));
const keysOf = (q: Question) => q.items.map((i) => i.key);
const ask = (s: AppState, label: string, income?: boolean) => questionsOf(s).find((q) => q.label === label && (income === undefined || q.income === income))!;
const answer = (s: AppState, q: Question, a: Answer | null, now = NOW + 1000) => answerRows(s, keysOf(q), a, now);
const IN = (who: string, tail = "03") => `Входящий перевод СБП, ${who}, +7 900 000-00-${tail}, Сбербанк`;
const OUT = (who: string, tail = "03") => `Исходящий перевод СБП, ${who}, +7 900 000-00-${tail}, Сбербанк`;
const TOPUP = "Пополнение. Система быстрых платежей";
const op0 = (category: string, note: string, type: "income" | "expense_personal" | "expense_work" | "credit_loan" = "income"): Target => ({ kind: "op", type, category, note });

// ----- Непонятное ждёт, понятное добавляется -----
const mixed = stmt("yandex", [
  ["2026-11-03", "10:00", -300, "Оплата товаров и услуг MAGNIT"],
  ["2026-11-05", "11:00", 9000, IN("Зоя Тестовна П.")],
  ["2026-11-07", "12:00", -2500, OUT("Глеб Тестович Ж.", "04")],
  ["2026-11-09", "13:00", -1700, "Оплата товаров и услуг NEVEDOMO"],
  ["2026-11-30", "14:00", 4000, IN("Зоя Тестовна П.")],
]);
{
  const s = load(app(), [mixed]);
  eq(live(s).map(look), ["2026-11-03 Продукты / еда / вода 300 Магнит"], "в учёт попало только понятное");
  eq([waitingCount(s), s.bankImports![0].added, s.bankImports![0].asked], [4, 1, 4], "остальное ждёт ответа");
  eq(currentBalance(s, "yandex"), mixed.closingKop! / 100, "остаток как в банке, хотя ответов нет");
  eq([monthSummary(s, "2026-11").income, monthSummary(s, "2026-11").expense], [0, 300], "в итоги непонятное не входит");
  eq(questionsOf(s).map((q) => [q.label, q.income, q.waiting, q.items.length, q.kop / 100, q.first, q.last]), [["Зоя П.", true, true, 2, 13000, "2026-11-05", "2026-11-30"], ["Глеб Ж.", false, true, 1, 2500, "2026-11-07", "2026-11-07"], ["Nevedomo", false, true, 1, 1700, "2026-11-09", "2026-11-09"]], "один вопрос на человека, крупное сверху");
  eq(questionsOf(s).every((q) => q.guess === undefined), true, "«Прочий доход» это не догадка");
  eq(ask(s, "Зоя П.").items.map((i) => i.date), ["2026-11-30", "2026-11-05"], "в вопросе свежее сверху");

  // второй раз то же самое не спросят и не добавят
  const again = plan(s, [mixed]);
  eq([summarize(again, NO_CHOICES).adding, summarize(again, NO_CHOICES).asking, all(again).every((r) => r.status === "known")], [0, 0, true], "та же выписка ещё раз ничего не меняет");
  const undone = undoImport(s, "A", NOW + 1);
  eq([waitingCount(undone), questionsOf(undone).length, currentBalance(undone, "yandex"), lastImport(undone)], [0, 0, 1000, undefined], "отмена загрузки убрала и вопросы");

  // вопросы доезжают до другого устройства и не теряются при слиянии
  const trip = fromPayload(JSON.parse(JSON.stringify(toPayload(s))));
  eq(questionsOf(trip).map((q) => q.label), ["Зоя П.", "Глеб Ж.", "Nevedomo"], "вопрос приехал на телефон");
  const phone = answer(trip, ask(trip, "Глеб Ж."), op0("Остальное / разное", "ремонт", "expense_personal"));
  const merged = mergeStates(s, phone);
  eq([waitingCount(merged), live(merged).length, canonicalJson(mergeStates(phone, s)) === canonicalJson(merged)], [3, 2, true], "ответ с телефона побеждает вопрос, в каком порядке ни сливай");
}

// ----- Ответы -----
{
  const s = load(app({ debts: [debt("d1", { person: "Глеб", direction: "i_owe", amount: 2000, date: "2026-10-20" })], recurring: [rule("rent", "Квартира", 30000, { dayOfMonth: 7 })] }), [mixed]);
  const before = balances(s);
  const zoya = ask(s, "Зоя П.");
  const paid = answer(s, zoya, op0("Проектные выплаты", "Зоя, сайт"));
  eq(live(paid).filter((o) => o.type === "income").map(look), ["2026-11-05 Проектные выплаты 9000 Зоя, сайт", "2026-11-30 Проектные выплаты 4000 Зоя, сайт"], "обе строки стали доходом с подписью владельца");
  eq([balances(paid), waitingCount(paid), ask(paid, "Зоя П.")], [before, 2, undefined], "остаток не сдвинулся и в день, которым кончается выписка, вопрос ушёл");
  eq(live(paid).every((o) => o.time !== undefined), true, "время операции сохранилось");

  // только часть строк
  const half = answerRows(s, [zoya.items[1].key], op0("Проектные выплаты", "аванс"), NOW + 1);
  eq([live(half).length, ask(half, "Зоя П.").items.map((i) => i.date)], [2, ["2026-11-30"]], "ответ на одну строку, вторая ждёт дальше");

  const gleb = ask(s, "Глеб Ж.");
  const debtPaid = answer(s, gleb, { kind: "debt", act: "repay", person: "Глеб" });
  eq([debtPaid.debts![0].payments.map((p) => [p.date, p.amount]), live(debtPaid).length, balances(debtPaid)], [[["2026-11-07", 2500]], 1, before], "вернул долг, это не трата");
  const rent = answer(s, gleb, { kind: "sub", ruleId: "rent" });
  eq([live(rent).find((o) => o.recurringId)?.id, balances(rent)], ["rec-rent-2026-11", before], "аренда закрыла свой месяц");
  const moved = answer(s, gleb, { kind: "transfer", otherId: "cash", note: "" });
  eq([live(moved).filter((o) => o.type === "transfer").map(look), balances(moved)], [["2026-11-07 yandex>cash 2500"], [before[0], before[1], before[2], before[3] + 2500]], "перевод прибавил второму счёту, своему ничего");
  const skipped = answer(s, gleb, { kind: "skip" });
  eq([live(skipped).length, waitingCount(skipped), plan(skipped, [mixed]).asks.length], [1, 3, 0], "не учитывать это тоже ответ, больше не спросят");

  // новый кредит прямо из вопроса
  const loan: Credit["id"] = "k1";
  const credit = answerRows(s, keysOf(gleb), { kind: "credit", creditId: loan }, NOW + 1, { id: loan, name: "Рассрочка", payment: 2500, count: 4, first: "2026-11-07", accountId: "yandex" });
  eq([credit.credits.map((c) => [c.name, c.payments.length]), credit.bankImports![0].credits, balances(credit)], [[["Рассрочка", 1]], ["k1"], before], "кредит заведён и привязан к загрузке");
  eq(undoImport(credit, "A", NOW + 5).credits[0].deleted, true, "отмена загрузки уберёт и кредит из ответа");

  // отмена ответа
  for (const [what, a] of Object.entries({ доход: op0("Проектные выплаты", "x"), перевод: { kind: "transfer", otherId: "sber", note: "" }, долг: { kind: "debt", act: "borrow", person: "Зоя" }, "не учитывать": { kind: "skip" } } as Record<string, Answer>)) {
    const after = answer(s, zoya, a);
    const back = revertAnswer(after, s, after, NOW + 2000);
    eq([questionsOf(back).map((q) => [q.label, q.items.length]), balances(back), live(back).length, (back.debts ?? []).filter((d) => !d.deleted).length], [questionsOf(s).map((q) => [q.label, q.items.length]), before, live(s).length, 1], `передумал, ${what}: всё как до ответа`);
  }
  // пока думал, добавилась другая запись
  const after = answer(s, zoya, op0("Проектные выплаты", "x"));
  const added = { ...after, operations: [...after.operations, op("2026-12-01", 50, "Чай")] };
  eq(live(revertAnswer(added, s, after, NOW + 2000)).map((o) => o.note).sort(), ["Магнит", "Чай"], "отмена ответа чужого не трогает");
  // загрузку отменили уже после ответов
  eq(live(undoImport(paid, "A", NOW + 3000)).length, 0, "отмена загрузки убирает и то, что записали ответы");
}

// Узнанная запись владельца: что бы ни ответили про строку, она остаётся
{
  const s = load(app({ operations: [op("2026-11-03", 300, "Магнит", { category: "Продукты / еда / вода" })] }), [stmt("yandex", [["2026-11-03", "10:00", -300, "Оплата товаров и услуг MAGNIT"]])]);
  const key = Object.keys(s.bankRows!)[0];
  eq([s.bankRows![key].add, live(answerRows(s, [key], { kind: "skip" }, NOW + 1)).length], [undefined, 1], "запись владельца ответом не удалить");
}

// Строка без времени в день, которым кончается выписка
{
  const st = stmt("sber", [["2026-11-30", "", 5000, "Перевод от П. Зоя Тестовна", "Перевод СБП"], ["2026-11-30", "", -700, "Перевод для Ж. Глеб Тестович", "Перевод СБП"]]);
  const s = load(app(), [st]);
  const kinds: Answer[] = [op0("Разовые сделки", "Зоя"), { kind: "debt", act: "borrow", person: "Зоя" }];
  eq(kinds.map((a) => currentBalance(answer(s, ask(s, "Зоя П."), a, NOW + 86400000), "sber")), [5300, 5300], "ответили назавтра, остаток банка тот же");
}

// Долг, которого в тот день ещё не было, вернуть нельзя
{
  const s = load(app({ debts: [debt("late", { person: "Зоя", amount: 20000, date: "2026-11-20" })] }), [mixed]);
  const after = answer(s, ask(s, "Зоя П."), { kind: "debt", act: "back", person: "Зоя" });
  eq([after.debts![0].payments.map((p) => p.date), live(after).filter((o) => o.type === "credit_loan").map(look)], [["2026-11-30"], ["2026-11-05 Возврат долга мне 9000 Зоя"]], "ранний перевод не закрывает поздний долг");
}

// ----- Что считать понятным -----
{
  const past = (note: string, text: string, category = "Остальное / разное") => {
    const first = load(app(), [stmt("yandex", [["2026-10-05", "10:00", -400, text], ["2026-10-15", "10:00", -500, text]], { from: "2026-10-01", to: "2026-10-31" })]);
    return answer(first, questionsOf(first)[0], op0(category, note, "expense_personal"));
  };
  const next = (s: AppState, sum: number, text: string) => { const r = all(plan(s, [stmt("yandex", [["2026-11-10", "10:00", sum, text]])]))[0]; return [r.sure, r.target.kind === "op" ? `${r.target.category}, ${r.target.note}` : r.target.kind]; };
  const barber = OUT("Фаддей Тестович Ц.");
  eq(next(past("Стрижка", barber), -600, barber), [true, "Остальное / разное, Стрижка"], "человека, которого владелец назвал сам, больше не спрашиваем");
  eq(next(past("Стрижка", barber), -9000, barber)[0], false, "но такой суммы ему ещё не платили");
  eq(next(past("Фаддей", barber), -600, barber)[0], false, "«Остальное, Фаддей» это не ответ, спросим снова");
  const lender = past("Кафе", OUT("Борис Тестович К."), "Рестораны и кафе");
  eq(next({ ...lender, debts: [debt("d", { person: "Боря", payments: [{ id: "p", date: "2026-10-02", amount: 1000, accountId: "yandex" }] })] }, -600, OUT("Борис Тестович К."))[0], false, "с кем были долги, того спрашиваем каждый раз");
  // слова без имени
  eq([TOPUP, "Пополнение через СБП. АО БАНК"].map((t) => isNameless(describe(t, 100, { bank: "tbank" }).place)), [true, true], "под «Пополнением» бывают все подряд");
  eq(["перевод ··1234", "договор ··1234", "зоя тестовна п", "перевод по реестру"].map(isNameless), [false, false, false, false], "а тут видно, кто это");
  const t1 = load(app(), [stmt("tbank", [["2026-10-05", "", 3000, TOPUP], ["2026-10-06", "", 3000, TOPUP], ["2026-10-07", "", 3000, TOPUP]], { from: "2026-10-01", to: "2026-10-31" })]);
  const t2 = answer(t1, questionsOf(t1)[0], op0("Проектные выплаты", "Зоя"));
  const later = all(plan(t2, [stmt("tbank", [["2026-11-05", "", 3000, TOPUP]])]))[0];
  eq([later.sure, later.target.kind === "op" && later.target.note], [false, "Зоя"], "подсказать можно, добавить само нельзя");
}
{
  // кредит, который владелец уже завёл
  const k: Credit = { id: "k", name: "Банк 2", received: 47000, receivedDate: "2026-11-02", payment: 3000, count: 12, paymentDates: [], accountId: "yandex", payments: [] };
  const st = stmt("tbank", [["2026-11-03", "", 47000, "Пополнение через СБП. АО БАНК"]]);
  eq(all(plan(app({ credits: [k] }), [st])).map((r) => [r.sure, r.target]), [[true, op0("Получен кредит", "Банк 2", "credit_loan")]], "деньги по кредиту это не доход");
  eq(all(plan(app({ credits: [{ ...k, receivedAffectsBalance: true, receivedAccountId: "sber" }] }), [st]))[0].sure, false, "тело кредита уже прибавлено к счёту, тогда переспросим");
}
{
  // взнос наличных, которых по записям не было
  const cashIn = (sum: number, before: R[] = []) => find(plan(app(), [stmt("sber", [...before, ["2026-11-10", "12:00", sum, "Внесение наличных", "Внесение наличных"]])]), "Внесение").sure;
  eq([cashIn(1200), cashIn(9000), cashIn(9000, [["2026-11-08", "12:00", -10000, "Выдача наличных", "Выдача наличных"]])], [true, false, true], "столько не было, значит, их кто-то дал. Снял раньше, тогда понятно");
}

// ----- Старые операции по галочке -----
const steady = () => Array.from({ length: 20 }, (_, i) => op(`2026-10-${String(i + 1).padStart(2, "0")}`, 100 + i, "Кофе"));
{
  const s = app({ operations: steady() });
  const st = stmt("yandex", [["2026-10-12", "10:00", 7000, IN("Зоя Тестовна П.")], ["2026-10-13", "10:00", -350, "Оплата товаров и услуг MAGNIT"], ["2026-11-12", "10:00", 8000, IN("Зоя Тестовна П.")]], { from: "2026-10-01" });
  const b = plan(s, [st]);
  const key = b.asks[0].key;
  const choices: Choices = { ...NO_CHOICES, includeOld: true, groups: { [key]: op0("Проектные выплаты", "Зоя") } };
  eq([b.asks[0].count, all(b).filter((r) => isWaiting(r, choices)).map((r) => r.row.date)], [1, ["2026-10-12"]], "ответ на новую строку к старой не относится, она ждёт свой");
  const after = applyBatch(s, b, choices, NOW, "A");
  eq([live(after).length - 20, ask(after, "Зоя П.").items.map((i) => i.date)], [2, ["2026-10-12"]], "раньше она молча ложилась так же");
  eq(applyBatch(s, b, { ...choices, includeOld: false }, NOW, "A").bankRows![all(b)[0].row.key], undefined, "без галочки о старом не спрашиваем");
}

// ----- Записано наугад прошлой версией -----
// Так выглядели данные до вопросов: связь есть, а что это, никто не спросил
const wasThen = (r: PlanRow): Target => (r.target.kind === "skip" ? op0("Остальное / разное", r.about.label, "expense_personal") : r.target);
function guessed(s: AppState, list: Statement[], to: (r: PlanRow) => Target = wasThen): AppState {
  const b = plan(s, list);
  const rows = Object.fromEntries(all(b).filter((r) => !r.sure).map((r) => [r.row.key, to(r)]));
  const after = applyBatch(s, b, { ...NO_CHOICES, includeOld: true, rows }, NOW, "A");
  return { ...after, bankRows: Object.fromEntries(Object.entries(after.bankRows!).map(([k, { ok: _ok, ...l }]) => [k, l])) };
}
{
  const st = stmt("yandex", [
    ["2026-11-03", "10:00", -300, "Оплата товаров и услуг MAGNIT"],
    ["2026-11-04", "10:00", -900, "Оплата товаров и услуг LARYOK"],
    ["2026-11-05", "10:00", 9000, IN("Зоя Тестовна П.")],
    ["2026-11-06", "10:00", -1500, OUT("Фаддей Тестович Ц.", "05")],
    ["2026-11-07", "10:00", -1700, "Оплата товаров и услуг NEVEDOMO"],
    ["2026-11-08", "10:00", 12, "Капитализация процентов"],
    ["2026-11-09", "10:00", -3000, "Оплата по ЛС 5000000000 за период 202610 Без НДС"],
  ]);
  const named = (r: PlanRow): Target => (r.about.label === "Фаддей Ц." ? op0("Остальное / разное", "Стрижка", "expense_personal") : r.target);
  const s = guessed(app(), [st], named);
  eq(questionsOf(s).map((q) => [q.label, q.waiting, q.items[0].now?.kind === "op" ? q.items[0].now.category : ""]), [["Зоя П.", false, "Прочий доход"], ["Nevedomo", false, "Остальное / разное"]], "люди и незнакомое крупнее тысячи. Мелочь, проценты и названное владельцем не трогаем");
  const q = ask(s, "Зоя П.");
  const ok = answer(s, q, null);
  eq([ask(ok, "Зоя П."), JSON.stringify(ok.operations) === JSON.stringify(s.operations)], [undefined, true], "«записано верно» ничего не меняет и больше не спрашивает");
  const fixed = answer(s, q, { kind: "debt", act: "borrow", person: "Зоя" });
  eq([monthSummary(s, "2026-11").income, monthSummary(fixed, "2026-11").income, fixed.debts!.map((d) => [d.person, d.amount]), balances(fixed)], [9012, 12, [["Зоя", 9000]], balances(s)], "был доход, стал долг");
  eq(questionsOf(revertAnswer(fixed, s, fixed, NOW + 9)).map((x) => x.label), ["Зоя П.", "Nevedomo"], "после отмены снова спросим");
  eq(questionsOf(revertAnswer(ok, s, ok, NOW + 9)).map((x) => x.label), ["Зоя П.", "Nevedomo"], "и после отмены «записано верно»");
  const edited = { ...s, operations: s.operations.map((o) => (o.amount === 9000 ? { ...o, updatedAt: NOW + 5 } : o)) };
  eq(ask(edited, "Зоя П."), undefined, "запись, которую владелец поправил сам, понятна");

  // подпись от другого платежа по лицевому счёту
  const wrong = guessed(app(), [st], named);
  const mail = { ...wrong, operations: wrong.operations.map((o) => (o.amount === 3000 ? { ...o, note: "Почта для сайта" } : o)) };
  const home = ask(mail, "Коммуналка");
  eq([home.guess, questionsOf(wrong).some((x) => x.label === "Коммуналка")], [op0("Остальное / разное", "Коммуналка", "expense_personal"), false], "банк говорит «за период», а подписано почтой");
}
{
  // «Пополнение» без имени записали взносом наличных
  const s = guessed(app(), [stmt("tbank", [["2026-11-05", "", 3000, TOPUP], ["2026-11-06", "", -400, "Оплата в MAGNIT Tula RUS"]])], () => ({ kind: "transfer", otherId: "cash", note: "" }));
  eq(questionsOf(s).map((q) => [q.label, q.items.length]), [["Пополнение без имени", 1]], "откуда деньги, не видно, а записаны наличными");
}

// ----- Внесено дважды -----
{
  const bank = (rows: R[]) => stmt("yandex", rows, { from: "2026-10-01" });
  const twins = (s: AppState, rows: R[]) => questionsOf(guessed(s, [bank(rows)])).flatMap((q) => q.items.filter((i) => i.twin).map((i) => [i.date, i.twin!.text, i.twin!.date, i.twin!.refs.length]));
  const borya = "Борис Тестович К.";
  const two = app({ debts: [debt("d1", { amount: 2100, date: "2026-10-01", payments: [{ id: "p1", date: "2026-11-10", amount: 2100, accountId: "yandex" }] }), debt("d2", { amount: 7100, date: "2026-10-02", payments: [{ id: "p2", date: "2026-11-10", amount: 7100, accountId: "yandex" }] })] });
  eq(twins(two, [["2026-11-06", "10:00", 9200, IN(borya)]]), [["2026-11-06", "возврат долга, Боря", "2026-11-10", 2]], "пришло одной суммой, внесено двумя возвратами");
  const one = app({ operations: [op("2026-11-09", 13300, "Боря", { type: "income", category: "Проектные выплаты", accountId: "sber" })] });
  eq(twins(one, [["2026-11-05", "10:00", 8200, IN(borya)], ["2026-11-06", "10:00", 5100, IN(borya)]]), [["2026-11-06", "Боря", "2026-11-09", 1], ["2026-11-05", "Боря", "2026-11-09", 1]], "пришло двумя суммами, внесено одной записью, да ещё на другой счёт");
  const s = guessed(one, [bank([["2026-11-05", "10:00", 8200, IN(borya)], ["2026-11-06", "10:00", 5100, IN(borya)]])]);
  const q = questionsOf(s)[0];
  const clean = q.items.reduce((x, i) => answerRows(x, [i.key], { kind: "same", refs: i.twin!.refs }, NOW + 7), s);
  eq([monthSummary(s, "2026-11").income, monthSummary(clean, "2026-11").income, questionsOf(clean).length, balances(clean)], [26600, 13300, 0, balances(s)], "повтор убран, запись владельца осталась");
  eq(JSON.stringify(clean.operations.find((o) => o.id === one.operations[0].id)), JSON.stringify(one.operations[0]), "и не изменилась");

  eq(twins(app({ debts: [debt("d", { person: "Игнат", direction: "i_owe", amount: 8200, date: "2026-11-09" })] }), [["2026-11-05", "10:00", 8200, IN(borya)]]), [], "у записи имя другого человека, это не она");
  eq(twins(app({ operations: [op("2026-11-08", 800, "Подарок")] }), [["2026-11-05", "10:00", -800, OUT(borya)]]), [], "мелкая сумма без похожего имени ещё не повтор");
  eq(twins(app({ operations: [op("2026-11-12", 6400, "Нейросеть", { category: "Claude / GPT / нейросети", type: "expense_work" })] }), [["2026-11-08", "10:00", -6400, OUT("Иван Петрович И.", "01").replace("Сбербанк", "Озон Банк")]]), [["2026-11-08", "Нейросеть", "2026-11-12", 1]], "деньги ушли в другой банк, а покупка внесена отдельно");
  eq(twins(app({ operations: [op("2026-11-09", 5000, "Боря"), op("2026-11-07", 2000, "Боря"), op("2026-11-03", 2000, "Боря")] }), [["2026-11-05", "10:00", -7000, OUT(borya)]]), [], "подходит два набора на равном удалении, не угадываем");

  // «Мария Т.» у банка это «Мама» в долгах, видно по прошлому возврату
  const mama = app({ debts: [debt("m", { person: "Мама", direction: "i_owe", amount: 4000, date: "2026-10-10" }), debt("m2", { person: "Мама", direction: "i_owe", amount: 6700, date: "2026-11-14" })] });
  const first = load(mama, [stmt("sber", [["2026-10-20", "10:00", -4000, "Перевод для Т. Мария Тестовна", "Перевод СБП"]], { from: "2026-10-01", to: "2026-10-31" })], "S");
  const linked = answer(first, questionsOf(first)[0], { kind: "debt", act: "repay", person: "Мама" });
  eq(twins(linked, [["2026-11-10", "10:00", 6700, IN("Мария Тестовна Т.")]]), [["2026-11-10", "долг, Мама", "2026-11-14", 1]], "прозвище узнали по связи с долгом");
}

// ----- Добавлено галочкой прошлой версией -----
{
  const s = guessed(app({ operations: steady() }), [stmt("yandex", [["2026-10-12", "10:00", 7000, IN("Зоя Тестовна П.")], ["2026-11-12", "10:00", 8000, IN("Зоя Тестовна П.")]], { from: "2026-10-01" })]);
  eq(questionsOf(s).map((q) => [q.label, Boolean(q.old), q.items.map((i) => i.date)]), [["Зоя П.", false, ["2026-11-12"]], ["Зоя П.", true, ["2026-10-12"]]], "старые отдельным вопросом и в конце");
}

// ----- Вторая сторона перевода пришла позже -----
{
  const tb = stmt("tbank", [["2026-11-18", "14:41", 1200, TOPUP], ["2026-11-20", "10:00", 5000, TOPUP]]);
  const ya = stmt("yandex", [["2026-11-18", "14:42", -1200, OUT("Иван Петрович И.", "01").replace("Сбербанк", "Т-Банк")]]);
  const first = load(app(), [tb], "S1");
  eq([waitingCount(first), live(first).length], [2, 0], "пока неясно, откуда деньги");
  const second = load(first, [ya], "S2", NOW + 1000);
  eq([live(second).map(look), waitingCount(second), balances(second).slice(0, 3)], [["2026-11-18 yandex>tinkoff 1200"], 1, [-200, 1000, 7200]], "вторая выписка ответила сама");
  const back = undoImport(second, "S2", NOW + 2000);
  eq([live(back).length, waitingCount(back), balances(back)], [0, 2, balances(first)], "отменили её, и вопрос вернулся");
  eq(JSON.stringify(live(load(back, [ya], "S3", NOW + 3000)).map(look)), JSON.stringify(live(second).map(look)), "загрузили снова, ответ тот же");
  // чужой человек с той же суммой ни при чём
  const other = load(first, [stmt("yandex", [["2026-11-18", "14:42", -1200, OUT("Глеб Тестович Ж.", "04")]])], "S2", NOW + 1000);
  eq(waitingCount(other), 3, "перевод Глебу чужое пополнение не закрывает");
}

// ----- Остаток, которого банк не назвал -----
{
  const st = stmt("tbank", [["2026-11-05", "10:00", -60, "Оплата в MAGNIT Tula RUS"], ["2026-11-06", "", 3000, TOPUP]], { closingKop: null, openingKop: null });
  const s = load(app(), [st]);
  eq([currentBalance(s, "tinkoff"), currentBalance(answer(s, questionsOf(s)[0], op0("Разовые сделки", "Зоя")), "tinkoff")], [3940, 3940], "вопрос без ответа остаток не портит, и ответ тоже");
}

// ----- Наличные без записи -----
{
  const DAY = Date.parse("2026-12-10T12:00:00+03:00");
  const cash = (s: AppState, value: number, at = DAY) => ({ ...s, accounts: s.accounts.map((a) => (a.id === "cash" ? { ...a, ...reconcileAccount(s, "cash", value, "2026-12-10", at) } : a)) });
  const spend = (date: string, amount: number, p: Partial<Operation> = {}) => op(date, amount, "Наличные", { accountId: "cash", updatedAt: DAY + 60000, ...p });
  const base = app({ operations: [op("2026-11-01", 9000, "", { type: "transfer", category: "", toAccountId: "cash" }), op("2026-11-15", 2500, "Мебель", { accountId: "cash" })] });
  const s = cash(base, 1000);
  eq([currentBalance(base, "cash"), currentBalance(s, "cash"), cashGap(s)], [7000, 1000, { accountId: "cash", amount: -6000, date: "2026-12-09" }], "по записям было больше, разница ушла без записи");
  const some = { ...s, operations: [...s.operations, spend("2026-11-01", 2000)] };
  eq([cashGap(some)?.amount, currentBalance(some, "cash")], [-4000, 1000], "внесли забытую трату, вопрос про остаток, а на руках столько же");
  const got = { ...some, operations: [...some.operations, spend("2026-11-25", 3000, { type: "income", category: "Проектные выплаты" })] };
  eq([cashGap(got)?.amount, currentBalance(got, "cash")], [-7000, 1000], "вспомнили приход, значит, потрачено ещё больше");
  eq(cashGap({ ...got, operations: [...got.operations, spend("2026-12-09", 7000)] }), null, "всё объяснено");
  eq([cashGap({ ...got, operations: [...got.operations, spend("2026-12-11", 500)] })?.amount, currentBalance({ ...got, operations: [...got.operations, spend("2026-12-11", 500)] }, "cash")], [-7000, 500], "трата после сверки разницу не объясняет, она уменьшает остаток");
  const edited = { ...s, operations: s.operations.map((o) => (o.amount === 2500 ? { ...o, amount: 4500, updatedAt: DAY + 9 } : o)) };
  eq(cashGap(edited)?.amount, -4000, "поправили старую запись, разница пересчиталась");
  // история до прошлой сверки уже закрыта ею
  const early = app({ operations: [op("2026-08-01", 3000, "", { type: "transfer", category: "", accountId: "cash", toAccountId: "yandex" }), ...base.operations] });
  const first = { ...early, accounts: early.accounts.map((a) => (a.id === "cash" ? { ...a, ...reconcileAccount(early, "cash", 500, "2026-10-03", DAY - 1) } : a)) };
  const second = cash(first, 1000);
  const without = { ...second, operations: second.operations.map((o) => (o.amount === 3000 ? { ...o, deleted: true, updatedAt: DAY + 5 } : o)) };
  eq([cashGap(second)?.amount, cashGap(without)?.amount, currentBalance(without, "cash")], [-6000, -6000, 1000], "убрали летнюю запись, осенней разницы это не касается");
  eq([cashGap(cash(second, 400, DAY + 5))?.amount, cashGap(cash({ ...second, operations: [...second.operations, spend("2026-12-09", 6000)] }, 1000, DAY + 90000))], [-6600, null], "вписали другую цифру в тот же день, начало прежнее");
  // сверка прошлой версии начала не помнит, а после неё уже внесли трату
  const old = { ...second, operations: [...second.operations, spend("2026-11-20", 1500)], accounts: second.accounts.map((a) => (a.id === "cash" ? { ...a, reconciled: { ...a.reconciled!, prev: undefined } } : a)) };
  const healed = withReconcileStart(old);
  eq([cashGap(old), cashGap(healed)?.amount, currentBalance(healed, "cash"), withReconcileStart(healed) === healed], [null, -4500, 1000, true], "начало восстановлено, второй раз ничего не меняется");
  const cleaned = { ...healed, operations: healed.operations.map((o) => (o.amount === 3000 ? { ...o, deleted: true, updatedAt: DAY + 7 } : o)) };
  eq(cashGap(cleaned)?.amount, -4500, "и летние правки ему не мешают");
  eq([cashGap(cash(base, 7000)), cashGap(cash(base, 6800)), cashGap(base)], [null, null, null], "сошлось, мелочь и не сверяли");
  eq(cashGap(cash(base, 12000))?.amount, 5000, "на руках больше, кто-то дал");
  eq(reconcileGap(s, "yandex"), null, "карту не сверяли, спрашивать не о чем");
}

// ----- Поправил одну, поправь и остальные -----
{
  const s = load(app(), [stmt("yandex", [["2026-11-03", "10:00", -300, "Оплата товаров и услуг MAGNIT"], ["2026-11-04", "10:00", -310, "Оплата товаров и услуг MAGNIT"], ["2026-11-05", "10:00", -320, "Оплата товаров и услуг MAGNIT"], ["2026-11-06", "10:00", -90, "Оплата товаров и услуг KOFE U MOSTA"], ["2026-11-07", "10:00", 50, "Возврат оплаты MAGNIT"]])]);
  const by = (sum: number) => live(s).find((o) => o.amount === sum)!;
  const other = { ...s, operations: s.operations.map((o) => (o.amount === 320 ? { ...o, category: "Рестораны и кафе" } : o)) };
  eq([sameHere(s, by(300)).length, sameHere(other, by(300)).length, sameHere(s, by(90)).length, sameHere(s, op("2026-11-03", 5, "Руками")).length], [2, 1, 0, 0], "то же место и та же категория. Возврат, другая категория и ручная запись не в счёт");
  const t = guessed(app(), [stmt("tbank", [["2026-11-05", "", 3000, TOPUP], ["2026-11-06", "", 4000, TOPUP]])]);
  eq(sameHere(t, live(t)[0]), [], "под «Пополнением» разные люди, остальных не трогаем");
}

// ----- Имена мест -----
eq(["зоя тестовна п", "борис к", "себе, ozon", "система быстрых платежей", "magnit", "кредит ··1234", "ип obrazcov", "договор ··1234"].map(kindOfPlace), ["person", "person", "own", "other", "shop", "credit", "shop", "other"], "вид места по ключу");
eq([labelOfPlace("зоя тестовна п", true), labelOfPlace("система быстрых платежей", true), labelOfPlace("система быстрых платежей", false), labelOfPlace("перевод в ozon bank", false), labelOfPlace("magnit", false)], ["Зоя П.", "Пополнение без имени", "Перевод без имени", "Перевод в Ozon Bank", "Магнит"], "и как его показать");
eq([describe("Внутрибанковский перевод на +7 900 000-00-05, Зоя П.", -1).label, describe("Платеж по QR ЛС-5000000001-1 Без НДС", -1).label], ["Зоя П.", "По лицевому счёту"], "перевод на номер и платёж без периода");
{
  const b = plan(app(), [stmt("yandex", [["2026-11-05", "10:00", 100, "Входящий внутрибанковский перевод, +7 900 000-00-03, Борис К."], ["2026-11-06", "10:00", 200, IN("Борис Тестович К.")], ["2026-11-07", "10:00", 300, IN("Анна Тестовна К.")]])]);
  eq(all(b).map((r) => r.about.place), ["борис тестович к", "борис тестович к", "анна тестовна к"], "короткое и полное имя с одного телефона это один человек, другое имя это другой");
}

// ----- Ежемесячные платежи из выписок -----
{
  const s = app({ recurring: [rule("net", "Интернет", 600, { category: "Мобильный / подписки", dayOfMonth: 5 }), rule("song", "Музыка", 300, { category: "Мобильный / подписки", dayOfMonth: 6 })] });
  const month = (m: string, net: number, song: number, tax: number): R[] => [
    [`2026-${m}-05`, "10:00", -net, "Оплата товаров и услуг INTERNET"], [`2026-${m}-06`, "10:00", -song, "Оплата товаров и услуг MUZYKA"],
    [`2026-${m}-${m === "10" ? "18" : "25"}`, "10:00", -tax, "Оплата товаров и услуг NALOG"], [`2026-${m}-11`, "10:00", -320, "Оплата товаров и услуг KOFE"], [`2026-${m}-12`, "10:00", -320, "Оплата товаров и услуг KOFE"],
  ];
  const after = load(s, [stmt("yandex", [...month("09", 620, 300, 900), ...month("10", 700, 300, 1740), ...month("11", 560, 390, 1290), ["2026-11-21", "10:00", -399, "Оплата СБП QR (YANDEX PLUS)"]], { from: "2026-09-01" })]);
  eq(findChanges(after).map((c) => (c.kind === "price" ? [c.title, c.was, c.now] : c.kind === "monthly" ? [c.title, c.amount, c.day, Boolean(c.about)] : [c.title])), [["Налог", 1290, 28, true], ["Яндекс Плюс", 399, 21, false], ["Музыка", 300, 390]], "налог с разной суммой, новая подписка и подорожавшая. Интернет гуляет как всегда, кофе не подписка");
  const mine = { ...after, recurring: [{ ...after.recurring![0], amount: 800, updatedAt: NOW + 1 }, { ...after.recurring![1], amount: 350, updatedAt: NOW + 1 }] };
  eq(findChanges(mine).map((c) => c.title), ["Налог", "Яндекс Плюс"], "платёж поправили после загрузки, не спорим");
  eq([sameService("Сервер голландский", "VPN Голландия"), sameService("Яндекс Плюс", "Яндекс Музыка"), sameService("Мобильная связь", "Мобильный банк"), sameService("Интернет", "Интернет дома")], [true, false, false, true], "в плане стоит под другим именем, второй раз не предлагаем");
  const tax = { ...after, recurring: [...after.recurring!, rule("tax", "Налог", 1290, { dayOfMonth: 28, startMonth: "2026-12" })] };
  const dec = all(plan(tax, [stmt("yandex", [["2026-12-27", "10:00", -2400, "Оплата товаров и услуг NALOG"]], { from: "2026-12-01", to: "2026-12-31" })]))[0];
  eq(dec.target, { kind: "sub", ruleId: "tax", month: "2026-12" }, "в плане стоит другая сумма, а налог узнан по имени");
}

console.log(`\n${passed} проверок вопросов пройдено, ${failed} провалено.`);
process.exit(failed ? 1 : 0);
