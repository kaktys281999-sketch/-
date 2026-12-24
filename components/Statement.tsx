"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useStore, currentBalance } from "@/lib/store";
import { Account, AppState } from "@/lib/types";
import { TYPES } from "@/lib/categories";
import { categoryShort, categoryStyle } from "@/lib/categoryStyle";
import { addDaysISO, formatDateShort, formatMoney, monthKeyFromISO, plural } from "@/lib/format";
import { accountColor } from "@/lib/accounts";
import { parseStatement, Statement as BankStatement, StatementError } from "@/lib/statement/parse";
import { loadPdfJs, readPdfLines } from "@/lib/statement/pdf";
import {
  AskGroup,
  buildPlan,
  Choices,
  isAdding,
  lastImport,
  NO_CHOICES,
  Plan,
  PlanRow,
  summarize,
  Target,
  targetOf,
} from "@/lib/statement/plan";
import { Card } from "./ui";

// Загрузка выписки банка. Шаги: выбрать файл, проверить, принять. PDF читается
// на устройстве, в данные попадают только операции (lib/statement).
type Step = "pick" | "reading" | "review" | "done";

const OPS: [string, string, string] = ["операция", "операции", "операций"];
const ops = (n: number) => `${n} ${plural(n, OPS)}`;
const rub = (kop: number) => formatMoney(Math.abs(kop) / 100);

export function StatementSheet({
  onClose,
  onShowOperations,
  onOpenSettings,
}: {
  onClose: () => void;
  onShowOperations: (month: string) => void;
  onOpenSettings: () => void;
}) {
  const { state, acceptStatement, undoStatement } = useStore();
  const [step, setStep] = useState<Step>("pick");
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState({ page: 0, total: 0 });
  const [statement, setStatement] = useState<BankStatement | null>(null);
  const [accountId, setAccountId] = useState("");
  const [choices, setChoices] = useState<Choices>(NO_CHOICES);
  const [result, setResult] = useState<{ id: string; plan: Plan; choices: Choices } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // План строим по данным на момент открытия файла: пришедшая посреди проверки
  // синхронизация не должна менять список под рукой. Запись всё равно идёт по
  // свежим данным (applyPlan).
  const baseState = useRef<AppState>(state);
  const plan = useMemo(
    () => (statement && accountId ? buildPlan(baseState.current, statement, accountId) : null),
    [statement, accountId]
  );

  useEffect(() => {
    scrollRef.current?.scrollTo(0, 0);
  }, [step]);

  async function readFile(file: File) {
    setError(null);
    setProgress({ page: 0, total: 0 });
    setStep("reading");
    try {
      const [lib, data] = await Promise.all([loadPdfJs(), file.arrayBuffer()]);
      const lines = await readPdfLines(lib, data, (page, total) => setProgress({ page, total }));
      const st = parseStatement(lines);
      baseState.current = state;
      setStatement(st);
      setAccountId(defaultAccount(state));
      setChoices(NO_CHOICES);
      setStep("review");
    } catch (e) {
      setError(readableError(e));
      setStep("pick");
    }
  }

  function accept() {
    if (!plan) return;
    const id = acceptStatement(plan, choices);
    setResult({ id, plan, choices });
    setStep("done");
  }

  const setGroup = (key: string, target: Target) =>
    setChoices((c) => ({ ...c, groups: { ...c.groups, [key]: target } }));

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center md:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="Выписка банка"
    >
      <button
        type="button"
        aria-label="Закрыть"
        onClick={onClose}
        className="absolute inset-0 bg-[color-mix(in_srgb,var(--fin-bg)_70%,transparent)] backdrop-blur-sm"
      />
      <div className="animate-sheet relative flex h-[100dvh] w-full flex-col bg-[var(--fin-bg)] md:h-[90vh] md:max-w-xl md:rounded-block md:shadow-2xl">
        <div className="flex items-center justify-between px-4 pb-2 pt-[max(14px,env(safe-area-inset-top))]">
          <span className="font-display text-[19px] font-bold tracking-[-0.02em]">Выписка банка</span>
          <button type="button" onClick={onClose} className="btn-ghost min-h-[40px] px-3 text-[15px]">
            Закрыть
          </button>
        </div>
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 pb-6">
          {step === "pick" && (
            <Pick state={state} error={error} onFile={readFile} onUndo={(id) => undoStatement(id)} />
          )}
          {step === "reading" && <Reading {...progress} />}
          {step === "review" && plan && (
            <Review
              state={baseState.current}
              plan={plan}
              choices={choices}
              onAccount={(id) => {
                setAccountId(id);
                setChoices(NO_CHOICES);
              }}
              onGroup={setGroup}
              onRow={(key, target) => setChoices((c) => ({ ...c, rows: { ...c.rows, [key]: target } }))}
              onOld={(includeOld) => setChoices((c) => ({ ...c, includeOld }))}
            />
          )}
          {step === "done" && result && (
            <Done
              state={state}
              result={result}
              onUndo={() => {
                undoStatement(result.id);
                setResult(null);
                setStatement(null);
                setStep("pick");
              }}
              onShow={() => onShowOperations(monthKeyFromISO(result.plan.statement.to))}
              onOpenSettings={onOpenSettings}
            />
          )}
        </div>
        {step === "review" && plan && <AcceptBar plan={plan} choices={choices} onAccept={accept} onBack={() => setStep("pick")} />}
      </div>
    </div>
  );
}

function defaultAccount(state: AppState): string {
  const plain = state.accounts.filter((a) => a.kind !== "credit_card");
  return (
    plain.find((a) => a.id === "yandex" || /яндекс/i.test(a.name))?.id ??
    state.primaryAccountId ??
    plain[0]?.id ??
    ""
  );
}

function readableError(e: unknown): string {
  if (e instanceof StatementError) return e.message;
  const name = e instanceof Error ? e.name : "";
  if (name === "PasswordException") return "Файл закрыт паролем. Сохраните выписку без пароля";
  if (name === "InvalidPDFException") return "Файл повреждён или это не PDF. Скачайте выписку ещё раз";
  if (e instanceof TypeError) return "Не загрузилась часть приложения для чтения PDF. Проверьте интернет и выберите файл снова";
  return "Не получилось прочитать файл. Скачайте выписку ещё раз и попробуйте снова";
}

// ----- Шаг 1. Файл -----

function Pick({
  state,
  error,
  onFile,
  onUndo,
}: {
  state: AppState;
  error: string | null;
  onFile: (f: File) => void;
  onUndo: (importId: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [confirmUndo, setConfirmUndo] = useState<string | null>(null);
  const last = lastImport(state);
  const history = [...(state.bankImports ?? [])].filter((i) => !i.undone).sort((a, b) => b.at - a.at).slice(0, 5);
  // С запасом в 5 дней: банк проводит покупки позже, а загруженное не задвоится
  const from = last ? addDaysISO(last.to, -5) : firstFullMonth(state);

  return (
    <div className="space-y-4">
      {error && (
        <div role="alert" className="rounded-block bg-neg-soft p-4 text-[14px] leading-relaxed text-ink">
          {error}
        </div>
      )}
      <Card className="!p-5">
        <div className="font-display text-[22px] font-bold leading-tight tracking-[-0.02em]">
          Учёт без ручного ввода
        </div>
        <p className="mt-2 text-[15px] leading-relaxed text-ink-2">
          Траты лягут по вашим категориям, подписки и кредит закроются, остаток сойдётся с банком.
          Что уже внесено, не задвоится.
        </p>
        <input
          ref={input}
          type="file"
          accept="application/pdf,.pdf"
          className="sr-only"
          aria-label="Файл выписки"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = ""; // тот же файл можно выбрать ещё раз
            if (f) onFile(f);
          }}
        />
        <button
          type="button"
          onClick={() => input.current?.click()}
          className="btn-primary mt-4 min-h-[52px] w-full text-[16px]"
        >
          Выбрать PDF
        </button>
        <p className="mt-3 text-center text-[13px] text-dim">
          Файл не покинет это устройство
        </p>
      </Card>

      <Card className="!px-5 !py-4">
        <div className="text-[15px] font-semibold">Где взять</div>
        <ol className="mt-2 space-y-2.5">
          {[
            "Откройте Яндекс Пэй, профиль справа вверху",
            "«Справки», потом «Выписка по договору» и карта Пэй",
            from ? `Период с ${formatDateShort(from)} по вчера, файл сохраните в «Файлы»` : "Период по вчера, файл сохраните в «Файлы»",
          ].map((t, i) => (
            <li key={t} className="flex gap-3 text-[15px] leading-snug">
              <span className="w-6 shrink-0 pt-[3px] font-mono text-[12px] text-accent-text">0{i + 1}</span>
              <span>{t}</span>
            </li>
          ))}
        </ol>
      </Card>

      {history.length > 0 && (
        <Card className="!px-5 !py-4">
          <div className="text-[15px] font-semibold">Уже загружено</div>
          {history.map((i) => (
            <div key={i.id} className="mt-3 flex items-center justify-between gap-3 text-[15px]">
              <span className="min-w-0">
                <span className="block">
                  С {formatDateShort(i.from)} по {formatDateShort(i.to)}
                </span>
                <span className="block text-[13px] text-dim">
                  добавлено {i.added}, узнано {i.matched}
                </span>
              </span>
              {i.id === last?.id &&
                (confirmUndo === i.id ? (
                  <button
                    type="button"
                    onClick={() => {
                      onUndo(i.id);
                      setConfirmUndo(null);
                    }}
                    className="btn-quiet text-error min-h-[40px] shrink-0 px-3.5 text-[14px]"
                  >
                    Убрать {ops(i.added)}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmUndo(i.id)}
                    className="btn-tint min-h-[40px] shrink-0 px-3.5 text-[14px]"
                  >
                    Отменить
                  </button>
                ))}
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}

// Первый месяц, когда учёт уже вёлся по-настоящему: с него выписка научит
// приложение категориям
function firstFullMonth(state: AppState): string | null {
  const counts = new Map<string, number>();
  for (const o of state.operations) {
    if (!o.deleted) counts.set(monthKeyFromISO(o.date), (counts.get(monthKeyFromISO(o.date)) ?? 0) + 1);
  }
  const month = [...counts].filter(([, n]) => n >= 60).map(([m]) => m).sort()[0];
  return month ? `${month}-01` : null;
}

function Reading({ page, total }: { page: number; total: number }) {
  return (
    <Card className="!p-6 text-center">
      <div className="text-[16px] font-semibold">Читаю выписку</div>
      <div className="mt-1 text-[14px] text-dim" aria-live="polite">
        {total ? `страница ${page} из ${total}` : "открываю файл"}
      </div>
      <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-line">
        <div
          className="h-full origin-left rounded-full bg-accent transition-transform duration-fast"
          style={{ transform: `scaleX(${total ? page / total : 0.04})` }}
        />
      </div>
    </Card>
  );
}

// ----- Шаг 2. Проверка -----

function Review({
  state,
  plan,
  choices,
  onAccount,
  onGroup,
  onRow,
  onOld,
}: {
  state: AppState;
  plan: Plan;
  choices: Choices;
  onAccount: (id: string) => void;
  onGroup: (key: string, t: Target) => void;
  onRow: (key: string, t: Target) => void;
  onOld: (on: boolean) => void;
}) {
  const sum = useMemo(() => summarize(plan, choices), [plan, choices]);
  const st = plan.statement;
  const [pickAccount, setPickAccount] = useState(false);
  const account = state.accounts.find((a) => a.id === plan.accountId);
  const plainAccounts = state.accounts.filter((a) => a.kind !== "credit_card");

  return (
    <div className="space-y-4">
      <Card className="!p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="text-[13px] text-dim">
            С {formatDateShort(st.from)} по {formatDateShort(st.to)}
          </div>
          <span className="badge badge-pos">Сошлось с банком</span>
        </div>
        {sum.adding > 0 ? (
          <div className="mt-2 flex items-baseline gap-2">
            <span className="num text-[40px] leading-none">{sum.adding}</span>
            <span className="text-[16px] text-ink-2">{plural(sum.adding, ["новая операция", "новые операции", "новых операций"])}</span>
          </div>
        ) : (
          <div className="mt-2 font-display text-[28px] font-bold leading-tight tracking-[-0.02em]">Нового нет</div>
        )}
        <div className="mt-1.5 text-[13px] text-dim">
          {[
            sum.matched ? `${sum.matched} уже у вас ${plural(sum.matched, ["внесена", "внесены", "внесено"])}` : "",
            sum.known ? `${sum.known} ${plural(sum.known, ["загружена", "загружены", "загружено"])} раньше` : "",
          ]
            .filter(Boolean)
            .join(", ") || "всё в этой выписке новое"}
        </div>
        <div className="mt-4 grid grid-cols-3 gap-2">
          <Figure label="Траты" value={rub(sum.expenseKop)} />
          <Figure label="Доход" value={rub(sum.incomeKop)} />
          <Figure label="Станет" value={formatMoney(st.closingKop / 100)} />
        </div>
        <button
          type="button"
          onClick={() => setPickAccount((v) => !v)}
          aria-expanded={pickAccount}
          className="mt-3 flex min-h-[44px] w-full items-center justify-between gap-3 rounded-card bg-inset px-3.5 text-left text-[15px]"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: accountColor(plan.accountId) }} />
            <span className="truncate">{account?.name ?? "Счёт"}</span>
          </span>
          <span className="shrink-0 text-[14px] text-dim">сейчас {formatMoney(currentBalance(state, plan.accountId))}</span>
        </button>
        {pickAccount && (
          <div className="mt-2 flex flex-wrap gap-2">
            {plainAccounts.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => {
                  onAccount(a.id);
                  setPickAccount(false);
                }}
                className={`min-h-[40px] px-3.5 text-[14px] font-medium ${a.id === plan.accountId ? "chip-on" : "chip"}`}
              >
                {a.name}
              </button>
            ))}
          </div>
        )}
      </Card>

      {plan.asks.length > 0 && <Asks plan={plan} choices={choices} accounts={state.accounts} onGroup={onGroup} />}

      <Buckets state={state} plan={plan} choices={choices} onGroup={onGroup} onRow={onRow} />

      {sum.old > 0 && plan.manualUntil && (
        <Card className="!px-5 !py-4">
          <label className="flex cursor-pointer items-start justify-between gap-4">
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold">
                До {formatDateShort(plan.manualUntil)} не внесено {sum.old}
              </span>
              <span className="mt-1 block text-[13px] leading-snug text-dim">
                {ops(sum.old)} на {rub(sum.oldKop)} из времени, когда вы вели учёт руками. Часть могла быть внесена другой суммой, поэтому сами не добавятся
              </span>
            </span>
            <input
              type="checkbox"
              checked={choices.includeOld}
              onChange={(e) => onOld(e.target.checked)}
              className="mt-0.5 h-6 w-6 shrink-0 accent-[var(--fin-accent)]"
              aria-label="Добавить и их"
            />
          </label>
        </Card>
      )}

      {plan.onlyInApp.length > 0 && <OnlyInApp plan={plan} />}
    </div>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-card bg-inset px-2.5 py-2.5">
      <div className="truncate text-[12px] text-dim">{label}</div>
      <div className="num mt-0.5 truncate text-[15px]">{value}</div>
    </div>
  );
}

function groupDates(g: Pick<AskGroup, "first" | "last">): string {
  return g.first === g.last ? formatDateShort(g.first) : `с ${formatDateShort(g.first)} по ${formatDateShort(g.last)}`;
}

const ASKS_SHOWN = 6;

function Asks({
  plan,
  choices,
  accounts,
  onGroup,
}: {
  plan: Plan;
  choices: Choices;
  accounts: Account[];
  onGroup: (key: string, t: Target) => void;
}) {
  const [open, setOpen] = useState<string | null>(plan.asks[0]?.key ?? null);
  const [all, setAll] = useState(false);
  const shown = all ? plan.asks : plan.asks.slice(0, ASKS_SHOWN);
  const answered = plan.asks.filter((a) => choices.groups[a.key]).length;

  function answer(g: AskGroup, t: Target) {
    onGroup(g.key, t);
    // сразу к следующему без ответа
    const next = plan.asks.find((a) => a.key !== g.key && !choices.groups[a.key]);
    if (next && plan.asks.indexOf(next) >= ASKS_SHOWN) setAll(true);
    setOpen(next?.key ?? null);
  }

  return (
    <Card className="!px-0 !pb-2 !pt-4">
      <div className="flex items-baseline justify-between px-5 pb-1">
        <span className="text-[15px] font-semibold">Подскажите один раз</span>
        <span className="tnum text-[13px] text-dim">
          {answered} из {plan.asks.length}
        </span>
      </div>
      <p className="px-5 pb-2 text-[13px] leading-snug text-dim">
        Дальше эти места и люди разложатся сами. Без ответа попадут в категорию справа
      </p>
      {shown.map((g) => {
        const t = choices.groups[g.key] ?? g.target;
        const done = Boolean(choices.groups[g.key]);
        const isOpen = open === g.key;
        return (
          <div key={g.key}>
            <button
              type="button"
              onClick={() => setOpen(isOpen ? null : g.key)}
              aria-expanded={isOpen}
              className="flex w-full items-center gap-3 px-5 py-2.5 text-left active:bg-inset"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-medium">{g.label}</span>
                <span className="block truncate text-[13px] text-dim">
                  <span className={g.income ? "tnum text-pos" : "tnum"}>
                    {g.income ? "+" : "−"}
                    {rub(g.kop)}
                  </span>
                  {g.count > 1 ? `, ${g.count} ${plural(g.count, ["раз", "раза", "раз"])}` : ""}, {groupDates(g)}
                </span>
                {g.hint && <span className="block text-[12px] text-warn">{g.hint}</span>}
              </span>
              <TargetTag target={t} accounts={accounts} muted={!done} />
            </button>
            {isOpen && (
              <div className="px-5 pb-3 pt-1">
                <TargetPicker
                  income={g.income}
                  accountId={plan.accountId}
                  accounts={accounts}
                  label={g.target.kind === "op" && g.target.note ? g.target.note : g.label}
                  value={done ? t : null}
                  onPick={(x) => answer(g, x)}
                />
              </div>
            )}
          </div>
        );
      })}
      {!all && plan.asks.length > ASKS_SHOWN && (
        <button type="button" onClick={() => setAll(true)} className="btn-ghost w-full text-[15px]">
          Ещё {plan.asks.length - ASKS_SHOWN}
        </button>
      )}
    </Card>
  );
}

// Метка «куда попадёт»
function targetLook(t: Target, accounts: Account[]): { text: string; emoji: string; color: string } {
  if (t.kind === "op") {
    const cs = categoryStyle(t.category, t.type);
    return { text: categoryShort(t.category), emoji: cs.emoji, color: cs.color };
  }
  if (t.kind === "transfer") {
    const cs = categoryStyle("", "transfer");
    return { text: accounts.find((a) => a.id === t.otherId)?.name ?? "Перевод", emoji: cs.emoji, color: cs.color };
  }
  if (t.kind === "sub") return { text: "Подписка", emoji: "📱", color: "#32AFD1" };
  if (t.kind === "credit") return { text: "Кредит", emoji: "🏦", color: "#E1B321" };
  return { text: "Не учитывать", emoji: "✕", color: "#8E9BB4" };
}

function TargetTag({ target, accounts, muted }: { target: Target; accounts: Account[]; muted?: boolean }) {
  const look = targetLook(target, accounts);
  return (
    <span
      className={muted ? "badge badge-neutral max-w-[54%] shrink-0" : "cat-tag max-w-[54%] shrink-0"}
      style={{ ["--cat" as string]: look.color }}
    >
      <span aria-hidden className="mr-1">
        {look.emoji}
      </span>
      <span className="truncate">{look.text}</span>
    </span>
  );
}

function sameTarget(a: Target | null, b: Target): boolean {
  if (!a || a.kind !== b.kind) return false;
  if (a.kind === "op" && b.kind === "op") return a.type === b.type && a.category === b.category;
  if (a.kind === "transfer" && b.kind === "transfer") return a.otherId === b.otherId;
  return true;
}

function TargetPicker({
  income,
  accountId,
  accounts,
  label,
  value,
  onPick,
}: {
  income: boolean;
  accountId: string;
  accounts: Account[];
  label: string;
  value: Target | null;
  onPick: (t: Target) => void;
}) {
  const types = TYPES.filter((t) => (income ? t.type === "income" : t.type === "expense_personal" || t.type === "expense_work"));
  const loans = TYPES.find((t) => t.type === "credit_loan")!.categories.filter((c) => (income ? c.sign > 0 : c.sign < 0));
  const others = accounts.filter((a) => a.id !== accountId);
  const chip = (t: Target, text: string, key: string) => {
    const look = targetLook(t, accounts);
    const on = sameTarget(value, t);
    return (
      <button
        key={key}
        type="button"
        onClick={() => onPick(t)}
        aria-pressed={on}
        className={`min-h-[40px] px-3.5 text-[14px] font-medium ${on ? "chip-cat-on" : "chip"}`}
        style={{ ["--cat" as string]: look.color }}
      >
        <span aria-hidden>{look.emoji}</span> {text}
      </button>
    );
  };
  // Категории на виду, редкое (долг, перевод себе, не учитывать) по нажатию:
  // все варианты разом занимали весь экран телефона
  const rare = value !== null && (value.kind !== "op" || value.type === "credit_loan");
  const [more, setMore] = useState(rare);
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap gap-2">
        {types.flatMap((t) =>
          t.categories.map((c) =>
            chip({ kind: "op", type: t.type as "income", category: c.name, note: label }, categoryShort(c.name), c.name)
          )
        )}
        {!more && (
          <button type="button" onClick={() => setMore(true)} className="btn-ghost !min-h-[40px] px-3 text-[14px]">
            Другое
          </button>
        )}
      </div>
      {more && (
        <>
          <div className="flex flex-wrap gap-2">
            {loans.map((c) => chip({ kind: "op", type: "credit_loan", category: c.name, note: label }, c.name, c.name))}
            {chip({ kind: "skip" }, "Не учитывать", "skip")}
          </div>
          <div className="text-[12px] text-dim">{income ? "Перевод со своего счёта" : "Перевод на свой счёт"}</div>
          <div className="flex flex-wrap gap-2">
            {others.map((a) => chip({ kind: "transfer", otherId: a.id, note: "" }, a.name, a.id))}
          </div>
        </>
      )}
    </div>
  );
}

// ----- Что разложилось само -----

interface Bucket {
  key: string;
  title: string;
  note: string;
  emoji: string;
  color: string;
  rows: PlanRow[];
  kop: number;
  income: boolean;
}

function bucketsOf(plan: Plan, choices: Choices): Bucket[] {
  const map = new Map<string, Bucket>();
  for (const r of plan.rows) {
    if (!isAdding(r, choices)) continue;
    const t = targetOf(r, choices);
    const income = r.row.kop > 0;
    let key = "";
    let title = "";
    let emoji = "";
    let color = "";
    let note = "";
    if (t.kind === "op") {
      const cs = categoryStyle(t.category, t.type);
      key = `${t.type}|${t.category}`;
      title = t.category;
      emoji = cs.emoji;
      color = cs.color;
    } else if (t.kind === "transfer") {
      const cs = categoryStyle("", "transfer");
      key = "transfer";
      title = "Между своими счетами";
      emoji = cs.emoji;
      color = cs.color;
    } else if (t.kind === "sub") {
      key = "sub";
      title = "Подписки";
      note = "закроются";
      emoji = "📱";
      color = "#32AFD1";
    } else if (t.kind === "credit") {
      key = "credit";
      title = "Платежи по кредиту";
      emoji = "🏦";
      color = "#E1B321";
    }
    const b = map.get(key) ?? { key, title, note, emoji, color, rows: [], kop: 0, income };
    b.rows.push(r);
    b.kop += r.row.kop;
    map.set(key, b);
  }
  return [...map.values()].sort((a, b) => Math.abs(b.kop) - Math.abs(a.kop));
}

const ROWS_SHOWN = 30;

function Buckets({
  state,
  plan,
  choices,
  onGroup,
  onRow,
}: {
  state: AppState;
  plan: Plan;
  choices: Choices;
  onGroup: (key: string, t: Target) => void;
  onRow: (key: string, t: Target) => void;
}) {
  const buckets = useMemo(() => bucketsOf(plan, choices), [plan, choices]);
  const [open, setOpen] = useState<string | null>(null);
  const [limit, setLimit] = useState(ROWS_SHOWN);
  const [editing, setEditing] = useState<string | null>(null);
  const [single, setSingle] = useState(false);
  const groupSize = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of plan.rows) if (isAdding(r, choices)) m.set(r.group, (m.get(r.group) ?? 0) + 1);
    return m;
  }, [plan, choices]);
  if (!buckets.length) return null;

  return (
    <Card className="!px-0 !pb-2 !pt-4">
      <div className="px-5 pb-1 text-[15px] font-semibold">Как разложится</div>
      <p className="px-5 pb-1 text-[13px] text-dim">Нажмите, чтобы посмотреть и поправить</p>
      {buckets.map((b) => {
        const isOpen = open === b.key;
        const rows = isOpen ? [...b.rows].reverse() : [];
        return (
          <div key={b.key}>
            <button
              type="button"
              onClick={() => {
                setOpen(isOpen ? null : b.key);
                setLimit(ROWS_SHOWN);
                setEditing(null);
              }}
              aria-expanded={isOpen}
              className="flex w-full items-center gap-3 px-5 py-2.5 text-left active:bg-inset"
            >
              <span aria-hidden className="cat-tile h-10 w-10 shrink-0 text-[19px]" style={{ ["--cat" as string]: b.color }}>
                {b.emoji}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-medium leading-snug">{b.title}</span>
                <span className="block text-[13px] text-dim">
                  {ops(b.rows.length)}
                  {b.note ? `, ${b.note}` : ""}
                </span>
              </span>
              <span className={`tnum shrink-0 text-[15px] font-semibold ${b.kop > 0 ? "text-pos" : ""}`}>
                {b.kop > 0 ? "+" : ""}
                {rub(b.kop)}
              </span>
            </button>
            {isOpen && (
              <div className="mx-3 mb-2 rounded-card bg-inset py-1">
                {rows.slice(0, limit).map((r) => {
                  const t = targetOf(r, choices);
                  const fixed = t.kind === "sub" || t.kind === "credit";
                  const isEdit = editing === r.row.key;
                  const many = (groupSize.get(r.group) ?? 1) > 1;
                  return (
                    <div key={r.row.key}>
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(isEdit ? null : r.row.key);
                          setSingle(false);
                        }}
                        aria-expanded={isEdit}
                        className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-[14px]">{rowTitle(state, r, t)}</span>
                          <span className="block text-[12px] text-dim">
                            {formatDateShort(r.row.date)}
                            {r.row.time ? `, ${r.row.time.replace(":", ".")}` : ""}
                          </span>
                        </span>
                        <span className="tnum shrink-0 text-[14px]">{rub(r.row.kop)}</span>
                      </button>
                      {isEdit && (
                        <div className="px-3 pb-3 pt-1">
                          <div className="mb-2 text-[12px] leading-snug text-dim">{r.row.text}</div>
                          {many && !fixed && (
                            <div className="mb-2.5 flex gap-2">
                              <button type="button" onClick={() => setSingle(false)} className={`min-h-[36px] px-3 text-[13px] ${single ? "chip" : "chip-on"}`}>
                                Все {groupSize.get(r.group)} отсюда
                              </button>
                              <button type="button" onClick={() => setSingle(true)} className={`min-h-[36px] px-3 text-[13px] ${single ? "chip-on" : "chip"}`}>
                                Только эту
                              </button>
                            </div>
                          )}
                          <TargetPicker
                            income={r.row.kop > 0}
                            accountId={plan.accountId}
                            accounts={state.accounts}
                            label={t.kind === "op" ? t.note : r.about.label}
                            value={t}
                            onPick={(x) => {
                              if (single || fixed || !many) onRow(r.row.key, x);
                              else onGroup(r.group, x);
                              setEditing(null);
                            }}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
                {rows.length > limit && (
                  <button type="button" onClick={() => setLimit((n) => n + 100)} className="btn-ghost w-full text-[14px]">
                    Ещё {rows.length - limit}
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
    </Card>
  );
}

function rowTitle(state: AppState, r: PlanRow, t: Target): string {
  if (t.kind === "sub") {
    const rule = (state.recurring ?? []).find((x) => x.id === t.ruleId);
    return rule?.title || r.about.label;
  }
  if (t.kind === "credit") return (state.credits ?? []).find((c) => c.id === t.creditId)?.name || "Кредит";
  if (t.kind === "transfer") {
    const name = state.accounts.find((a) => a.id === t.otherId)?.name ?? "";
    return r.row.kop < 0 ? `На ${name}` : `С ${name}`;
  }
  return (t.kind === "op" && t.note) || r.about.label;
}

function OnlyInApp({ plan }: { plan: Plan }) {
  const [open, setOpen] = useState(false);
  const n = plan.onlyInApp.length;
  return (
    <Card className="!px-5 !py-4">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-start justify-between gap-3 text-left">
        <span className="min-w-0">
          <span className="block text-[15px] font-semibold">Есть у вас, нет в выписке, {n}</span>
          <span className="mt-1 block text-[13px] leading-snug text-dim">
            Скорее всего, платили не с этого счёта. Ваши записи останутся как есть
          </span>
        </span>
        <span aria-hidden className={`shrink-0 text-dim transition-transform duration-fast ${open ? "rotate-90" : ""}`}>
          ›
        </span>
      </button>
      {open && (
        <div className="mt-2">
          {plan.onlyInApp.map((m) => (
            <div key={m.ref} className="flex items-center justify-between gap-3 py-1.5 text-[14px]">
              <span className="min-w-0 truncate">
                <span className="text-dim">{formatDateShort(m.date)}</span> {m.note || categoryShort(m.category) || "Перевод"}
              </span>
              <span className="tnum shrink-0">{rub(m.kop)}</span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function AcceptBar({
  plan,
  choices,
  onAccept,
  onBack,
}: {
  plan: Plan;
  choices: Choices;
  onAccept: () => void;
  onBack: () => void;
}) {
  const n = plan.rows.filter((r) => isAdding(r, choices)).length;
  const left = plan.asks.filter((a) => !choices.groups[a.key]).length;
  const links = plan.rows.some((r) => r.status === "matched");
  if (!n && !links) {
    return (
      <div className="bar border-t border-line px-4 pb-[max(14px,env(safe-area-inset-bottom))] pt-3">
        <button type="button" onClick={onBack} className="btn-primary min-h-[52px] w-full text-[16px]">
          Понятно
        </button>
      </div>
    );
  }
  return (
    <div className="bar border-t border-line px-4 pb-[max(14px,env(safe-area-inset-bottom))] pt-3">
      {left > 0 && (
        <div className="mb-2 text-center text-[13px] text-dim">
          Без ответа {left}, это можно поправить и потом
        </div>
      )}
      <div className="flex gap-2.5">
        <button type="button" onClick={onBack} className="btn-quiet min-h-[52px] px-5 text-[16px]">
          Назад
        </button>
        <button type="button" onClick={onAccept} className="btn-primary min-h-[52px] flex-1 text-[16px]">
          {n ? `Добавить ${ops(n)}` : "Принять остаток"}
        </button>
      </div>
    </div>
  );
}

// ----- Шаг 3. Готово -----

function Done({
  state,
  result,
  onUndo,
  onShow,
  onOpenSettings,
}: {
  state: AppState;
  result: { id: string; plan: Plan; choices: Choices };
  onUndo: () => void;
  onShow: () => void;
  onOpenSettings: () => void;
}) {
  const { plan, choices } = result;
  const imp = (state.bankImports ?? []).find((i) => i.id === result.id);
  const account = state.accounts.find((a) => a.id === plan.accountId);
  // счета, куда уходили переводы: их остатки выписка этого банка не знает
  const touched = new Set<string>();
  for (const r of plan.rows) {
    if (!isAdding(r, choices)) continue;
    const t = targetOf(r, choices);
    if (t.kind === "transfer") touched.add(t.otherId);
  }
  const names = state.accounts.filter((a) => touched.has(a.id)).map((a) => a.name);

  return (
    <div className="space-y-4">
      <Card className="!p-5">
        <span className="badge badge-pos">Готово</span>
        <div className="mt-3 flex items-baseline gap-2">
          <span className="num text-[40px] leading-none">{imp?.added ?? 0}</span>
          <span className="text-[16px] text-ink-2">
            {plural(imp?.added ?? 0, ["операция добавлена", "операции добавлены", "операций добавлено"])}
          </span>
        </div>
        <div className="mt-4 flex items-center justify-between gap-3 rounded-card bg-inset px-3.5 py-3 text-[15px]">
          <span className="min-w-0">
            <span className="block truncate">{account?.name}</span>
            <span className="block text-[13px] text-dim">как в банке на {formatDateShort(plan.statement.to)}</span>
          </span>
          <span className="num shrink-0 text-[17px]">{formatMoney(currentBalance(state, plan.accountId))}</span>
        </div>
      </Card>
      {names.length > 0 && (
        <div className="flex items-center justify-between gap-3 rounded-block bg-warn-soft px-4 py-3.5">
          <span className="min-w-0 text-[13px] leading-snug text-ink">
            <span className="block font-semibold">Сверьте остаток руками</span>
            <span className="block text-ink-2">
              {names.join(", ")}. Туда уходили переводы, а траты с них эта выписка не видит
            </span>
          </span>
          <button type="button" onClick={onOpenSettings} className="btn-tint min-h-[40px] shrink-0 px-3.5 text-[14px]">
            Сверить
          </button>
        </div>
      )}
      <button type="button" onClick={onShow} className="btn-primary min-h-[52px] w-full text-[16px]">
        Смотреть операции
      </button>
      <button type="button" onClick={onUndo} className="btn-quiet min-h-[48px] w-full text-[15px]">
        Отменить загрузку
      </button>
    </div>
  );
}
