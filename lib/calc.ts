// Чистые денежные вычисления (без React) — чтобы их можно было покрыть тестами.
// store.tsx реэкспортирует всё отсюда, поэтому существующие импорты не меняются.
import {
  AppState,
  Operation,
  Debt,
  Credit,
  RecurringRule,
  Transfer,
  Account,
  Reconciliation,
} from "./types";
import { getCategorySign } from "./categories";
import { addDaysISO, monthKeyFromISO, shiftMonth } from "./format";

const pad2 = (n: number) => String(n).padStart(2, "0");

// Округление денег до копеек — гасит «хвосты» float (0.1+0.2=0.30000000000000004)
const round2 = (n: number) => Math.round(n * 100) / 100;

// Список месяцев «YYYY-MM» от start до end включительно (с предохранителем)
function monthsRange(start: string, end: string): string[] {
  if (!start || start > end) return [];
  const res: string[] = [];
  let [y, m] = start.split("-").map(Number);
  const [ey, em] = end.split("-").map(Number);
  let guard = 0;
  while ((y < ey || (y === ey && m <= em)) && guard < 600) {
    res.push(`${y}-${pad2(m)}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
    guard++;
  }
  return res;
}

function lastDayOfMonth(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}

// Разница в днях между двумя ISO-датами. Считает от ПЕРЕДАННОЙ даты, а не от
// «сейчас», иначе поведение нельзя проверить тестом: daysUntil из format.ts
// завязан на new Date() и в тесте всегда отвечал бы про сегодня.
function daysBetweenISO(from: string, to: string): number {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  return Math.round(
    (new Date(ty, tm - 1, td).getTime() - new Date(fy, fm - 1, fd).getTime()) /
      86400000
  );
}

// Какие операции по регулярным правилам нужно создать.
// id операции детерминированный (`rec-<rule>-<month>`) — это исключает дубли
// при повторной генерации и между устройствами при синхронизации.
export function dueRecurringOperations(
  rules: RecurringRule[],
  existingIds: Set<string>,
  currentMonth: string,
  today: string
): Operation[] {
  const out: Operation[] = [];
  for (const r of rules) {
    if (r.deleted || r.active === false || !r.startMonth || !r.category) continue;
    if (r.kind === "subscription") continue; // подписки списываются вручную
    if (r.type === "transfer") continue; // у правила нет получателя
    for (const month of monthsRange(r.startMonth, currentMonth)) {
      const id = `rec-${r.id}-${month}`;
      if (existingIds.has(id)) continue; // уже создана или удалена (надгробие)
      const day = Math.min(Math.max(1, r.dayOfMonth || 1), lastDayOfMonth(month));
      const date = `${month}-${pad2(day)}`;
      if (month === currentMonth && date > today) continue; // ещё не наступило
      out.push({
        id,
        date,
        type: r.type,
        category: r.category,
        amount: r.amount,
        accountId: r.accountId,
        note: r.note ?? "",
        recurringId: r.id,
        updatedAt: 0,
      });
    }
  }
  return out;
}

// Вернуть связь с правилом оплатам подписок и регулярным операциям, у которых
// её стёрло прежнее редактирование. Id таких операций детерминированный
// (rec-<правило>-<YYYY-MM>), так что правило восстанавливается однозначно.
// Применяется и к локальным данным, и к пришедшим из хаба: правка одинаковая с
// обеих сторон, поэтому при слиянии она не теряется.
export function restoreRecurringIds(
  operations: Operation[],
  rules: RecurringRule[]
): Operation[] {
  const ruleIds = new Set(rules.map((r) => r.id));
  let changed = false;
  const out = operations.map((o) => {
    if (o.recurringId) return o;
    const m = /^rec-(.+)-\d{4}-\d{2}$/.exec(o.id);
    if (!m || !ruleIds.has(m[1])) return o;
    changed = true;
    return { ...o, recurringId: m[1] };
  });
  return changed ? out : operations;
}

// Дельта операции для баланса счёта
export function operationDelta(op: Operation): number {
  if (op.type === "income") return op.amount;
  if (op.type === "expense_personal" || op.type === "expense_work")
    return -op.amount;
  if (op.type === "transfer") return op.toAccountId ? -op.amount : 0; // со счёта-источника уходит
  // credit_loan — по знаку категории
  return getCategorySign(op.type, op.category) * op.amount;
}

// Дельта операции для КОНКРЕТНОГО счёта (учитывает перевод: −у источника, +у получателя)
export function operationAccountDelta(op: Operation, accountId: string): number {
  if (op.type === "transfer") {
    // Перевод без получателя (его могла сохранить старая форма регулярных
    // операций) никуда деньги не переносит, значит и со счёта их не снимает.
    if (!op.toAccountId || op.accountId === op.toAccountId) return 0;
    if (op.accountId === accountId) return -op.amount;
    if (op.toAccountId === accountId) return op.amount;
    return 0;
  }
  return op.accountId === accountId ? operationDelta(op) : 0;
}

// Влияние долга на баланс конкретного счёта.
// «Мне должны»: дал в долг → деньги ушли (−), возврат → пришли (+).
// «Я должен»: взял в долг → деньги пришли (+), возврат → ушли (−).
export function debtAccountDelta(debt: Debt, accountId: string): number {
  const sign = debt.direction === "owed_to_me" ? -1 : 1; // эффект исходной выдачи/получения
  let delta = 0;
  if (debt.accountId === accountId) delta += sign * debt.amount;
  for (const p of debt.payments) {
    if (p.accountId === accountId) delta += -sign * p.amount; // возврат обратен исходному
  }
  return delta;
}

// Влияние кредита на баланс счёта: платежи списываются со счёта (−).
// Старые кредиты могли быть уже учтены в стартовом балансе, поэтому тело
// кредита начисляем только при явном receivedAffectsBalance=true.
export function creditAccountDelta(credit: Credit, accountId: string): number {
  let delta = 0;
  if (credit.receivedAffectsBalance) {
    const targetAccountId = credit.receivedAccountId || credit.accountId;
    if (targetAccountId === accountId) delta += credit.received;
  }
  for (const p of credit.payments) {
    if (p.accountId === accountId) delta -= p.amount;
  }
  return delta;
}

// Влияние перевода на баланс конкретного счёта.
export function transferAccountDelta(t: Transfer, accountId: string): number {
  if (t.fromAccountId === t.toAccountId) return 0;
  if (t.fromAccountId === accountId) return -t.amount;
  if (t.toAccountId === accountId) return t.amount;
  return 0;
}

export function creditCardDueDate(account: Account, month: string): string | null {
  if (account.kind !== "credit_card" || !account.creditPaymentDay) return null;
  const day = Math.min(
    Math.max(1, account.creditPaymentDay),
    lastDayOfMonth(month)
  );
  return `${month}-${pad2(day)}`;
}

export function nextCreditCardDueDate(
  account: Account,
  today: string
): string | null {
  const month = monthKeyFromISO(today);
  const thisMonthDate = creditCardDueDate(account, month);
  if (!thisMonthDate) return null;
  if (thisMonthDate >= today) return thisMonthDate;
  return creditCardDueDate(account, shiftMonth(month, 1));
}

// ===== Кредитка: один платёж за цикл =====
// Сумма платежа по карте каждый месяц разная, и владелец вносит её один раз.
// Раньше напоминание держалось на «долг > 0»: после оплаты новые покупки снова
// давали долг, и оно висело дальше; а через день после срока пропадало, даже
// если платить забыли. Теперь срок считается оплаченным, если в его окне есть
// хоть один перевод на карту.
//
// Окно срока D: с (D − 7 дней) по (следующий срок − 8 дней) включительно —
// то есть с момента, когда открывается напоминание об этом сроке, и до
// момента, когда открывается напоминание о следующем. Окна стыкуются без
// зазоров: неоплаченный срок висит просроченным без пауз, пока его не сменит
// следующий, а платёж, внесённый (или записанный) поздно, закрывает свой
// месяц, а не следующий.
export const CARD_REMINDER_DAYS = 7;

// Сколько внесено на карту переводами с других счетов в (from, to].
export function creditCardPaidBetween(
  state: AppState,
  accountId: string,
  from: string,
  to: string
): number {
  let sum = 0;
  for (const o of state.operations) {
    if (o.deleted || o.type !== "transfer" || o.toAccountId !== accountId) continue;
    if (o.accountId === accountId) continue;
    if (o.date > from && o.date <= to) sum += o.amount;
  }
  for (const t of state.transfers ?? []) {
    if (t.deleted || t.toAccountId !== accountId || t.fromAccountId === accountId) continue;
    if (t.date > from && t.date <= to) sum += t.amount;
  }
  return round2(sum);
}

// Баланс счёта на конец дня date.
export function accountBalanceAt(
  state: AppState,
  accountId: string,
  date: string
): number {
  const acc = state.accounts.find((a) => a.id === accountId);
  if (!acc) return 0;
  const deltas = accountDeltas(state, accountId);
  const r = activeReconciliation(acc);
  if (!r) {
    let later = 0;
    for (const d of deltas) if (d.date > date) later += d.delta;
    return round2(currentBalance(state, accountId) - later);
  }
  if (date >= r.date) {
    // остаток сверки плюс неучтённое в ней, датированное не позже date
    let sum = r.balance;
    for (const d of deltas) {
      if (!coveredByReconciliation(d, r) && d.date <= date) sum += d.delta;
    }
    return round2(sum);
  }
  // до сверки: откатываем от её остатка учтённое в нём после date
  let sum = r.balance;
  for (const d of deltas) {
    if (coveredByReconciliation(d, r) && d.date > date) sum -= d.delta;
  }
  return round2(sum);
}

export interface CardCycle {
  due: string; // срок платежа
  from: string; // окно платежей: после этой даты…
  to: string; // …и по эту включительно
  paidAmount: number; // внесено в окне
  paid: boolean;
  owedAtDue: number; // долг по карте на конец дня срока
}

// Цикл карты со сроком в месяце month (YYYY-MM).
export function creditCardCycleForMonth(
  state: AppState,
  account: Account,
  month: string
): CardCycle | null {
  const due = creditCardDueDate(account, month);
  const nextDue = creditCardDueDate(account, shiftMonth(month, 1));
  if (!due || !nextDue) return null;
  const from = addDaysISO(due, -(CARD_REMINDER_DAYS + 1));
  const to = addDaysISO(nextDue, -(CARD_REMINDER_DAYS + 1));
  const paidAmount = creditCardPaidBetween(state, account.id, from, to);
  return {
    due,
    from,
    to,
    paidAmount,
    paid: paidAmount > 0,
    owedAtDue: Math.max(0, -accountBalanceAt(state, account.id, due)),
  };
}

// Текущий цикл карты: тот, в окно которого попадает today.
export function creditCardCurrentCycle(
  state: AppState,
  account: Account,
  today: string
): CardCycle | null {
  const month = monthKeyFromISO(today);
  for (const m of [shiftMonth(month, -1), month, shiftMonth(month, 1)]) {
    const c = creditCardCycleForMonth(state, account, m);
    if (c && today > c.from && today <= c.to) return c;
  }
  return null;
}

// Нужно ли платить по циклу. До срока — если сейчас есть долг. После срока —
// если долг был на дату срока и ещё не погашен: иначе «просрочено» появлялось
// бы от покупок, сделанных уже после срока.
export function creditCardCycleNeedsPayment(
  state: AppState,
  cycle: CardCycle,
  accountId: string,
  today: string
): boolean {
  if (cycle.paid) return false;
  const debt = creditCardDebt(state, accountId);
  if (debt <= 0) return false;
  return cycle.due >= today || cycle.owedAtDue > 0;
}

export function creditCardDebt(state: AppState, accountId: string): number {
  const acc = state.accounts.find((a) => a.id === accountId);
  if (!acc || acc.kind !== "credit_card") return 0;
  return Math.max(0, -currentBalance(state, accountId));
}

export function creditCardLimit(account: Account): number {
  return account.kind === "credit_card" ? Math.max(0, account.creditLimit ?? 0) : 0;
}

// Доступно по карте = лимит − долг + переплата. Переплата (положительный баланс
// кредитки: внесли больше долга, пришёл возврат) — свои деньги на карте, их
// тоже можно тратить. Раньше она нигде не учитывалась и просто исчезала.
export function creditCardAvailable(state: AppState, accountId: string): number {
  const acc = state.accounts.find((a) => a.id === accountId);
  if (!acc || acc.kind !== "credit_card") return 0;
  return round2(creditCardLimit(acc) + currentBalance(state, accountId));
}

// Переплата по кредитке: положительный баланс карты, деньги владельца.
export function creditCardOverpay(state: AppState, accountId: string): number {
  const acc = state.accounts.find((a) => a.id === accountId);
  if (!acc || acc.kind !== "credit_card") return 0;
  return Math.max(0, currentBalance(state, accountId));
}

export function creditCardDebtTotal(state: AppState): number {
  return state.accounts
    .filter((a) => a.kind === "credit_card")
    .reduce((sum, a) => sum + creditCardDebt(state, a.id), 0);
}

export type PaymentCalendarKind =
  | "recurring"
  | "subscription"
  | "credit"
  | "debt"
  | "credit_card";

export interface PaymentCalendarItem {
  key: string;
  date: string;
  title: string;
  amount: number;
  kind: PaymentCalendarKind;
  paid?: boolean;
  manualAmount?: boolean;
  // неоплаченное из прошлых месяцев, перенесённое в текущий
  carried?: boolean;
}

function plannedDateInMonth(dayOfMonth: number, month: string): string {
  const day = Math.min(
    Math.max(1, dayOfMonth || 1),
    lastDayOfMonth(month)
  );
  return `${month}-${pad2(day)}`;
}

export function paymentCalendar(
  state: AppState,
  month: string,
  today: string
): PaymentCalendarItem[] {
  const items: PaymentCalendarItem[] = [];
  const liveOperationIds = new Set(
    state.operations.filter((o) => !o.deleted).map((o) => o.id)
  );

  for (const r of state.recurring ?? []) {
    if (r.deleted || r.active === false || !r.startMonth || r.startMonth > month) {
      continue;
    }
    const date = plannedDateInMonth(r.dayOfMonth, month);
    const paid = liveOperationIds.has(subscriptionOpId(r.id, month));
    if (r.kind === "subscription") {
      items.push({
        key: `sub-${r.id}`,
        date,
        title: `Подписка «${r.title || r.category}»`,
        amount: r.amount,
        kind: "subscription",
        paid,
      });
    } else if (r.type === "expense_personal" || r.type === "expense_work") {
      items.push({
        key: `rec-${r.id}`,
        date,
        title: r.title || r.category,
        amount: r.amount,
        kind: "recurring",
        paid,
      });
    }
  }

  // В текущем месяце показываем и неоплаченное из прошлых: платёж по кредиту от
  // 29-го, долг со сроком 30-го. Раньше месяц начинался «с чистого листа», и
  // итог «к оплате» в октябре был на треть меньше реального.
  const isCurrentMonth = monthKeyFromISO(today) === month;

  for (const c of activeCredits(state)) {
    const scheduledDates =
      c.count > 0 ? c.paymentDates.slice(0, c.count) : c.paymentDates;
    // в копейках, как в creditInstallments, чтобы календарь и карточка кредита
    // не расходились из-за хвостов float
    const paidK = c.payments.reduce((sum, p) => sum + Math.round(p.amount * 100), 0);
    const payK = Math.round(c.payment * 100);
    for (const [index, date] of scheduledDates.entries()) {
      if (payK <= 0) continue;
      const dateMonth = monthKeyFromISO(date);
      const carried = isCurrentMonth && dateMonth < month;
      if (dateMonth !== month && !carried) continue;
      const paidTowardThisK = Math.min(payK, Math.max(0, paidK - payK * index));
      const remaining = (payK - paidTowardThisK) / 100;
      if (carried && remaining <= 0) continue; // прошлые оплаченные не тащим
      items.push({
        key: `credit-${c.id}-${index}`,
        date,
        title: `Платёж по «${c.name}»`,
        amount: remaining > 0 ? remaining : c.payment,
        kind: "credit",
        paid: remaining <= 0,
        ...(carried ? { carried: true } : {}),
      });
    }
  }

  for (const d of state.debts ?? []) {
    if (d.deleted || d.direction !== "i_owe" || !d.dueDate || isDebtSettled(d)) {
      continue;
    }
    const dueMonth = monthKeyFromISO(d.dueDate);
    const carried = isCurrentMonth && dueMonth < month;
    if (dueMonth !== month && !carried) continue;
    items.push({
      key: `debt-${d.id}`,
      date: d.dueDate,
      title: `Долг «${d.person || "без имени"}»`,
      amount: debtOutstanding(d),
      kind: "debt",
      ...(carried ? { carried: true } : {}),
    });
  }

  // Подписки: неоплаченный экземпляр прошлого месяца (ровно один шаг назад,
  // как в напоминаниях subscriptionsDue).
  if (isCurrentMonth) {
    const prev = shiftMonth(month, -1);
    for (const r of state.recurring ?? []) {
      if (r.deleted || r.active === false || r.kind !== "subscription") continue;
      if (!r.startMonth || r.startMonth > prev) continue;
      if (liveOperationIds.has(subscriptionOpId(r.id, prev))) continue;
      items.push({
        key: `sub-${r.id}-${prev}`,
        date: plannedDateInMonth(r.dayOfMonth, prev),
        title: `Подписка «${r.title || r.category}»`,
        amount: r.amount,
        kind: "subscription",
        carried: true,
      });
    }
  }

  for (const a of state.accounts) {
    if (a.kind !== "credit_card") continue;
    const cycle = creditCardCycleForMonth(state, a, month);
    if (!cycle) continue;
    if (cycle.paid) {
      // оплаченный срок показываем с внесённой суммой
      items.push({
        key: `card-${a.id}`,
        date: cycle.due,
        title: `Оплата кредитки «${a.name}»`,
        amount: cycle.paidAmount,
        kind: "credit_card",
        paid: true,
      });
      continue;
    }
    // неоплаченный срок висит, пока его окно не сменилось следующим сроком
    if (cycle.to < today) continue;
    if (!creditCardCycleNeedsPayment(state, cycle, a.id, today)) continue;
    const debt = creditCardDebt(state, a.id);
    items.push({
      key: `card-${a.id}`,
      date: cycle.due,
      title: `Оплата кредитки «${a.name}»`,
      amount: debt,
      kind: "credit_card",
      manualAmount: true,
    });
  }

  return items.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (Boolean(a.paid) !== Boolean(b.paid)) return a.paid ? 1 : -1;
    return a.title.localeCompare(b.title, "ru");
  });
}

// Предстоящие в текущем месяце списания: будущие регулярные операции этого
// месяца (ещё не созданные) и платёж по кредиту, если его срок в этом месяце.
export interface Upcoming {
  key: string;
  date: string;
  title: string;
  amount: number;
  sign: 1 | -1; // влияние на баланс: +доход / −расход
  kind: "recurring" | "credit";
}

export function upcomingThisMonth(
  state: AppState,
  currentMonth: string,
  today: string
): Upcoming[] {
  const existing = new Set(state.operations.map((o) => o.id));
  const res: Upcoming[] = [];

  for (const r of state.recurring ?? []) {
    if (r.deleted || r.active === false || !r.category) continue;
    if (r.kind === "subscription") continue; // подписки — отдельный блок
    if (r.startMonth > currentMonth) continue;
    const day = Math.min(
      Math.max(1, r.dayOfMonth || 1),
      lastDayOfMonth(currentMonth)
    );
    const date = `${currentMonth}-${pad2(day)}`;
    if (date <= today) continue; // уже наступила/создана
    if (existing.has(`rec-${r.id}-${currentMonth}`)) continue;
    res.push({
      key: `r-${r.id}`,
      date,
      title: r.title || r.category,
      amount: r.amount,
      sign: r.type === "income" ? 1 : -1,
      kind: "recurring",
    });
  }

  for (const c of activeCredits(state)) {
    const v = creditView(c);
    if (!v.nextPaymentDate) continue;
    if (monthKeyFromISO(v.nextPaymentDate) !== currentMonth) continue;
    if (v.nextPaymentDate < today) continue; // просрочка — это в напоминаниях
    res.push({
      key: `c-${c.id}`,
      date: v.nextPaymentDate,
      title: `Платёж по «${c.name}»`,
      amount: v.nextPaymentAmount,
      sign: -1,
      kind: "credit",
    });
  }

  return res.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// ===== Подписки =====

// id операции-оплаты подписки за месяц (детерминированный, как у регулярных)
export function subscriptionOpId(ruleId: string, month: string): string {
  return `rec-${ruleId}-${month}`;
}

// Активные подписки (включённые)
export function subscriptionRules(state: AppState): RecurringRule[] {
  return (state.recurring ?? []).filter(
    (r) => !r.deleted && r.kind === "subscription"
  );
}
export function activeSubscriptions(state: AppState): RecurringRule[] {
  return subscriptionRules(state).filter((r) => r.active !== false);
}

// Сумма подписок в месяц и в год (по включённым)
export function subscriptionsMonthlyTotal(state: AppState): number {
  return activeSubscriptions(state).reduce((s, r) => s + r.amount, 0);
}

// Оплачена ли подписка в этом месяце (есть операция с детерминированным id)
export function isSubscriptionPaid(
  state: AppState,
  ruleId: string,
  month: string
): boolean {
  const id = subscriptionOpId(ruleId, month);
  return state.operations.some((o) => o.id === id && !o.deleted);
}

// Фактически потрачено на подписки за месяц (по операциям с recurringId подписок)
export function subscriptionSpent(state: AppState, month: string): number {
  const ids = new Set(subscriptionRules(state).map((r) => r.id));
  return state.operations
    .filter(
      (o) =>
        !o.deleted &&
        o.recurringId &&
        ids.has(o.recurringId) &&
        monthKeyFromISO(o.date) === month
    )
    .reduce((s, o) => s + o.amount, 0);
}

export interface SubscriptionStatus {
  rule: RecurringRule;
  date: string; // запланированная дата в этом месяце
  paid: boolean;
  due: boolean; // дата наступила и не оплачено
  upcoming: boolean; // ещё впереди в этом месяце
}

export function subscriptionStatuses(
  state: AppState,
  month: string,
  today: string
): SubscriptionStatus[] {
  return activeSubscriptions(state).map((r) => {
    const day = Math.min(Math.max(1, r.dayOfMonth || 1), lastDayOfMonth(month));
    const date = `${month}-${pad2(day)}`;
    const paid = isSubscriptionPaid(state, r.id, month);
    return {
      rule: r,
      date,
      paid,
      due: !paid && date <= today,
      upcoming: !paid && date > today,
    };
  });
}

// Ближайшие НЕоплаченные экземпляры подписок, для напоминаний на сводке.
//
// Чем отличается от subscriptionStatuses: тот отвечает про один заданный месяц
// и для экрана «Подписки» это верно. Для напоминания это оказалось ловушкой.
// У подписки хранится только число месяца, а дата собирается как месяц + число.
// Пока перебирался лишь текущий месяц, подписка первых чисел не могла попасть в
// окно предупреждения ВООБЩЕ: 31 августа приложение умело рассуждать только про
// августовский экземпляр, уже оплаченный, а сентябрьский не создавался нигде.
// «Квартира» 1-го числа становилась видна ровно 1-го числа, то есть в день
// списания, и это 22 000 рублей. Долги, кредиты и кредитки этим не болели, у
// них дата хранится настоящая, поэтому границу месяца они переходили спокойно.
// Найдено 31.08.2026 на живых данных.
//
// Просроченное отдаётся ВСЕГДА, независимо от окна, но в пределах взгляда
// назад на ОДИН месяц (см. перебор ниже). Иначе забытая подписка молча пропала
// бы с глаз, и тишина означала бы сразу и «всё оплачено», и «мы прозевали», а
// это разные новости.
//
// До 02.09.2026 здесь было написано просто «ВСЕГДА», а назад код не смотрел
// вовсе, и пропущенный платёж прошлого месяца исчезал навсегда. Обещание в
// комментарии разошлось с поведением, и заметила это только самопроверка.
export interface SubscriptionDue {
  rule: RecurringRule;
  date: string;   // дата этого экземпляра
  month: string;  // месяц экземпляра, он же ключ операции rec-<rule>-<month>
  overdue: boolean;
}

export function subscriptionsDue(
  state: AppState,
  today: string,
  horizonDays: number
): SubscriptionDue[] {
  const thisMonth = monthKeyFromISO(today);
  const out: SubscriptionDue[] = [];
  for (const r of activeSubscriptions(state)) {
    // Текущий месяц и следующий. Дальше заглядывать незачем: окно меньше месяца,
    // а два экземпляра одного правила разом попадают в него только на стыке.
    // Прошлый месяц, текущий и следующий. Назад ровно ОДИН шаг, и вот почему.
    // Без него пропущенный платёж прошлого месяца исчезал навсегда: свежий
    // месяц оплачен, прошлый нет, и сводка молчала. Комментарий выше при этом
    // обещал, что просроченное отдаётся ВСЕГДА, то есть обещание и поведение
    // разошлись. Найдено самопроверкой 02.09.2026, на живых данных нашлись две
    // подписки, не оплаченные с июня.
    // Дальше одного шага не идём намеренно: подписка, которую перестали
    // отмечать полгода назад, это не просрочка, а забытое правило, и его надо
    // выключить, а не показывать шестью строками подряд.
    for (const month of [shiftMonth(thisMonth, -1), thisMonth, shiftMonth(thisMonth, 1)]) {
      if (r.startMonth && r.startMonth > month) continue; // ещё не началась
      if (isSubscriptionPaid(state, r.id, month)) continue;
      const day = Math.min(Math.max(1, r.dayOfMonth || 1), lastDayOfMonth(month));
      const date = `${month}-${pad2(day)}`;
      const overdue = date <= today;
      if (!overdue && daysBetweenISO(today, date) > horizonDays) continue;
      out.push({ rule: r, date, month, overdue });
    }
  }
  return out;
}

// ===== Производные вычисления (селекторы) =====

// Все движения денег по счёту с датами и ключами (для сверки).
export interface DatedDelta {
  key: string;
  date: string;
  delta: number;
  // когда запись создана/изменена (мс), если известно
  at?: number;
}

// Момент операции по времени из выписки. Банк печатает московское время
export function bankMoment(o: Operation): number | undefined {
  if (!o.time) return undefined;
  const at = Date.parse(`${o.date}T${o.time}:00+03:00`);
  return Number.isNaN(at) ? undefined : at;
}

export function accountDeltas(state: AppState, accountId: string): DatedDelta[] {
  const out: DatedDelta[] = [];
  const push = (key: string, date: string, delta: number, at?: number) => {
    if (delta) out.push({ key, date, delta, at });
  };
  for (const o of state.operations) {
    // у записи из выписки известно время в банке, оно точнее момента ввода
    if (!o.deleted) push(`op:${o.id}`, o.date, operationAccountDelta(o, accountId), bankMoment(o) ?? o.updatedAt);
  }
  for (const t of state.transfers ?? []) {
    if (!t.deleted) push(`tr:${t.id}`, t.date, transferAccountDelta(t, accountId), t.updatedAt);
  }
  // у платежей по долгам и кредитам своей метки нет — берём метку родителя
  for (const d of state.debts ?? []) {
    if (d.deleted) continue;
    const sign = d.direction === "owed_to_me" ? -1 : 1;
    if (d.accountId === accountId) push(`debt:${d.id}`, d.date, sign * d.amount, d.updatedAt);
    for (const p of d.payments) {
      if (p.accountId === accountId) {
        push(`debtpay:${d.id}:${p.id}`, p.date, -sign * p.amount, d.updatedAt);
      }
    }
  }
  for (const c of state.credits ?? []) {
    if (c.deleted) continue;
    if (c.receivedAffectsBalance && (c.receivedAccountId || c.accountId) === accountId) {
      push(`credit:${c.id}`, c.receivedDate, c.received, c.updatedAt);
    }
    for (const p of c.payments) {
      if (p.accountId === accountId) {
        push(`creditpay:${c.id}:${p.id}`, p.date, -p.amount, c.updatedAt);
      }
    }
  }
  return out;
}

// Действующая сверка счёта. Если старая версия приложения с тех пор поменяла
// baseBalance (ввела остаток или влила в счёт другой), сверка устарела.
export function activeReconciliation(acc: Account): Reconciliation | undefined {
  const r = acc.reconciled;
  if (!r) return undefined;
  if (r.base !== undefined && Math.abs(acc.baseBalance - r.base) > 0.005) return undefined;
  return r;
}

// Учтена ли запись в остатке сверки: датирована раньше, или в тот же день и
// существовала в момент сверки — была в списке на сверяющем устройстве или
// создана раньше сверки, но доехала до устройства позже (с другого телефона,
// сгенерированная регулярная операция с меткой 0).
function coveredByReconciliation(d: DatedDelta, r: Reconciliation): boolean {
  if (d.date < r.date) return true;
  if (d.date > r.date) return false;
  return r.dayKeys.includes(d.key) || (d.at !== undefined && d.at <= r.at);
}

export function currentBalance(state: AppState, accountId: string): number {
  const acc = state.accounts.find((a) => a.id === accountId);
  if (!acc) return 0;
  const deltas = accountDeltas(state, accountId);
  const r = activeReconciliation(acc);
  // Округляем до копеек: иначе 3 × 149,90 и оплата 449,70 оставляли «долг»
  // 5,7e-14, и напоминание «оплатить кредитку · долг 0 ₽» висело вечно.
  if (r) {
    // После сверки: её остаток плюс только то, что в нём ещё не учтено.
    let sum = r.balance;
    for (const d of deltas) if (!coveredByReconciliation(d, r)) sum += d.delta;
    return round2(sum);
  }
  return round2(acc.baseBalance + deltas.reduce((s, d) => s + d.delta, 0));
}

// Сколько денег сошлось при последней сверке только потому, что владелец вписал другую
// цифру. Минус значит, что ушло без записи, плюс, что появилось. Всё, что с тех пор
// внесли за дни после прошлой сверки, разницу объясняет. Правки ещё более ранней истории
// сюда не попадают: прошлая сверка их уже закрыла
export function reconcileGap(state: AppState, accountId: string): { amount: number; date: string } | null {
  const acc = state.accounts.find((a) => a.id === accountId);
  const r = acc && activeReconciliation(acc);
  if (!r?.prev) return null;
  const { prev } = r;
  const since = accountDeltas(state, accountId).reduce((s, d) => s + (d.date > prev.date && coveredByReconciliation(d, r) ? d.delta : 0), 0);
  return { amount: round2(r.balance - prev.balance - since), date: r.date };
}

// Сверяли давно или впервые, тогда смотрим на три месяца
const GAP_DAYS = 92;

// Сверка наличных, сделанная прошлой версией, начала не помнит. Восстанавливаем его по
// записям, которые тогда уже были. Правка одинаковая на всех устройствах
export function withReconcileStart(state: AppState): AppState {
  const cash = state.accounts.find((a) => a.id === "cash" || a.name.trim().toLowerCase() === "наличные");
  const r = cash && activeReconciliation(cash);
  if (!cash || !r || r.prev || r.adjustment === undefined) return state;
  const date = addDaysISO(r.date, -GAP_DAYS);
  const then = accountDeltas(state, cash.id).reduce(
    (s, d) => s + (d.date > date && coveredByReconciliation(d, r) && (d.at === undefined || d.at <= r.at) ? d.delta : 0),
    0
  );
  const prev = { date, balance: round2(r.balance - r.adjustment - then) };
  return {
    ...state,
    accounts: state.accounts.map((a) => (a.id === cash.id ? { ...a, reconciled: { ...r, prev }, updatedAt: (a.updatedAt ?? 0) + 1 } : a)),
  };
}

// Какие счета пора сверить с банком: давно не сверяли (по умолчанию 14 дней)
// или не сверяли вовсе, а по счёту есть движение или остаток. Пустые
// неиспользуемые счета не тревожат.
export const RECONCILE_EVERY_DAYS = 14;

export interface ReconcileDue {
  account: Account;
  lastDate: string | null; // дата последней действующей сверки
  days: number | null; // сколько дней прошло (null — не сверялся)
}

export function accountsNeedingReconciliation(
  state: AppState,
  today: string,
  everyDays: number = RECONCILE_EVERY_DAYS
): ReconcileDue[] {
  const out: ReconcileDue[] = [];
  for (const a of state.accounts) {
    const r = activeReconciliation(a);
    if (r) {
      const days = daysBetweenISO(r.date, today);
      if (days >= everyDays) out.push({ account: a, lastDate: r.date, days });
      continue;
    }
    const used =
      accountDeltas(state, a.id).length > 0 || Math.abs(currentBalance(state, a.id)) >= 0.005;
    if (used) out.push({ account: a, lastDate: null, days: null });
  }
  return out;
}

// Сверка с банком: «сегодня на счёте ровно value». Возвращает поля счёта.
// baseBalance тоже пересчитывается — по нему считают версии приложения,
// которые о сверке не знают.
export function reconcileAccount(
  state: AppState,
  accountId: string,
  value: number,
  today: string,
  now: number
): Pick<Account, "baseBalance" | "reconciled"> {
  const deltas = accountDeltas(state, accountId);
  // Остаток в банке — на сегодня: записи с будущей датой в нём ещё не учтены.
  const upToToday = deltas.filter((d) => d.date <= today).reduce((s, d) => s + d.delta, 0);
  const balance = round2(value);
  const base = round2(balance - upToToday);
  const expected = accountBalanceAt(state, accountId, today);
  // второй раз за день вписали другую цифру: начало прежнее, иначе разница потерялась бы
  const acc = state.accounts.find((a) => a.id === accountId);
  const last = acc && activeReconciliation(acc);
  const from = last && last.date < today ? last.date : addDaysISO(today, -GAP_DAYS);
  const since = deltas.reduce((s, d) => s + (d.date > from && d.date <= today ? d.delta : 0), 0);
  const prev = (last?.date === today && last.prev) || { date: from, balance: round2(expected - since) };
  return {
    baseBalance: base,
    reconciled: {
      date: today,
      balance,
      at: now,
      dayKeys: deltas.filter((d) => d.date === today).map((d) => d.key),
      adjustment: round2(balance - expected),
      prev,
      base,
    },
  };
}

// Счёт без сверки, с тем же текущим остатком (нужно, например, при слиянии
// двух счетов: записи переезжают на другой счёт со своими датами).
export function accountWithoutReconciliation(state: AppState, account: Account): Account {
  if (!account.reconciled) return account;
  if (!activeReconciliation(account)) {
    // устаревшая сверка ни на что не влияет — просто убираем её
    const { reconciled: _stale, ...plain } = account;
    return plain;
  }
  const all = accountDeltas(state, account.id).reduce((s, d) => s + d.delta, 0);
  const { reconciled: _drop, ...rest } = account;
  return { ...rest, baseBalance: round2(currentBalance(state, account.id) - all) };
}

// На руках = собственные деньги: обычные счета плюс переплата на кредитках.
// Долг и лимит кредиток не включаем: это обязательства и доступный кредит,
// а не деньги, которыми пользователь уже владеет.
export function totalOnHand(state: AppState): number {
  return round2(
    state.accounts.reduce(
      (sum, a) =>
        sum +
        (a.kind === "credit_card"
          ? creditCardOverpay(state, a.id)
          : currentBalance(state, a.id)),
      0
    )
  );
}

export interface MonthSummary {
  income: number;
  expense: number;
  diff: number;
}

// Доход / расход за месяц (кредиты и займы НЕ входят)
export function monthSummary(state: AppState, mKey: string): MonthSummary {
  let income = 0;
  let expense = 0;
  for (const op of state.operations) {
    if (op.deleted) continue;
    if (monthKeyFromISO(op.date) !== mKey) continue;
    if (op.type === "income") income += op.amount;
    else if (op.type === "expense_personal" || op.type === "expense_work")
      expense += op.amount;
  }
  return { income, expense, diff: income - expense };
}

export interface AccountFlow {
  income: number; // пришло на счёт за месяц
  expense: number; // ушло со счёта за месяц
  net: number;
}

// Обороты по счёту за месяц (по операциям)
export function accountMonthFlow(
  state: AppState,
  accountId: string,
  mKey: string
): AccountFlow {
  let income = 0;
  let expense = 0;
  for (const o of state.operations) {
    if (o.deleted) continue;
    if (monthKeyFromISO(o.date) !== mKey) continue;
    const d = operationAccountDelta(o, accountId);
    if (d > 0) income += d;
    else if (d < 0) expense += -d;
  }
  for (const t of state.transfers ?? []) {
    if (t.deleted) continue;
    if (monthKeyFromISO(t.date) !== mKey) continue;
    const d = transferAccountDelta(t, accountId);
    if (d >= 0) income += d;
    else expense += -d;
  }
  // Долги и кредиты тоже двигают деньги по счёту. Без них обороты и
  // спарклайн расходились с реальным изменением баланса.
  const add = (date: string, d: number) => {
    if (!d || monthKeyFromISO(date) !== mKey) return;
    if (d > 0) income += d;
    else expense += -d;
  };
  for (const debt of state.debts ?? []) {
    if (debt.deleted) continue;
    const sign = debt.direction === "owed_to_me" ? -1 : 1;
    if (debt.accountId === accountId) add(debt.date, sign * debt.amount);
    for (const p of debt.payments) {
      if (p.accountId === accountId) add(p.date, -sign * p.amount);
    }
  }
  for (const c of state.credits ?? []) {
    if (c.deleted) continue;
    if (
      c.receivedAffectsBalance &&
      (c.receivedAccountId || c.accountId) === accountId
    ) {
      add(c.receivedDate, c.received);
    }
    for (const p of c.payments) {
      if (p.accountId === accountId) add(p.date, -p.amount);
    }
  }
  return {
    income: round2(income),
    expense: round2(expense),
    net: round2(income - expense),
  };
}

// Расход по конкретной категории за месяц, без подписок и аренды. По нему считается
// лимит: обязательные платежи стоят в плане отдельно («Каждый месяц»), иначе аренда
// съедала бы лимит «Остального» в первый же день
export function categoryExpense(
  state: AppState,
  category: string,
  month: string
): number {
  let sum = 0;
  for (const o of state.operations) {
    if (o.deleted || o.recurringId) continue;
    if (o.type !== "expense_personal" && o.type !== "expense_work") continue;
    if (o.category !== category) continue;
    if (monthKeyFromISO(o.date) !== month) continue;
    sum += o.amount;
  }
  return sum;
}

// Нормализация заметки для группировки: регистр, ё→е, лишние пробелы.
export function noteKey(note: string): string {
  return note.trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
}

export interface NoteStat {
  label: string; // самое частое написание
  total: number;
  count: number;
}

// Внутренний группировщик расходов по заметке
function groupExpensesByNote(
  ops: Operation[],
  includeEmpty: boolean
): NoteStat[] {
  const groups = new Map<
    string,
    { total: number; count: number; labels: Map<string, number> }
  >();
  for (const o of ops) {
    const note = (o.note || "").trim();
    if (!note && !includeEmpty) continue;
    const key = note ? noteKey(note) : "";
    const display = note || "(без заметки)";
    const g =
      groups.get(key) ?? { total: 0, count: 0, labels: new Map<string, number>() };
    g.total += o.amount;
    g.count += 1;
    g.labels.set(display, (g.labels.get(display) ?? 0) + 1);
    groups.set(key, g);
  }
  return [...groups.values()]
    .map((g) => {
      let label = "";
      let max = -1;
      for (const [l, c] of g.labels) if (c > max) { max = c; label = l; }
      return { label, total: g.total, count: g.count };
    })
    .sort((a, b) => b.total - a.total);
}

// Топ «мест» (по заметкам) за месяц среди личных и рабочих расходов
export function notesBreakdown(state: AppState, month: string): NoteStat[] {
  const ops = state.operations.filter(
    (o) =>
      !o.deleted &&
      (o.type === "expense_personal" || o.type === "expense_work") &&
      monthKeyFromISO(o.date) === month
  );
  return groupExpensesByNote(ops, false);
}

// Разбивка расходов внутри одной категории по заметкам (с «без заметки»)
export function categoryNotesBreakdown(
  state: AppState,
  category: string,
  month: string
): NoteStat[] {
  const ops = state.operations.filter(
    (o) =>
      !o.deleted &&
      (o.type === "expense_personal" || o.type === "expense_work") &&
      o.category === category &&
      monthKeyFromISO(o.date) === month
  );
  return groupExpensesByNote(ops, true);
}

// Бюджет категории за месяц с учётом переноса остатка за один месяц.
export interface CategoryBudget {
  base: number; // базовый лимит
  carry: number; // перенос с прошлого месяца (+остаток / −перерасход)
  effective: number; // доступно в этом месяце = base + carry
  spent: number; // потрачено в этом месяце
  remaining: number; // осталось = effective − spent
  rollover: boolean; // перенос включён для этой категории
}
export function categoryBudget(
  state: AppState,
  category: string,
  month: string
): CategoryBudget {
  const base = state.budgets?.[category] ?? 0;
  const spent = categoryExpense(state, category, month);
  const rollover = !!state.budgetRollover && base > 0;
  const carry = rollover
    ? base - categoryExpense(state, category, shiftMonth(month, -1))
    : 0;
  const effective = base + carry;
  return { base, carry, effective, spent, remaining: effective - spent, rollover };
}

// Темп расходов за месяц: средний в день и прогноз на конец месяца (run-rate).
// Накопленные траты месяца по дням, для линии трат на «Сводке» (как линия
// Monthly spending в Copilot). Значение дня d это расходы, личные и рабочие,
// как в monthSummary, с 1-го по d-е число. У текущего месяца дни после сегодня
// null, линия обрывается на сегодня. У будущего месяца данных нет совсем.
export function cumulativeSpending(
  state: AppState,
  month: string,
  today: string
): (number | null)[] {
  const days = lastDayOfMonth(month);
  const perDay = new Array<number>(days).fill(0);
  for (const o of state.operations) {
    if (o.deleted) continue;
    if (o.type !== "expense_personal" && o.type !== "expense_work") continue;
    if (monthKeyFromISO(o.date) !== month) continue;
    const d = Number(o.date.slice(8, 10));
    if (d >= 1 && d <= days) perDay[d - 1] += o.amount;
  }
  const todayMonth = monthKeyFromISO(today);
  const lastDay =
    month === todayMonth ? Math.min(days, Number(today.slice(8, 10))) : month < todayMonth ? days : 0;
  let acc = 0;
  return perDay.map((v, i) => {
    acc += v;
    return i < lastDay ? Math.round(acc * 100) / 100 : null;
  });
}

export interface ExpensePace {
  daysElapsed: number;
  daysInMonth: number;
  avgDaily: number;
  projected: number; // прогноз расхода на конец месяца
}
export function expensePace(
  state: AppState,
  month: string,
  today: string
): ExpensePace {
  const daysInMonth = lastDayOfMonth(month);
  const isCurrent = monthKeyFromISO(today) === month;
  const daysElapsed = isCurrent
    ? Math.min(daysInMonth, Number(today.slice(8, 10)))
    : daysInMonth;
  const expense = monthSummary(state, month).expense;
  const avgDaily = expense / Math.max(1, daysElapsed);
  if (!isCurrent) {
    return { daysElapsed, daysInMonth, avgDaily: Math.round(avgDaily), projected: expense };
  }
  // Прогноз = уже потрачено + обычные траты в нынешнем темпе на оставшиеся дни
  // + ещё не оплаченные в этом месяце подписки и регулярные расходы.
  // Регулярные платежи по дням не размазываем: раньше аренда 1-го числа давала
  // прогноз в 30 раз больше (22 000 → 682 000 ₽).
  let variable = 0;
  for (const o of state.operations) {
    if (o.deleted || o.recurringId) continue;
    if (o.type !== "expense_personal" && o.type !== "expense_work") continue;
    if (monthKeyFromISO(o.date) !== month) continue;
    variable += o.amount;
  }
  const liveIds = new Set(state.operations.filter((o) => !o.deleted).map((o) => o.id));
  let fixedAhead = 0;
  for (const r of state.recurring ?? []) {
    if (r.deleted || r.active === false || !r.startMonth || r.startMonth > month) continue;
    if (r.type !== "expense_personal" && r.type !== "expense_work") continue;
    if (liveIds.has(subscriptionOpId(r.id, month))) continue; // уже оплачено/создано
    fixedAhead += r.amount;
  }
  const daysLeft = daysInMonth - daysElapsed;
  const variableDaily = variable / Math.max(1, daysElapsed);
  return {
    daysElapsed,
    daysInMonth,
    avgDaily: Math.round(avgDaily),
    projected: Math.round(expense + variableDaily * daysLeft + fixedAhead),
  };
}

// Динамика чистого оборота по счёту за n месяцев, заканчивая endMonth (старые → новые)
export function accountTrend(
  state: AppState,
  accountId: string,
  endMonth: string,
  n = 6
): { month: string; net: number }[] {
  const res: { month: string; net: number }[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const m = shiftMonth(endMonth, -i);
    res.push({ month: m, net: accountMonthFlow(state, accountId, m).net });
  }
  return res;
}

export interface CreditInfo {
  totalDue: number; // всего к выплате
  overpay: number; // переплата
  paid: number; // выплачено
  remaining: number; // осталось выплатить
  nextPaymentDate: string | null;
  nextPaymentAmount: number;
}

// Активные кредиты (без надгробий)
export function activeCredits(state: AppState): Credit[] {
  return (state.credits ?? []).filter((c) => !c.deleted);
}

export interface CreditView {
  credit: Credit;
  totalDue: number; // payment * count
  paid: number; // сумма внесённых платежей
  remaining: number; // осталось (не уходит в минус)
  overpay: number; // переплата (totalDue − received)
  paidCount: number; // сколько платежей внесено (для «X из N»)
  nextPaymentDate: string | null; // следующая дата по расписанию
  nextPaymentAmount: number;
  isPaidOff: boolean;
}

// Расчёты по одному кредиту
// Сколько целых платежей покрыто внесённой суммой и сколько внесено сверх них.
// Считаем в целых копейках: 10 платежей по 2 916,67 в float дают
// 29166,699999999997, и floor насчитывал 9 — напоминание «просрочено · 0 ₽»
// висело бы вечно на уже оплаченном платеже.
export function creditInstallments(
  c: Credit
): { paid: number; paidCount: number; paidTowardNext: number } {
  // каждый платёж округляем до копеек отдельно — в том же масштабе, что и
  // сумму платежа, иначе 10 × 2 916,666… давали 9 целых платежей
  const paidK = c.payments.reduce((sum, p) => sum + Math.round(p.amount * 100), 0);
  const payK = Math.round(c.payment * 100);
  if (payK <= 0) {
    return { paid: paidK / 100, paidCount: Math.min(c.count, c.payments.length), paidTowardNext: 0 };
  }
  const paidCount = Math.min(c.count, Math.floor(paidK / payK));
  return {
    paid: paidK / 100,
    paidCount,
    paidTowardNext: Math.max(0, paidK - payK * paidCount) / 100,
  };
}

export function creditView(c: Credit): CreditView {
  const totalDue = c.payment * c.count;
  // «X из N» считаем по сумме (целые платежи), а не по числу записей —
  // иначе частичные платежи ложно отметили бы кредит погашенным.
  const { paid, paidCount, paidTowardNext } = creditInstallments(c);
  const remaining = Math.max(0, round2(totalDue - paid));
  const isPaidOff = remaining <= 0;
  const nextPaymentDate = isPaidOff ? null : c.paymentDates[paidCount] ?? null;
  // Сколько осталось внести по ближайшему платежу: частичная оплата уже
  // уменьшила его. Раньше здесь всегда был полный платёж, и напоминание
  // предлагало переплатить.
  const nextPaymentAmount = isPaidOff
    ? 0
    : c.payment > 0
      ? round2(Math.min(remaining, Math.max(0, c.payment - paidTowardNext)))
      : c.payment;
  return {
    credit: c,
    totalDue,
    paid,
    remaining,
    overpay: totalDue - c.received,
    paidCount,
    nextPaymentDate,
    nextPaymentAmount,
    isPaidOff,
  };
}

export function creditViews(state: AppState): CreditView[] {
  return activeCredits(state).map(creditView);
}

// Кредиты: агрегат по всем активным (для «Сводки» и реальной позиции)
export function creditInfo(state: AppState): CreditInfo {
  let totalDue = 0;
  let paid = 0;
  let overpay = 0;
  // Остаток считаем по каждому кредиту отдельно: переплата одного кредита не
  // должна «гасить» долг по другому.
  let remaining = 0;
  let next: { date: string; amount: number } | null = null;

  for (const v of creditViews(state)) {
    totalDue += v.totalDue;
    paid += v.paid;
    overpay += v.overpay;
    remaining += v.remaining;
    if (v.nextPaymentDate && (!next || v.nextPaymentDate < next.date)) {
      next = { date: v.nextPaymentDate, amount: v.nextPaymentAmount };
    }
  }

  return {
    totalDue,
    overpay,
    paid,
    remaining: round2(remaining),
    nextPaymentDate: next?.date ?? null,
    nextPaymentAmount: next?.amount ?? 0,
  };
}

// ===== Долги =====

// Сколько осталось вернуть по долгу (не уходит в минус)
export function debtOutstanding(d: Debt): number {
  const paid = d.payments.reduce((sum, p) => sum + p.amount, 0);
  return Math.max(0, round2(d.amount - paid));
}

export function debtPaidTotal(d: Debt): number {
  return d.payments.reduce((sum, p) => sum + p.amount, 0);
}

export function isDebtSettled(d: Debt): boolean {
  return debtOutstanding(d) <= 0;
}

export interface DebtsSummary {
  owedToMe: number; // мне должны (остаток)
  iOwe: number; // я должен (остаток)
  net: number; // owedToMe − iOwe
}

export function debtsSummary(state: AppState): DebtsSummary {
  let owedToMe = 0;
  let iOwe = 0;
  for (const d of state.debts ?? []) {
    if (d.deleted) continue;
    const out = debtOutstanding(d);
    if (d.direction === "owed_to_me") owedToMe += out;
    else iOwe += out;
  }
  return { owedToMe, iOwe, net: owedToMe - iOwe };
}

// Реальная позиция = на руках − кредиты − долг по кредиткам
// + что мне вернут − что я должен.
export function realPosition(state: AppState): number {
  const debts = debtsSummary(state);
  return (
    totalOnHand(state) -
    creditInfo(state).remaining -
    creditCardDebtTotal(state) +
    debts.owedToMe -
    debts.iOwe
  );
}
