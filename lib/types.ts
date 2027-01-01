import type { MoveKind } from "./statement/places";
import type { Target } from "./statement/plan";

// Группы операций (типы)
export type OpType =
  | "income"
  | "expense_personal"
  | "expense_work"
  | "credit_loan"
  | "transfer"; // перевод между своими счетами

// Счёт
export type AccountKind = "regular" | "credit_card";

export interface Account {
  id: string;
  name: string;
  // Стартовый баланс — остаток «на сейчас». Текущий баланс = base + сумма дельт операций.
  baseBalance: number;
  // Обычный счёт или кредитная карта. Отсутствующее значение = обычный счёт.
  kind?: AccountKind;
  // День напоминания об оплате кредитной карты (1..31, для коротких месяцев обрезается).
  creditPaymentDay?: number;
  // Кредитный лимит карты. Не считается деньгами на руках.
  creditLimit?: number;
  // Последняя сверка с банком: остаток на дату. Всё, что датировано раньше
  // (и записи этого дня, уже бывшие на момент сверки), в этой цифре уже
  // учтено, поэтому правка истории задним числом остаток не сдвигает.
  reconciled?: Reconciliation;
  // Метаданные для слияния счетов при синхронизации.
  updatedAt?: number;
}

export interface Reconciliation {
  date: string; // ISO-дата сверки
  balance: number; // остаток на эту дату, введённый владельцем
  at: number; // момент сверки (мс)
  // записи, датированные днём сверки и уже существовавшие в момент сверки
  // (ключи вида op:<id>, debtpay:<долг>:<платёж>, …) — они в остатке учтены
  dayKeys: string[];
  // насколько приложение расходилось с банком в момент сверки (введено − было)
  adjustment?: number;
  // откуда считать разницу: день прошлой сверки и остаток, с которого записи после него
  // приводили к ожидаемому. По нему видно, сколько ушло без записи (reconcileGap)
  prev?: { date: string; balance: number };
  // baseBalance, записанный вместе со сверкой. Старые версии приложения о
  // сверке не знают и меняют только baseBalance: если он с тех пор изменился,
  // сверка устарела и не применяется.
  base?: number;
}

// Операция
export interface Operation {
  id: string;
  date: string; // ISO yyyy-mm-dd
  type: OpType;
  category: string;
  amount: number; // всегда положительное число
  accountId: string;
  // счёт-получатель для перевода (только при type === "transfer")
  toAccountId?: string;
  note: string;
  // время операции по выписке банка («11:33», московское). По нему видно, была
  // ли трата в день сверки до сверки или после
  time?: string;
  // id регулярного правила, если операция создана автоматически
  recurringId?: string;
  // Метаданные для слияния при синхронизации (необязательны для старых данных)
  updatedAt?: number; // время последнего изменения операции (мс)
  deleted?: boolean; // надгробие — операция удалена, но запись хранится для синхронизации
}

// Регулярная (повторяющаяся) операция.
// kind="auto" — создаётся автоматически каждый месяц;
// kind="subscription" — подписка: списывается вручную кнопкой «Оплатить».
export interface RecurringRule {
  id: string;
  title: string; // короткая подпись
  type: OpType;
  category: string;
  amount: number;
  accountId: string;
  dayOfMonth: number; // число месяца (1..31, обрезается под короткие месяцы)
  startMonth: string; // с какого месяца начинать, «YYYY-MM»
  note: string;
  kind?: "auto" | "subscription"; // по умолчанию "auto"
  active?: boolean; // включено (по умолчанию true)
  updatedAt?: number;
  deleted?: boolean; // надгробие
}

// Настройки кредита (легаси: один кредит). Сохранён для миграции старых данных.
export interface CreditConfig {
  received: number; // полученная сумма
  receivedDate: string; // дата получения (ISO)
  payment: number; // размер платежа
  count: number; // количество платежей
  paymentDates: string[]; // даты платежей (ISO)
}

// Внесённый платёж по кредиту
export interface CreditPayment {
  id: string;
  date: string; // ISO yyyy-mm-dd
  amount: number; // всегда положительный
  accountId: string; // с какого счёта списан платёж
}

// Кредит или рассрочка — отдельная сущность с историей платежей
export interface Credit {
  id: string;
  name: string; // «Альфа-Банк», «Рассрочка Ozon»
  received: number; // полученная сумма (для расчёта переплаты)
  receivedDate: string; // дата получения (ISO)
  payment: number; // размер регулярного платежа
  count: number; // всего платежей
  paymentDates: string[]; // расписание (ISO), считается из receivedDate + count
  accountId: string; // счёт по умолчанию для платежей
  // Счёт, на который реально зачислено тело кредита. Если не задан — accountId.
  receivedAccountId?: string;
  // Старые кредиты уже могли быть учтены в baseBalance, поэтому undefined = не начислять.
  receivedAffectsBalance?: boolean;
  payments: CreditPayment[]; // внесённые платежи
  note?: string;
  updatedAt?: number;
  deleted?: boolean; // надгробие для синхронизации
}

// Перевод между счетами: влияет на балансы, но не считается доходом/расходом месяца.
export interface Transfer {
  id: string;
  date: string; // ISO yyyy-mm-dd
  amount: number; // всегда положительное
  fromAccountId: string;
  toAccountId: string;
  note: string;
  updatedAt?: number;
  deleted?: boolean;
}

// Цель накоплений
export interface Goal {
  name: string;
  target: number;
  saved: number; // ручное поле
}

// Месячные лимиты по категориям расходов: { "Продукты / еда / вода": 15000 }
export type Budgets = Record<string, number>;

// Шаблон частой операции (без даты — подставляется сегодня при использовании)
export interface Template {
  id: string;
  title: string; // короткое название кнопки
  type: OpType;
  category: string;
  amount: number; // 0 — спросить при добавлении
  accountId: string;
  toAccountId?: string; // получатель, если шаблон — перевод
  note: string;
}

// Направление долга
export type DebtDirection = "owed_to_me" | "i_owe"; // мне должны / я должен

// Частичный возврат по долгу
export interface DebtPayment {
  id: string;
  date: string; // ISO yyyy-mm-dd
  amount: number; // всегда положительное
  accountId: string; // на какой/с какого счёта прошёл возврат
}

// Долг (человеку или от человека) — отдельная сущность с историей возвратов
export interface Debt {
  id: string;
  direction: DebtDirection;
  person: string; // имя
  amount: number; // изначальная сумма, всегда положительная
  date: string; // дата возникновения (ISO)
  dueDate?: string; // срок возврата (ISO), необязательно
  accountId: string; // счёт, с которого ушло / на который пришло
  note: string;
  payments: DebtPayment[]; // частичные возвраты
  // Метаданные для слияния при синхронизации
  updatedAt?: number;
  deleted?: boolean; // надгробие
}

// ===== Выписка банка =====

// Строка выписки, которую приложение уже разобрало, и запись, к которой она
// относится. По этим связям повторная загрузка ничего не задваивает, а
// категории учатся на прошлых записях. Сами записи владельца не меняются.
export interface BankRow {
  // op:<id>, creditpay:<кредит>:<платёж>, debt:<долг>, debtpay:<долг>:<платёж>.
  // Один чек, внесённый несколькими записями, даёт несколько ссылок через
  // пробел. Перевод между своими счетами стоит в двух выписках, обе строки
  // ссылаются на одну запись. Пусто, если строку решили не учитывать
  to: string;
  // место или человек без телефонов и номеров, см. lib/statement/places.ts
  place: string;
  imp: string; // id загрузки
  add?: boolean; // запись создана этой загрузкой, а не узнана среди старых
  // сумма строки в копейках. В документе другого вида та же операция напечатана
  // иначе, и узнать её можно только по дню и сумме
  kop?: number;
  // какой была запись прошлой загрузки до того, как вторая выписка показала,
  // что это перевод между своими счетами. Нужно для отмены
  prev?: Pick<Operation, "type" | "category" | "note" | "accountId" | "toAccountId">;
  // приложение не поняло, что это, и спрашивает владельца. Пока ответа нет, записи
  // нет и в итоги операция не входит (lib/statement/questions.ts)
  ask?: BankAsk;
  // владелец ответил или подтвердил, что записано верно. Больше не спрашиваем
  ok?: boolean;
  at: number; // момент изменения (мс), при слиянии побеждает позднее
  off?: boolean; // загрузку отменили, связь не действует
}

// Непонятная строка выписки: что показать в вопросе
export interface BankAsk {
  acc: string; // счёт, по выписке которого строка
  label: string;
  kind: MoveKind;
  guess?: Target; // что предлагает приложение
}

// Загруженная выписка: для истории, напоминания и отмены
export interface BankImport {
  id: string;
  at: number; // когда загружена (мс)
  accountId: string;
  from: string; // период выписки (ISO)
  to: string;
  added: number; // добавлено записей
  matched: number; // узнано уже внесённых
  skipped: number; // решено не учитывать
  asked?: number; // осталось непонятным и ждёт ответа
  closing: number | null; // исходящий остаток банка, Т-Банк его не печатает
  batch?: string; // несколько файлов, загруженных вместе, отменяются вместе
  bank?: string; // чей документ: yandex, sber, tbank, alfa
  tail?: string; // последние цифры счёта, чтобы узнать его в другой раз
  credits?: string[]; // кредиты, заведённые при этой загрузке
  opened?: boolean; // счёт заведён этой загрузкой
  // остаток счёта до загрузки, его возвращает отмена
  before?: Pick<Account, "baseBalance" | "reconciled">;
  undone?: boolean;
  updatedAt: number;
}

// Всё состояние приложения
export interface AppState {
  accounts: Account[];
  operations: Operation[];
  transfers?: Transfer[];
  // легаси-поле одного кредита (миграция в credits при загрузке)
  credit?: CreditConfig;
  // кредиты и рассрочки
  credits: Credit[];
  goal: Goal;
  // основной счёт — подставляется по умолчанию в формах
  primaryAccountId?: string;
  // месячные лимиты расходов по категориям (необязательно для старых данных)
  budgets?: Budgets;
  // переносить неизрасходованный остаток бюджета на следующий месяц
  budgetRollover?: boolean;
  // шаблоны частых операций
  templates?: Template[];
  // одноразовая подсадка шаблонов транспорта выполнена
  seededTransportTpl?: boolean;
  // одноразовая установка суммы автобуса по умолчанию (55 ₽)
  busDefaultApplied?: boolean;
  // регулярные операции
  recurring?: RecurringRule[];
  // долги (мне должны / я должен)
  debts?: Debt[];
  // tombstone удалённых счетов: id -> время удаления.
  deletedAccountIds?: Record<string, number>;
  // разобранные строки выписок (ключ строки -> запись) и сами загрузки
  bankRows?: Record<string, BankRow>;
  bankImports?: BankImport[];
  // момент последнего изменения (мс) — для разрешения конфликтов синхронизации
  updatedAt: number;
  // момент последней правки НАСТРОЕК (цель, бюджеты, шаблоны, основной счёт).
  // Отдельно от updatedAt: любая новая операция двигает updatedAt, и раньше
  // устройство с устаревшими настройками затирало ими свежие при слиянии.
  settingsUpdatedAt?: number;
}
