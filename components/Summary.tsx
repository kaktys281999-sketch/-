"use client";

import { useState } from "react";
import {
  useStore,
  totalOnHand,
  monthSummary,
  creditInfo,
  creditViews,
  realPosition,
  currentBalance,
  debtsSummary,
  debtOutstanding,
  isDebtSettled,
  paymentCalendar,
  accountMonthFlow,
  accountTrend,
  subscriptionsDue,
  subscriptionsMonthlyTotal,
  expensePace,
  notesBreakdown,
  creditCardDebt,
  creditCardCurrentCycle,
  creditCardCycleNeedsPayment,
  accountsNeedingReconciliation,
  creditCardAvailable,
  creditCardOverpay,
} from "@/lib/store";
import type { PaymentCalendarItem } from "@/lib/store";
import {
  formatMoney,
  formatDateLong,
  formatDateShort,
  monthLabel,
  monthKey,
  shiftMonth,
  daysUntil,
  relativeDayLabel,
  todayISO,
  plural,
} from "@/lib/format";
import { accountedUntil } from "@/lib/statement/plan";
import { Card, Money, Sparkline } from "./ui";
import { SpendingBreakdown } from "./SpendingBreakdown";
import { MonthlyTrend } from "./MonthlyTrend";
import { SpendingLine } from "./SpendingLine";
import { accountColor } from "@/lib/accounts";
import { Account } from "@/lib/types";

// После стольких дней без записей «Сводка» предлагает загрузить выписку
const STATEMENT_NUDGE_DAYS = 5;

type ReminderKind = "subscription" | "credit" | "debt" | "credit_card";

type Reminder = {
  key: string;
  days: number;
  iso: string;
  title: string;
  amount: number;
  amountLabel?: string;
  manualAmount?: boolean;
  kind: ReminderKind;
  targetId: string;
  defaultAccountId: string;
  // Чем заполнить поле даты в форме оплаты. Пусто значит сегодня.
  defaultDate?: string;
  // Месяц экземпляра подписки (YYYY-MM). Оплата помечает именно его, какую бы
  // дату платежа ни выбрали в форме.
  month?: string;
  actionLabel: string;
  onOpen?: () => void;
};

export function Summary({
  month,
  onSelectMonth,
  onOpenOperations,
  onOpenDebts,
  onOpenCredits,
  onOpenSubscriptions,
  onOpenSearch,
  onTransferFrom,
  onOpenSettings,
  onOpenStatement,
}: {
  month: string;
  onSelectMonth?: (key: string) => void;
  onOpenOperations?: () => void;
  onOpenDebts?: () => void;
  onOpenCredits?: () => void;
  onOpenSubscriptions?: () => void;
  onOpenSearch?: (query: string) => void;
  onTransferFrom?: (accountId: string) => void;
  onOpenSettings?: () => void;
  onOpenStatement?: () => void;
}) {
  const {
    state,
    sync,
    syncState,
    paySubscription,
    addCreditPayment,
    addDebtPayment,
    addOperation,
  } = useStore();
  const [activeReminder, setActiveReminder] = useState<Reminder | null>(null);
  const onHand = totalOnHand(state);
  const summary = monthSummary(state, month);
  const credit = creditInfo(state);
  const position = realPosition(state);
  const debts = debtsSummary(state);
  const hasDebts = debts.owedToMe > 0 || debts.iOwe > 0;
  const today = todayISO();
  const primary =
    state.primaryAccountId ?? state.accounts[0]?.id ?? "";

  // Единые напоминания с действием: подписки, кредиты, долги
  // в ближайшие 7 дней или просроченные.
  const reminders: Reminder[] = [];
  const defaultPayAccount = (excludeId?: string) => {
    const primaryAcc = state.accounts.find((a) => a.id === primary);
    if (primaryAcc && primaryAcc.id !== excludeId && primaryAcc.kind !== "credit_card") {
      return primaryAcc.id;
    }
    return (
      state.accounts.find((a) => a.id !== excludeId && a.kind !== "credit_card")?.id ??
      state.accounts.find((a) => a.id !== excludeId)?.id ??
      ""
    );
  };

  // Окно и отбор экземпляров живут в subscriptionsDue: подписка хранит только
  // число месяца, поэтому «через неделю» для неё нельзя посчитать, не выйдя за
  // границу текущего месяца. См. комментарий там же.
  for (const s of subscriptionsDue(state, today, 7)) {
    reminders.push({
      // Месяц в ключе обязателен. На стыке месяцев одно правило даёт два
      // экземпляра разом (просроченный и будущий), и без месяца React получил
      // бы два одинаковых ключа.
      key: `s-${s.rule.id}-${s.month}`,
      days: daysUntil(s.date),
      iso: s.date,
      title: `Подписка «${s.rule.title || s.rule.category}»`,
      amount: s.rule.amount,
      kind: "subscription",
      targetId: s.rule.id,
      defaultAccountId: s.rule.accountId,
      // Оплата помечает месяц самого экземпляра (month), а дата в форме — это
      // день, когда деньги реально ушли, по умолчанию сегодня. Раньше месяц
      // брался из даты, поэтому для следующего месяца приходилось подставлять
      // дату экземпляра, а исправленная вручную дата затирала чужой месяц.
      month: s.month,
      actionLabel: "Оплатить",
      onOpen: onOpenSubscriptions,
    });
  }
  for (const v of creditViews(state)) {
    if (!v.nextPaymentDate) continue;
    const days = daysUntil(v.nextPaymentDate);
    if (days > 7) continue;
    const acc = v.credit.accountId || primary;
    reminders.push({
      key: `c-${v.credit.id}`,
      days,
      iso: v.nextPaymentDate,
      title: `Платёж по «${v.credit.name}»`,
      amount: v.nextPaymentAmount,
      kind: "credit",
      targetId: v.credit.id,
      defaultAccountId: acc,
      actionLabel: "Внести",
      onOpen: onOpenCredits,
    });
  }
  for (const d of state.debts ?? []) {
    if (d.deleted || !d.dueDate || isDebtSettled(d)) continue;
    const days = daysUntil(d.dueDate);
    if (days > 7) continue;
    const iOwe = d.direction === "i_owe";
    reminders.push({
      key: `d-${d.id}`,
      days,
      iso: d.dueDate,
      title: iOwe
        ? `Вернуть долг «${d.person || "без имени"}»`
        : `Возврат от «${d.person || "без имени"}»`,
      amount: debtOutstanding(d),
      kind: "debt",
      targetId: d.id,
      defaultAccountId: d.accountId,
      actionLabel: iOwe ? "Погасить" : "Получено",
      onOpen: onOpenDebts,
    });
  }
  // Кредитка: напоминание висит, пока за текущий цикл не внесён хоть один
  // платёж (сумма каждый месяц своя). После срока — как просроченное.
  for (const a of state.accounts) {
    if (a.kind !== "credit_card") continue;
    const cycle = creditCardCurrentCycle(state, a, today);
    if (!cycle || !creditCardCycleNeedsPayment(state, cycle, a.id, today)) continue;
    const amount = creditCardDebt(state, a.id);
    const date = cycle.due;
    const days = daysUntil(date);
    if (days > 7) continue;
    reminders.push({
      key: `cc-${a.id}-${date}`,
      days,
      iso: date,
      title: `Оплата кредитки «${a.name}»`,
      amount,
      amountLabel: `долг ${formatMoney(amount)}`,
      manualAmount: true,
      kind: "credit_card",
      targetId: a.id,
      defaultAccountId: defaultPayAccount(a.id),
      actionLabel: "Оплата",
    });
  }
  reminders.sort((a, b) => a.days - b.days);

  function submitReminderPayment(r: Reminder, amount: number, accountId: string, date: string) {
    if (r.kind === "subscription") {
      paySubscription(r.targetId, { amount, accountId, date, month: r.month });
    } else if (r.kind === "credit") {
      addCreditPayment(r.targetId, { amount, accountId, date });
    } else if (r.kind === "debt") {
      addDebtPayment(r.targetId, { amount, accountId, date });
    } else {
      addOperation({
        date,
        type: "transfer",
        category: "",
        amount,
        accountId,
        toAccountId: r.targetId,
        note: r.title,
      });
    }
    setActiveReminder(null);
  }

  const paymentItems = paymentCalendar(state, month, today);
  const isCurrentMonth = month === monthKey(new Date());

  // Обороты по счетам за выбранный месяц (только со движением)
  const accountFlows = state.accounts
    .map((a) => ({ a, f: accountMonthFlow(state, a.id, month) }))
    .filter((x) => x.f.income > 0 || x.f.expense > 0);
  const regularAccounts = state.accounts.filter((a) => a.kind !== "credit_card");
  // давно не сверенные с банком счета — мягкое напоминание в блоке счетов
  const reconcileDue = accountsNeedingReconciliation(state, today);
  const creditCardAccounts = state.accounts.filter(
    (a) => a.kind === "credit_card"
  );
  // Расширенная статистика месяца
  const savingsRate =
    summary.income > 0 ? Math.round((summary.diff / summary.income) * 100) : 0;
  const incomeExpenseTotal = summary.income + summary.expense;
  const prev = monthSummary(state, shiftMonth(month, -1));
  const incomeDeltaPct =
    prev.income > 0
      ? Math.round(((summary.income - prev.income) / prev.income) * 100)
      : null;
  const expenseDeltaPct =
    prev.expense > 0
      ? Math.round(((summary.expense - prev.expense) / prev.expense) * 100)
      : null;
  const pace = expensePace(state, month, today);
  const subsMonthly = subscriptionsMonthlyTotal(state);
  const topNotes = notesBreakdown(state, month).slice(0, 6);
  const hasData = state.operations.some((o) => !o.deleted);
  // Сколько полных дней без записей. Вчера и сегодня в выписку ещё не попали
  const until = accountedUntil(state);
  const silentDays = until ? -daysUntil(until) - 1 : null;

  return (
    <div className="space-y-4 md:grid md:grid-cols-2 md:items-start md:gap-4 md:space-y-0">
      {/* Без синхронизации данные живут только в этом браузере. Так выглядел
          «не тот адрес»: другое устройство или установленная иконка показывали
          свои, чужие цифры. */}
      {!sync.url.trim() && (
        <div className="rounded-block bg-warn-soft p-4 text-[14px] leading-relaxed text-ink md:col-span-2">
          Синхронизация не настроена, здесь только данные этого устройства.
          Вставьте ссылку хаба с токеном в «Настройки → Синхронизация».
        </div>
      )}
      {sync.url.trim() && syncState.status === "error" && (syncState.failures ?? 1) >= 2 && (
        <div className="rounded-block bg-neg-soft p-4 text-[14px] leading-relaxed text-ink md:col-span-2">
          Не удалось синхронизироваться. {syncState.message}. Изменения сохранены
          на этом устройстве и уйдут в таблицу при следующей удачной попытке.
        </div>
      )}
      {!hasData && (
        <div className="card p-5 text-[14px] leading-relaxed md:col-span-2">
          Привет! Здесь будет ваша сводка. Добавьте первую операцию кнопкой внизу,
          и появятся балансы, статистика и графики.
        </div>
      )}
      {hasData && onOpenStatement && silentDays !== null && silentDays >= STATEMENT_NUDGE_DAYS && (
        <div className="card flex items-center justify-between gap-3 p-4 md:col-span-2">
          <span className="min-w-0">
            <span className="block text-[15px] font-semibold leading-snug">Учёт есть по {formatDateShort(until!)}</span>
            <span className="mt-0.5 block text-[13px] leading-snug text-dim">
              {silentDays} {plural(silentDays, ["день", "дня", "дней"])} без записей закроет одна выписка банка
            </span>
          </span>
          <button type="button" onClick={onOpenStatement} className="btn-primary shrink-0 px-4 text-[15px]">
            Загрузить
          </button>
        </div>
      )}

      {/* Главная карточка, как Monthly spending в Copilot */}
      <SpendingLine state={state} month={month} today={today} onOpen={onOpenOperations} />

      {/* Позиция и деньги на руках парой карточек */}
      <div className="grid grid-cols-2 gap-3 md:col-span-2 md:gap-4">
        <div className="card p-4">
          <div className="text-[13px] text-dim">Реальная позиция</div>
          <div className={`num mt-1.5 text-[22px] leading-tight ${position < 0 ? "text-neg" : ""}`}>
            {formatMoney(position)}
          </div>
          <div className="mt-1 text-[12px] text-dim">с кредитами и долгами</div>
        </div>
        <div className="card p-4">
          <div className="text-[13px] text-dim">На руках</div>
          <div className="num mt-1.5 text-[22px] leading-tight">{formatMoney(onHand)}</div>
          <div className="mt-1 text-[12px] text-dim">на счетах и переплата</div>
        </div>
      </div>

      {/* Напоминания с действием: подписки, кредиты, долги, кредитки. Карточкой
          списком, как Transactions to review в Copilot */}
      {reminders.length > 0 && (
        <div className="space-y-3 md:col-span-2">
          {activeReminder && (
            <ReminderPaymentPanel
              // Ключ обязателен: без него при переходе к другому напоминанию
              // панель сохраняла сумму, счёт и дату от предыдущего.
              key={activeReminder.key}
              reminder={activeReminder}
              accounts={state.accounts}
              onCancel={() => setActiveReminder(null)}
              onSubmit={submitReminderPayment}
            />
          )}
          <div className="card pb-2">
            <CardHeader title="Скоро платить" />
            {reminders.map((r) => {
              const urgent = r.days <= 0;
              const k = REMINDER_KIND[r.kind];
              return (
                <div key={r.key} className="flex items-center gap-3 px-4 py-2.5">
                  <span className="cat-tile h-10 w-10 shrink-0 text-[19px]" style={{ ["--cat" as string]: k.color }}>
                    {k.emoji}
                  </span>
                  <button type="button" onClick={r.onOpen} className="min-w-0 flex-1 text-left">
                    <div className="truncate text-[15px] font-medium">{r.title}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[13px] text-dim">
                      <span className={urgent ? "badge badge-neg-strong" : "font-medium text-warn"}>
                        {relativeDayLabel(r.iso)}
                      </span>
                      <span className="tnum">· {r.amountLabel ?? formatMoney(r.amount)}</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveReminder(r)}
                    className="btn-tint min-h-[36px] shrink-0 px-3.5 text-[14px]"
                  >
                    {r.actionLabel}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Счета */}
      <div className="card pb-2">
        <CardHeader title="Счета" action={onOpenSettings ? { label: "Настроить", onClick: onOpenSettings } : undefined} />
        {regularAccounts.map((a) => (
          <div key={a.id} className="flex items-center justify-between gap-3 px-5 py-2 text-[15px]">
            <span className="flex min-w-0 items-center gap-3">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: accountColor(a.id) }} />
              <span className="block min-w-0 truncate">{a.name}</span>
            </span>
            <span className="flex shrink-0 items-center gap-2">
              <Money value={currentBalance(state, a.id)} className="tnum shrink-0 font-medium" />
              {onTransferFrom && state.accounts.length > 1 && (
                <button
                  type="button"
                  onClick={() => onTransferFrom(a.id)}
                  aria-label={`Перевести с «${a.name}»`}
                  title="Перевести"
                  className="btn-tint !min-h-0 h-8 w-8 text-[14px]"
                >
                  ⇄
                </button>
              )}
            </span>
          </div>
        ))}
        {creditCardAccounts.length > 0 && (
          <div className="mx-5 mt-2 border-t border-line pt-3">
            <div className="label">Кредитки</div>
            <div className="mt-0.5 text-[12px] text-dim">
              траты меняют долг, в «На руках» входит только переплата
            </div>
          </div>
        )}
        {creditCardAccounts.map((a) => {
          const debt = creditCardDebt(state, a.id);
          const overpay = creditCardOverpay(state, a.id);
          const limit = Math.max(0, a.creditLimit ?? 0);
          const cycle = creditCardCurrentCycle(state, a, today);
          const needsPay = cycle ? creditCardCycleNeedsPayment(state, cycle, a.id, today) : false;
          const cycleNote = !cycle
            ? ""
            : cycle.paid
              ? `платёж к ${formatDateShort(cycle.due)} внесён, ${formatMoney(cycle.paidAmount)} ✓`
              : needsPay
                ? cycle.due < today
                  ? `просрочен платёж к ${formatDateShort(cycle.due)}`
                  : `оплатить до ${formatDateShort(cycle.due)}`
                : "";
          const available = creditCardAvailable(state, a.id);
          return (
            <div key={a.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-[15px]">
              <span className="flex min-w-0 items-center gap-3">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: accountColor(a.id) }} />
                <span className="min-w-0">
                  <span className="block truncate">{a.name}</span>
                  <span className="block truncate text-[12px] text-dim">
                    {overpay > 0 ? `переплата ${formatMoney(overpay)}` : `долг ${formatMoney(debt)}`}
                    {limit > 0 ? ` · лимит ${formatMoney(limit)}` : ""}
                  </span>
                  {cycleNote && (
                    <span
                      className={`block truncate text-[12px] font-medium ${
                        cycle?.paid ? "text-pos" : cycle && cycle.due < today ? "text-neg" : "text-warn"
                      }`}
                    >
                      {cycleNote}
                    </span>
                  )}
                </span>
              </span>
              <span className="shrink-0 text-right">
                <span className="label block">{limit > 0 ? "Остаток" : "Баланс"}</span>
                <Money value={limit > 0 ? available : currentBalance(state, a.id)} className="tnum block font-medium" />
              </span>
            </div>
          );
        })}
        {reconcileDue.length > 0 && (
          <div className="mx-3 mb-1 mt-2 flex items-center justify-between gap-3 rounded-card bg-warn-soft px-3 py-3">
            <span className="min-w-0 text-[13px] leading-snug text-ink">
              <span className="block font-semibold">Пора сверить с банком</span>
              <span className="block text-ink-2">
                {reconcileDue
                  .map((d) => (d.days === null ? `${d.account.name} ещё не сверен` : `${d.account.name} ${d.days} дн.`))
                  .join(" · ")}
              </span>
            </span>
            {onOpenSettings && (
              <button type="button" onClick={onOpenSettings} className="btn-tint min-h-[36px] shrink-0 px-3.5 text-[14px]">
                Сверить
              </button>
            )}
          </div>
        )}
      </div>

      {/* Долги */}
      {hasDebts && (
        <div className="card pb-2">
          <CardHeader title="Долги" action={onOpenDebts ? { label: "Все", onClick: onOpenDebts } : undefined} />
          <div className="flex items-center justify-between px-5 py-2 text-[15px]">
            <span className="text-ink-2">Мне должны</span>
            <span className={`tnum font-medium ${debts.owedToMe > 0 ? "text-pos" : ""}`}>
              {formatMoney(debts.owedToMe)}
            </span>
          </div>
          <div className="flex items-center justify-between px-5 py-2 text-[15px]">
            <span className="text-ink-2">Я должен</span>
            <span className={`tnum font-medium ${debts.iOwe > 0 ? "text-neg" : ""}`}>{formatMoney(debts.iOwe)}</span>
          </div>
        </div>
      )}

      {/* Итоги месяца: доход против расхода */}
      <div className="card pb-4 md:col-span-2">
        <CardHeader title={`Итоги, ${monthLabel(month).toLowerCase()}`} />
        <div className="flex items-end justify-between gap-3 px-5">
          <div>
            <div className="text-[13px] text-dim">Разница за месяц</div>
            <div className="num mt-1 text-[30px] leading-none">
              <Money value={summary.diff} colorPositive showPlus />
            </div>
          </div>
          {summary.income > 0 && (
            <div className="text-right">
              <div className="text-[13px] text-dim">Норма сбережений</div>
              <div className={`num mt-1 text-[22px] leading-none ${savingsRate >= 0 ? "text-pos" : "text-neg"}`}>
                {savingsRate < 0 ? `−${-savingsRate}` : savingsRate}%
              </div>
            </div>
          )}
        </div>

        {/* Пропорция доход / расход */}
        {incomeExpenseTotal > 0 && (
          <div className="mx-5 mt-4 flex h-2 gap-0.5 overflow-hidden rounded-full">
            <div className="h-full rounded-full bg-pos-fill" style={{ width: `${(summary.income / incomeExpenseTotal) * 100}%` }} />
            <div className="h-full rounded-full bg-accent" style={{ width: `${(summary.expense / incomeExpenseTotal) * 100}%` }} />
          </div>
        )}
        <div className="mt-2 flex items-center justify-between px-5 text-[13px]">
          <span className="flex items-center gap-1.5">
            <span className="tnum font-medium text-pos">+{formatMoney(summary.income)}</span>
            <DeltaBadge pct={incomeDeltaPct} goodUp />
          </span>
          <span className="flex items-center gap-1.5">
            <DeltaBadge pct={expenseDeltaPct} goodUp={false} />
            <span className="tnum font-medium">−{formatMoney(summary.expense)}</span>
          </span>
        </div>

        {/* Метрики */}
        <div className="mx-3 mt-4 grid grid-cols-3 gap-2 text-center">
          <Metric label="Средний/день" value={formatMoney(pace.avgDaily)} />
          <Metric
            label={isCurrentMonth ? "Прогноз расхода" : "Расход"}
            value={formatMoney(pace.projected)}
            hint={isCurrentMonth ? `${pace.daysElapsed} из ${pace.daysInMonth} дн.` : undefined}
          />
          <Metric label="Подписки/мес" value={formatMoney(subsMonthly)} onClick={onOpenSubscriptions} />
        </div>
      </div>

      <PaymentCalendarSection
        month={month}
        today={today}
        items={paymentItems}
        onOpenDebts={onOpenDebts}
        onOpenCredits={onOpenCredits}
        onOpenSubscriptions={onOpenSubscriptions}
      />

      {/* Расходы по категориям (раскрываются по заметкам) */}
      <div className="md:col-span-2">
        <SpendingBreakdown state={state} month={month} onOpenNote={onOpenSearch} />
      </div>

      {/* Куда уходят деньги — топ мест по заметкам */}
      {topNotes.length > 0 && (
        <div className="card pb-2 md:col-span-2">
          <CardHeader title="Куда уходят деньги" />
          {topNotes.map((n, i) => (
            <button
              key={n.label}
              type="button"
              onClick={() => onOpenSearch?.(n.label)}
              className="flex w-full items-center justify-between gap-3 px-5 py-2.5 text-left text-[15px] active:bg-inset"
            >
              <span className="flex min-w-0 items-center gap-3">
                <span className="w-6 shrink-0 font-mono text-[12px] text-accent-text">{String(i + 1).padStart(2, "0")}</span>
                <span className="truncate">
                  {n.label}
                  <span className="text-[13px] text-dim"> · {n.count}×</span>
                </span>
              </span>
              <span className="shrink-0 font-semibold tabular-nums">{formatMoney(n.total)}</span>
            </button>
          ))}
          <p className="px-5 pb-2 pt-1 text-[12px] text-dim">
            По заметкам к операциям. Нажмите, чтобы увидеть все траты места.
          </p>
        </div>
      )}

      {/* Обороты по счетам за месяц */}
      {accountFlows.length > 0 && (
        <div className="card pb-2">
          <CardHeader title="Обороты по счетам" />
          {accountFlows.map(({ a, f }) => (
            <div key={a.id} className="px-5 py-2.5">
              <div className="flex items-center justify-between gap-3 text-[15px]">
                <span className="flex min-w-0 items-center gap-3">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: accountColor(a.id) }} />
                  <span className="truncate">{a.name}</span>
                </span>
                <span className="flex shrink-0 items-center gap-3 text-[14px] tabular-nums">
                  {f.income > 0 && <span className="text-pos">+{formatMoney(f.income)}</span>}
                  {f.expense > 0 && <span className="text-ink-2">−{formatMoney(f.expense)}</span>}
                </span>
              </div>
              <div className="mt-2">
                <Sparkline values={accountTrend(state, a.id, month, 6).map((p) => p.net)} />
                <div className="mt-1 text-[11px] text-dim">чистый оборот за 6 мес.</div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Кредиты */}
      {credit.totalDue > 0 && (
        <div className="card pb-2">
          <CardHeader title="Кредиты" action={onOpenCredits ? { label: "Все", onClick: onOpenCredits } : undefined} />
          <div className="flex items-center justify-between gap-3 px-5 py-2 text-[15px]">
            <span className="text-ink-2">Ближайший платёж</span>
            <span className="tnum text-right font-medium">
              {credit.nextPaymentDate
                ? `${formatDateShort(credit.nextPaymentDate)} · ${formatMoney(credit.nextPaymentAmount)}`
                : "нет"}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3 px-5 py-2 text-[15px]">
            <span className="text-ink-2">Осталось выплатить</span>
            <span className="tnum font-medium">{formatMoney(credit.remaining)}</span>
          </div>
        </div>
      )}

      {/* Динамика по месяцам */}
      <div className="md:col-span-2">
        <MonthlyTrend state={state} month={month} onSelectMonth={onSelectMonth} />
      </div>
    </div>
  );
}

// Заголовок карточки, как у Copilot: «Transactions to review   View all ›»
function CardHeader({
  title,
  action,
}: {
  title: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-5 pb-2 pt-4">
      <span className="text-[15px] font-semibold">{title}</span>
      {action && (
        <button type="button" onClick={action.onClick} className="text-[15px] font-medium text-dim">
          {action.label} ›
        </button>
      )}
    </div>
  );
}

// Эмодзи и цвет плитки у напоминаний, из палитры категорий Copilot
const REMINDER_KIND: Record<ReminderKind, { emoji: string; color: string }> = {
  subscription: { emoji: "📱", color: "#32AFD1" },
  credit: { emoji: "🏦", color: "#E1B321" },
  debt: { emoji: "🤝", color: "#F57171" },
  credit_card: { emoji: "💳", color: "#00ACFE" },
};

const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

function calendarCells(month: string): Array<number | null> {
  const [year, monthIndex] = month.split("-").map(Number);
  const daysInMonth = new Date(year, monthIndex, 0).getDate();
  const firstWeekday = new Date(year, monthIndex - 1, 1).getDay();
  const mondayOffset = (firstWeekday + 6) % 7;
  const cells: Array<number | null> = [
    ...Array.from({ length: mondayOffset }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

function isoForDay(month: string, day: number): string {
  return `${month}-${String(day).padStart(2, "0")}`;
}

function compactMoney(value: number): string {
  const rounded = Math.round(value);
  const abs = Math.abs(rounded);
  const sign = rounded < 0 ? "-" : "";
  if (abs >= 1000000) return `${sign}${Math.round(abs / 1000000)}м`;
  if (abs >= 1000) return `${sign}${Math.round(abs / 1000)}к`;
  return `${sign}${abs}`;
}

function paymentKindLabel(kind: PaymentCalendarItem["kind"]): string {
  if (kind === "subscription") return "Подписка";
  if (kind === "credit") return "Кредит";
  if (kind === "debt") return "Долг";
  if (kind === "credit_card") return "Кредитка";
  return "Регулярно";
}

// Виды платежей метками категорий Copilot: эмодзи и свой цвет у каждого вида
const PAYMENT_KIND: Record<PaymentCalendarItem["kind"], { emoji: string; color: string }> = {
  subscription: { emoji: "📱", color: "#32AFD1" },
  credit: { emoji: "🏦", color: "#E1B321" },
  debt: { emoji: "🤝", color: "#F57171" },
  credit_card: { emoji: "💳", color: "#00ACFE" },
  recurring: { emoji: "🔁", color: "#8E9BB4" },
};
function paymentKindStyle(kind: PaymentCalendarItem["kind"]) {
  return PAYMENT_KIND[kind] ?? PAYMENT_KIND.recurring;
}

function paymentAmountText(item: PaymentCalendarItem): string {
  return item.manualAmount
    ? `долг ${formatMoney(item.amount)}`
    : formatMoney(item.amount);
}

function paymentStateText(item: PaymentCalendarItem, today: string): string {
  if (item.paid) return "оплачено";
  if (item.date < today) return item.manualAmount ? "просрочено · сумма вручную" : "просрочено";
  if (item.manualAmount) return "сумма вручную";
  return "к оплате";
}

function paymentTooltipTitle(items: PaymentCalendarItem[], today: string): string {
  return items
    .map(
      (item) =>
        `${paymentKindLabel(item.kind)} «${item.title}», ${paymentAmountText(
          item
        )}, ${paymentStateText(item, today)}`
    )
    .join("\n");
}

function PaymentCalendarSection({
  month,
  today,
  items,
  onOpenDebts,
  onOpenCredits,
  onOpenSubscriptions,
}: {
  month: string;
  today: string;
  items: PaymentCalendarItem[];
  onOpenDebts?: () => void;
  onOpenCredits?: () => void;
  onOpenSubscriptions?: () => void;
}) {
  const byDate = new Map<string, PaymentCalendarItem[]>();
  for (const item of items) {
    const list = byDate.get(item.date) ?? [];
    list.push(item);
    byDate.set(item.date, list);
  }

  const totalFixed = items
    .filter((item) => !item.paid && !item.manualAmount)
    .reduce((sum, item) => sum + item.amount, 0);
  const manualCount = items.filter((item) => !item.paid && item.manualAmount).length;
  const unpaidCount = items.filter((item) => !item.paid).length;
  // перенесённое из прошлых месяцев (просрочка) — уже входит в итог выше
  const carriedSum = items
    .filter((item) => item.carried && !item.paid && !item.manualAmount)
    .reduce((sum, item) => sum + item.amount, 0);
  const cells = calendarCells(month);
  const totalRows = Math.ceil(cells.length / 7);

  const openByKind = (kind: PaymentCalendarItem["kind"]) => {
    if (kind === "subscription") return onOpenSubscriptions;
    if (kind === "credit") return onOpenCredits;
    if (kind === "debt") return onOpenDebts;
    return undefined;
  };

  return (
    <div className="md:col-span-2">
      <div className="card overflow-visible">
        <div className="px-5 pt-4 text-[15px] font-semibold">Календарь оплат</div>
        <div className="flex items-start justify-between gap-3 px-5 pb-3 pt-2">
          <div>
            <div className="text-[13px] text-dim">
              {monthLabel(month)} · фиксировано к оплате
            </div>
            <div className="num mt-1 text-[24px] leading-none">
              {totalFixed > 0
                ? formatMoney(totalFixed)
                : manualCount > 0
                  ? "Сумма вручную"
                  : "0 ₽"}
            </div>
            {carriedSum > 0 && (
              <div className="mt-1.5 text-[12px] font-medium text-neg">
                в т.ч. просрочено с прошлых месяцев {formatMoney(carriedSum)}
              </div>
            )}
          </div>
          <div className="max-w-[48%] text-right text-[12px] leading-snug text-dim">
            {unpaidCount > 0
              ? `${unpaidCount} к оплате`
              : "Все оплаты закрыты"}
            {manualCount > 0 && (
              <div className="mt-0.5 font-medium text-warn">
                {manualCount} с ручной суммой
              </div>
            )}
          </div>
        </div>

        <div className="grid grid-cols-7 gap-1 px-3 pb-1 pt-1 text-center">
          {WEEKDAYS.map((day) => (
            <div key={day} className="label py-2 !tracking-[0.08em]">
              {day}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1.5 px-3 pb-3">
          {cells.map((day, index) => {
            if (!day) {
              return (
                <div
                  key={`empty-${index}`}
                  className="min-h-[64px] rounded-control"
                />
              );
            }
            const row = Math.floor(index / 7);
            const col = index % 7;
            const iso = isoForDay(month, day);
            const dayItems = byDate.get(iso) ?? [];
            const unpaid = dayItems.filter((item) => !item.paid);
            const fixedSum = unpaid
              .filter((item) => !item.manualAmount)
              .reduce((sum, item) => sum + item.amount, 0);
            const hasManual = unpaid.some((item) => item.manualAmount);
            const isToday = iso === today;
            const isOverdue = unpaid.some((item) => item.date < today);
            const allPaid = dayItems.length > 0 && unpaid.length === 0;
            const tooltipX =
              col <= 1
                ? "left-0"
                : col >= 5
                  ? "right-0"
                  : "left-1/2 -translate-x-1/2";
            const tooltipY =
              row >= totalRows - 2 ? "bottom-full mb-2" : "top-full mt-2";
            return (
              <div
                key={iso}
                tabIndex={dayItems.length > 0 ? 0 : undefined}
                title={
                  dayItems.length > 0
                    ? paymentTooltipTitle(dayItems, today)
                    : undefined
                }
                aria-label={
                  dayItems.length > 0
                    ? paymentTooltipTitle(dayItems, today)
                    : undefined
                }
                className={`group relative min-h-[64px] rounded-card p-1.5 outline-none focus-visible:ring-[3px] focus-visible:ring-accent-soft ${
                  isOverdue
                    ? "bg-neg-soft"
                    : allPaid
                      ? "bg-pos-soft"
                      : isToday
                        ? "bg-accent-soft"
                        : "bg-inset"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span
                    className={`flex h-5 min-w-5 items-center justify-center rounded-control px-1 text-[12px] font-semibold tabular-nums ${
                      isToday ? "bg-accent text-on-accent" : "text-ink-2"
                    }`}
                  >
                    {day}
                  </span>
                  {dayItems.length > 1 && (
                    <span className="font-mono text-[10px] text-dim">
                      {dayItems.length}
                    </span>
                  )}
                </div>
                {fixedSum > 0 && (
                  <div className={`mt-2 text-[11px] font-bold leading-none tabular-nums ${isOverdue ? "text-neg" : "text-ink"}`}>
                    {compactMoney(fixedSum)}
                  </div>
                )}
                {fixedSum <= 0 && hasManual && (
                  <div className="mt-2 text-[10px] font-semibold leading-none text-warn">
                    вручн.
                  </div>
                )}
                {allPaid && (
                  <div className="mt-2 text-[10px] font-semibold leading-none text-pos">
                    оплач.
                  </div>
                )}
                {dayItems.length > 0 && (
                  <div className="mt-2 flex gap-0.5">
                    {dayItems.slice(0, 4).map((item) => (
                      <span
                        key={item.key}
                        className={`h-1.5 flex-1 rounded-full ${item.paid ? "opacity-35" : ""}`}
                        style={{ backgroundColor: paymentKindStyle(item.kind).color }}
                      />
                    ))}
                  </div>
                )}
                {dayItems.length > 0 && (
                  <div
                    className={`card pointer-events-none absolute ${tooltipX} ${tooltipY} z-30 hidden w-64 p-3 text-left group-hover:block group-focus:block`}
                  >
                    <div className="label mb-2">
                      {formatDateShort(iso)}
                    </div>
                    <div className="space-y-2">
                      {dayItems.map((item) => (
                        <div key={item.key} className="min-w-0">
                          <div className="flex items-start justify-between gap-2">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span
                                className={`mt-1 h-2 w-2 shrink-0 rounded-full ${item.paid ? "opacity-35" : ""}`}
                                style={{ backgroundColor: paymentKindStyle(item.kind).color }}
                              />
                              <span className="min-w-0 text-[13px] font-medium leading-snug">
                                {item.title}
                              </span>
                            </span>
                            <span
                              className={`shrink-0 text-[12px] font-semibold tabular-nums ${
                                item.manualAmount
                                  ? "text-warn"
                                  : item.paid
                                    ? "text-dim"
                                    : "text-ink"
                              }`}
                            >
                              {paymentAmountText(item)}
                            </span>
                          </div>
                          <div className="mt-0.5 pl-3.5 text-[11px] text-dim">
                            {paymentKindLabel(item.kind)} ·{" "}
                            {paymentStateText(item, today)}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {items.length === 0 ? (
          <div className="px-5 py-4 text-center text-[14px] text-dim">
            На этот месяц оплат не запланировано.
          </div>
        ) : (
          <div className="pb-2 pt-1">
            {items.map((item, index) => {
              const opener = openByKind(item.kind);
              const overdue = !item.paid && item.date < today;
              const amountText = paymentAmountText(item);
              const content = (
                <>
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="cat-tag shrink-0"
                        style={{ ["--cat" as string]: paymentKindStyle(item.kind).color }}
                      >
                        {paymentKindStyle(item.kind).emoji} {paymentKindLabel(item.kind)}
                      </span>
                      <span className="truncate text-[15px] font-medium">
                        {item.title}
                      </span>
                    </div>
                    <div className="mt-1 text-[12px] text-dim">
                      {formatDateShort(item.date)}
                      {" · "}
                      {paymentStateText(item, today)}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 text-right text-[15px] font-semibold tabular-nums ${
                      item.paid
                        ? "text-dim"
                        : overdue
                          ? "text-neg"
                          : item.manualAmount
                            ? "text-warn"
                            : ""
                    }`}
                  >
                    {amountText}
                  </span>
                </>
              );
              const className = "flex w-full items-center justify-between gap-3 px-5 py-2.5 text-left";
              return opener ? (
                <button
                  key={item.key}
                  type="button"
                  onClick={opener}
                  className={`${className} active:bg-inset`}
                >
                  {content}
                </button>
              ) : (
                <div key={item.key} className={className}>
                  {content}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function Metric({
  label,
  value,
  hint,
  onClick,
}: {
  label: string;
  value: string;
  hint?: string;
  onClick?: () => void;
}) {
  const inner = (
    <>
      <div className="text-[12px] text-dim">{label}</div>
      <div className="mt-1 font-display text-[16px] font-bold tabular-nums tracking-[-0.01em]">{value}</div>
      {hint && <div className="text-[11px] text-dim">{hint}</div>}
    </>
  );
  return onClick ? (
    <button type="button" onClick={onClick} className="rounded-card bg-inset px-2 py-3 text-center active:opacity-70">
      {inner}
    </button>
  ) : (
    <div className="rounded-card bg-inset px-2 py-3 text-center">{inner}</div>
  );
}

function ReminderPaymentPanel({
  reminder,
  accounts,
  onCancel,
  onSubmit,
}: {
  reminder: Reminder;
  accounts: Account[];
  onCancel: () => void;
  onSubmit: (
    reminder: Reminder,
    amount: number,
    accountId: string,
    date: string
  ) => void;
}) {
  const cardPayment = reminder.kind === "credit_card";
  const regularAccounts = accounts.filter(
    (a) => a.id !== reminder.targetId && a.kind !== "credit_card"
  );
  const accountOptions =
    cardPayment && regularAccounts.length > 0
      ? regularAccounts
      : accounts.filter((a) => a.id !== reminder.targetId);
  const initialAccount = accountOptions.some(
    (a) => a.id === reminder.defaultAccountId
  )
    ? reminder.defaultAccountId
    : accountOptions[0]?.id ?? "";
  const manualAmount = reminder.manualAmount || cardPayment;
  const subtitleAmount = cardPayment
    ? `долг ${formatMoney(reminder.amount)}`
    : reminder.kind === "debt"
      ? `остаток ${formatMoney(reminder.amount)}`
      : reminder.kind === "credit"
        ? `платёж ${formatMoney(reminder.amount)}`
        : `обычно ${formatMoney(reminder.amount)}`;

  const exactAmount = String(Math.round(reminder.amount * 100) / 100);
  const [amountText, setAmountText] = useState(manualAmount ? "" : exactAmount);
  const [accountId, setAccountId] = useState(initialAccount);
  const [date, setDate] = useState(reminder.defaultDate ?? todayISO());
  const [error, setError] = useState("");

  const amount = Math.abs(Number(amountText.replace(/\s/g, "").replace(",", ".")));
  const fieldCls = "field w-full min-h-[44px] px-3.5 py-2.5";
  const chip = (active: boolean) =>
    `px-3 py-1.5 text-[13px] font-medium ${
      active
        ? "chip-on"
        : "chip"
    }`;

  function submit() {
    if (!amount || Number.isNaN(amount)) {
      setError("Введите сумму больше нуля");
      return;
    }
    if (!accountId || !accountOptions.some((a) => a.id === accountId)) {
      setError("Выберите счёт");
      return;
    }
    onSubmit(reminder, amount, accountId, date);
  }

  return (
    <Card>
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate text-[15px] font-semibold">
              {reminder.title}
            </div>
            <div className="text-[13px] text-dim">
              {relativeDayLabel(reminder.iso)} · {subtitleAmount}
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Закрыть"
            className="shrink-0 text-dim"
          >
            ✕
          </button>
        </div>

        <div className="grid grid-cols-[1fr_auto] gap-2">
          <input
            type="number"
            inputMode="decimal"
            min="0"
            value={amountText}
            placeholder={cardPayment ? "Сумма платежа" : "Сумма"}
            onChange={(e) => {
              if (error) setError("");
              setAmountText(e.target.value);
            }}
            onWheel={(e) => e.currentTarget.blur()}
            className={fieldCls}
          />
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={`${fieldCls} w-[9.5rem]`}
          />
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setAmountText(exactAmount)}
            className={chip(false)}
          >
            {cardPayment
              ? "Весь долг"
              : reminder.kind === "subscription"
                ? "Типовая"
                : "Вся сумма"}
          </button>
          {reminder.amount > 1 && (
            <button
              type="button"
              onClick={() => setAmountText(String(Math.round(reminder.amount / 2)))}
              className={chip(false)}
            >
              {cardPayment ? "Половина долга" : "Половина"}
            </button>
          )}
        </div>

        {accountOptions.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {accountOptions.map((a) => (
              <button
                type="button"
                key={a.id}
                onClick={() => setAccountId(a.id)}
                className={chip(accountId === a.id)}
              >
                {a.name}
              </button>
            ))}
          </div>
        )}

        {cardPayment && (
          <p className="text-[13px] text-dim">
            Оплата кредитки запишется переводом: выбранный счёт уменьшится,
            баланс карты приблизится к нулю.
          </p>
        )}

        {error && (
          <p className="text-error text-[13px] font-medium">
            {error}
          </p>
        )}

        <div className="flex gap-2.5">
          {reminder.onOpen && (
            <button
              type="button"
              onClick={() => {
                reminder.onOpen?.();
                onCancel();
              }}
              className="btn-quiet flex-1 text-[15px]"
            >
              Раздел
            </button>
          )}
          <button
            type="button"
            onClick={submit}
            className="btn-primary flex-[2] text-[15px]"
            disabled={!accountId}
          >
            Записать
          </button>
        </div>
      </div>
    </Card>
  );
}

// Изменение к прошлому месяцу: ▲/▼ N%. goodUp — рост это хорошо (доход) или плохо (расход)
function DeltaBadge({
  pct,
  goodUp,
}: {
  pct: number | null;
  goodUp: boolean;
}) {
  if (pct === null || pct === 0) return null;
  const up = pct > 0;
  const good = up === goodUp;
  return (
    <span
      className={`text-[12px] font-medium ${good ? "text-pos" : "text-neg"}`}
    >
      {up ? "▲" : "▼"}
      {Math.abs(pct)}%
    </span>
  );
}

