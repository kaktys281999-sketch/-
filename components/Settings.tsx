"use client";

import { useEffect, useRef, useState } from "react";
import {
  useStore,
  currentBalance,
  creditCardDebt,
  creditCardAvailable,
  activeReconciliation,
} from "@/lib/store";
import { Account } from "@/lib/types";
import { Theme, getTheme, setTheme, DEFAULT_THEME } from "@/lib/theme";
import {
  operationsToCSV,
  debtsToCSV,
  creditsToCSV,
  aiContextMarkdown,
  downloadFile,
} from "@/lib/export";
import { TYPES } from "@/lib/categories";
import { formatDateShort, formatMoney, todayISO } from "@/lib/format";
import { Card, NumberInput } from "./ui";

// Категории расходов (личные + рабочие) — для лимитов
const EXPENSE_CATEGORIES = TYPES.filter(
  (t) => t.type === "expense_personal" || t.type === "expense_work"
).flatMap((t) => t.categories.map((c) => c.name));

export function Settings({ onOpenStatement }: { onOpenStatement?: () => void }) {
  const { state, setPrimaryAccount, resetAll } = useStore();
  const primaryId =
    state.primaryAccountId ?? state.accounts[0]?.id ?? "";

  // Размер и отступы задаёт каждое поле само: узкие поля сумм стоят в строке
  const fieldCls = "field";

  return (
    <div className="space-y-5">
      <ThemeCard />

      <SyncCard fieldCls={fieldCls} />

      {/* Основной счёт */}
      <div>
        <SettingsTitle>Основной счёт</SettingsTitle>
        <div className="flex flex-wrap gap-1.5">
          {state.accounts.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setPrimaryAccount(a.id)}
              className={`px-3.5 py-2 text-[14px] font-medium transition ${
                primaryId === a.id
                  ? "chip-on"
                  : "chip"
              }`}
            >
              {a.name}
            </button>
          ))}
        </div>
        <p className="mt-1.5 px-1 text-[13px] text-dim">
          Подставляется по умолчанию при добавлении операций и долгов.
        </p>
      </div>

      <AccountsCard fieldCls={fieldCls} />

      <BudgetsCard fieldCls={fieldCls} />

      {/* Экспорт */}
      <div>
        <SettingsTitle>Данные</SettingsTitle>
        <Card className="!p-0">
          {onOpenStatement && (
            <button
              type="button"
              onClick={onOpenStatement}
              className="w-full border-b border-line py-3.5 text-center text-[17px] font-medium text-accent-text"
            >
              Загрузить выписки банков (PDF)
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const today = todayISO();
              downloadFile(
                `финансы-контекст-для-ии-${today}.md`,
                aiContextMarkdown(state, today),
                "text/markdown;charset=utf-8"
              );
            }}
            className="w-full py-3.5 text-center text-[17px] font-medium text-accent-text"
          >
            Скачать контекст для ИИ (MD)
          </button>
          <button
            type="button"
            onClick={() => {
              const today = new Date().toISOString().slice(0, 10);
              downloadFile(
                `финансы-операции-${today}.csv`,
                operationsToCSV(state),
                "text/csv;charset=utf-8"
              );
            }}
            className="w-full border-t border-line py-3.5 text-center text-[17px] font-medium text-accent-text"
          >
            Скачать операции (CSV)
          </button>
          <button
            type="button"
            onClick={() => {
              const today = new Date().toISOString().slice(0, 10);
              downloadFile(
                `финансы-долги-${today}.csv`,
                debtsToCSV(state),
                "text/csv;charset=utf-8"
              );
            }}
            className="w-full border-t border-line py-3.5 text-center text-[17px] font-medium text-accent-text"
          >
            Скачать долги (CSV)
          </button>
          <button
            type="button"
            onClick={() => {
              const today = new Date().toISOString().slice(0, 10);
              downloadFile(
                `финансы-кредиты-${today}.csv`,
                creditsToCSV(state),
                "text/csv;charset=utf-8"
              );
            }}
            className="w-full border-t border-line py-3.5 text-center text-[17px] font-medium text-accent-text"
          >
            Скачать кредиты (CSV)
          </button>
          <button
            type="button"
            onClick={() => {
              if (
                confirm(
                  "Сбросить все данные и вернуть стартовые значения? Операции будут удалены."
                )
              ) {
                resetAll();
              }
            }}
            className="text-error w-full min-h-[52px] border-t border-line text-center text-[16px] font-semibold active:bg-bg"
          >
            Сбросить все данные
          </button>
        </Card>
        <p className="mt-1.5 px-1 text-[13px] text-dim">
          CSV открывается в Excel и Google Таблицах, удобно как резервная копия.
        </p>
      </div>
    </div>
  );
}

function AccountsCard({ fieldCls }: { fieldCls: string }) {
  const {
    state,
    setAccountBalance,
    addAccount,
    updateAccount,
    renameAccount,
    deleteAccount,
    deleteTransfer,
  } = useStore();
  const [newName, setNewName] = useState("");
  const [newBalance, setNewBalance] = useState("");
  const [newKind, setNewKind] = useState<"regular" | "credit_card">("regular");
  const [newPaymentDay, setNewPaymentDay] = useState("25");
  const [newCreditLimit, setNewCreditLimit] = useState("");
  const [makePrimary, setMakePrimary] = useState(false);
  const trimmedNewName = newName.trim();
  const duplicateAccount = Boolean(trimmedNewName) &&
    state.accounts.some(
      (a) => a.name.trim().toLowerCase() === trimmedNewName.toLowerCase()
    );
  const canAddAccount = Boolean(trimmedNewName) && !duplicateAccount;

  const chip = (active: boolean) =>
    `px-3 py-1.5 text-[13px] font-medium ${
      active
        ? "chip-on"
        : "chip"
    }`;

  function num(s: string) {
    return Number(s.replace(/\s/g, "").replace(",", "."));
  }

  function submitAccount() {
    const trimmedName = newName.trim();
    if (!trimmedName) return;
    const duplicate = state.accounts.some(
      (a) => a.name.trim().toLowerCase() === trimmedName.toLowerCase()
    );
    if (duplicate) return;
    const rawBalance = num(newBalance);
    const normalizedBalance = Number.isNaN(rawBalance) ? 0 : rawBalance;
    const rawDay = Math.round(Math.abs(num(newPaymentDay)));
    const rawLimit = num(newCreditLimit);
    const creditLimit = Number.isNaN(rawLimit) ? 0 : Math.max(0, rawLimit);
    addAccount(trimmedName, {
      baseBalance:
        newKind === "credit_card"
          ? -Math.abs(normalizedBalance)
          : normalizedBalance,
      kind: newKind,
      creditPaymentDay: rawDay || 1,
      creditLimit,
      makePrimary: makePrimary && newKind === "regular",
    });
    setNewName("");
    setNewBalance("");
    setNewKind("regular");
    setNewPaymentDay("25");
    setNewCreditLimit("");
    setMakePrimary(false);
  }

  const liveTransfers = [...(state.transfers ?? [])]
    .filter((t) => !t.deleted)
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .slice(0, 8);
  const accountName = (id: string) =>
    state.accounts.find((a) => a.id === id)?.name ?? "без счёта";
  const replacementAccount = (id: string) =>
    state.accounts.find(
      (a) => a.id !== id && a.id === state.primaryAccountId
    ) ??
    state.accounts.find((a) => a.id !== id && a.kind !== "credit_card") ??
    state.accounts.find((a) => a.id !== id);
  const handleDeleteAccount = (id: string) => {
    const account = state.accounts.find((a) => a.id === id);
    const replacement = replacementAccount(id);
    if (!account || !replacement) return;
    const cardNote =
      account.kind === "credit_card"
        ? " Долг и лимит этой кредитки перестанут быть отдельной строкой."
        : "";
    if (
      confirm(
        `Удалить счёт «${account.name}»? Баланс и связанные операции будут перенесены на «${replacement.name}».${cardNote}`
      )
    ) {
      deleteAccount(id);
    }
  };

  return (
    <div>
      <SettingsTitle>Счета</SettingsTitle>
      <Card className="!p-0">
        {state.accounts.map((a, i) => (
          <div
            key={a.id}
            className={`px-4 py-2.5 ${
              i > 0 ? "border-t border-line" : ""
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <AccountNameInput
                id={a.id}
                name={a.name}
                otherNames={state.accounts
                  .filter((x) => x.id !== a.id)
                  .map((x) => x.name)}
                onRename={(name) => renameAccount(a.id, name)}
              />
              <div className="shrink-0 text-right">
                <div className="mb-1 text-[11px] uppercase text-dim">
                  {a.kind === "credit_card" ? "Долг" : "Остаток"}
                </div>
                <NumberInput
                  commitUnchanged
                  value={
                    a.kind === "credit_card"
                      ? creditCardDebt(state, a.id)
                      : currentBalance(state, a.id)
                  }
                  onCommit={(n) =>
                    setAccountBalance(
                      a.id,
                      a.kind === "credit_card" ? -Math.abs(n) : n
                    )
                  }
                  className={`${fieldCls} w-28 shrink-0 px-3 py-2 text-right tabular-nums`}
                />
              </div>
            </div>
            <ReconciledNote account={a} />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const toCard = a.kind !== "credit_card";
                  const balance = currentBalance(state, a.id);
                  const consequence = toCard
                    ? balance > 0
                      ? ` Остаток ${formatMoney(balance)} будет считаться переплатой по карте.`
                      : ""
                    : " Долг по карте станет отрицательным остатком обычного счёта.";
                  if (
                    !confirm(
                      toCard
                        ? `Сделать «${a.name}» кредиткой?${consequence}`
                        : `Сделать «${a.name}» обычным счётом?${consequence}`
                    )
                  ) {
                    return;
                  }
                  updateAccount(a.id, {
                    kind: toCard ? "credit_card" : "regular",
                    creditPaymentDay: a.creditPaymentDay ?? 25,
                    creditLimit: a.creditLimit ?? 0,
                  });
                }}
                className={chip(a.kind === "credit_card")}
              >
                Кредитка
              </button>
              {a.kind === "credit_card" && (
                <>
                  <span className="text-[13px] text-dim">лимит</span>
                  <NumberInput
                    value={Math.round(a.creditLimit ?? 0)}
                    onCommit={(n) =>
                      updateAccount(a.id, { creditLimit: Math.max(0, n) })
                    }
                    className={`${fieldCls} w-24 px-2 py-1.5 text-right text-[13px]`}
                  />
                  <span className="text-[13px] text-dim">оплата</span>
                  <NumberInput
                    integer
                    value={a.creditPaymentDay ?? 25}
                    onCommit={(n) =>
                      updateAccount(a.id, {
                        creditPaymentDay: Math.min(
                          31,
                          Math.max(1, Math.round(Math.abs(n)))
                        ),
                      })
                    }
                    className={`${fieldCls} w-16 px-2 py-1.5 text-center text-[13px]`}
                  />
                  <span className="text-[13px] text-dim">числа</span>
                  {(a.creditLimit ?? 0) > 0 && (
                    <span
                      className={`text-[13px] ${
                        creditCardAvailable(state, a.id) >= 0
                          ? "text-dim"
                          : "font-medium text-neg"
                      }`}
                    >
                      доступно {formatMoney(creditCardAvailable(state, a.id))}
                    </span>
                  )}
                </>
              )}
              <button
                type="button"
                disabled={!replacementAccount(a.id)}
                onClick={() => handleDeleteAccount(a.id)}
                className="btn-quiet min-h-[32px] px-3 text-[13px]"
              >
                Удалить
              </button>
            </div>
          </div>
        ))}
        {/* Добавить счёт */}
        <form
          className="space-y-3 border-t border-line px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            submitAccount();
          }}
        >
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setNewKind("regular")}
              className={chip(newKind === "regular")}
            >
              Обычный
            </button>
            <button
              type="button"
              onClick={() => {
                setNewKind("credit_card");
                setMakePrimary(false);
              }}
              className={chip(newKind === "credit_card")}
            >
              Кредитка
            </button>
          </div>
          <div>
            <label className="mb-1 block text-[13px] font-medium text-dim">
              Название
            </label>
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={newKind === "credit_card" ? "Например, Альфа кредитка" : "Например, ВТБ"}
              autoComplete="off"
              enterKeyHint="done"
              aria-invalid={duplicateAccount}
              className={`${fieldCls} min-h-[44px] w-full px-3.5 py-2.5`}
            />
          </div>
          <div
            className={`grid gap-2 ${
              newKind === "credit_card" ? "grid-cols-2" : "grid-cols-1"
            }`}
          >
            <div>
              <label className="mb-1 block text-[13px] font-medium text-dim">
                {newKind === "credit_card" ? "Текущий долг, ₽" : "Остаток, ₽"}
              </label>
              <input
                type="number"
                inputMode="decimal"
                value={newBalance}
                onChange={(e) => setNewBalance(e.target.value)}
                onWheel={(e) => e.currentTarget.blur()}
                placeholder="0"
                className={`${fieldCls} min-h-[44px] w-full px-3.5 py-2.5 text-right`}
              />
            </div>
            {newKind === "credit_card" && (
              <>
                <div>
                  <label className="mb-1 block text-[13px] font-medium text-dim">
                    Лимит, ₽
                  </label>
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    value={newCreditLimit}
                    onChange={(e) => setNewCreditLimit(e.target.value)}
                    onWheel={(e) => e.currentTarget.blur()}
                    placeholder="0"
                    className={`${fieldCls} min-h-[44px] w-full px-3.5 py-2.5 text-right`}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[13px] font-medium text-dim">
                    День оплаты
                  </label>
                  <input
                    type="number"
                    inputMode="numeric"
                    min="1"
                    max="31"
                    value={newPaymentDay}
                    onChange={(e) => setNewPaymentDay(e.target.value)}
                    onWheel={(e) => e.currentTarget.blur()}
                    aria-label="День оплаты кредитной карты"
                    className={`${fieldCls} min-h-[44px] w-full px-3.5 py-2.5 text-center`}
                  />
                </div>
              </>
            )}
          </div>
          {duplicateAccount && (
            <p className="text-error text-[13px] font-medium">
              Такой счёт уже есть.
            </p>
          )}
          <div className="flex items-center justify-between gap-3">
            {!trimmedNewName && (
              <span className="text-[13px] text-dim">Название обязательно</span>
            )}
            <button
              type="submit"
              disabled={!canAddAccount}
              className="btn-tint ml-auto min-h-[40px] shrink-0 px-4 text-[14px]"
            >
              Добавить счёт
            </button>
          </div>
          {newKind === "regular" && (
            <label className="flex items-center gap-2 text-[13px] text-dim">
              <input
                type="checkbox"
                checked={makePrimary}
                onChange={(e) => setMakePrimary(e.target.checked)}
                className="h-4 w-4 accent-accent"
              />
              Сделать основным
            </label>
          )}
        </form>
      </Card>
      {liveTransfers.length > 0 && (
        <Card className="mt-2 !p-0">
          {liveTransfers.map((t, i) => (
            <div
              key={t.id}
              className={`flex items-center justify-between gap-3 px-4 py-3 text-[14px] ${
                i > 0 ? "border-t border-line" : ""
              }`}
            >
              <div className="min-w-0">
                <div className="truncate font-medium">
                  {accountName(t.fromAccountId)} → {accountName(t.toAccountId)}
                </div>
                <div className="truncate text-[13px] text-dim">
                  {formatDateShort(t.date)}
                  {t.note ? ` · ${t.note}` : ""}
                </div>
              </div>
              <span className="flex shrink-0 items-center gap-3">
                <span className="font-semibold">{formatMoney(t.amount)}</span>
                <button
                  type="button"
                  onClick={() => deleteTransfer(t.id)}
                  aria-label="Удалить перевод"
                  className="text-dim"
                >
                  ✕
                </button>
              </span>
            </div>
          ))}
        </Card>
      )}
      <p className="mt-1.5 px-1 text-[13px] text-dim">
        Остаток это сверка с банком на сегодня. Операции, дописанные или
        исправленные задним числом, его уже не сдвигают. У кредитки вводится
        текущий долг, траты с неё увеличивают долг, а оплата проходит переводом
        с обычного счёта.
      </p>
    </div>
  );
}

function BudgetsCard({ fieldCls }: { fieldCls: string }) {
  const { state, setBudget, setBudgetRollover } = useStore();
  return (
    <div>
      <SettingsTitle>Бюджеты по категориям</SettingsTitle>
      <Card className="mb-2 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[15px]">Переносить остаток</div>
          <div className="text-[13px] text-dim">
            Неизрасходованное за прошлый месяц добавится к лимиту
          </div>
        </div>
        <input
          type="checkbox"
          checked={!!state.budgetRollover}
          onChange={(e) => setBudgetRollover(e.target.checked)}
          className="h-5 w-5 shrink-0 accent-accent"
        />
      </Card>
      <Card className="!p-0">
        {EXPENSE_CATEGORIES.map((cat, i) => (
          <div
            key={cat}
            className={`flex items-center justify-between gap-3 px-4 py-2.5 ${
              i > 0 ? "border-t border-line" : ""
            }`}
          >
            <label className="text-[15px] text-dim">{cat}</label>
            <NumberInput
              value={state.budgets?.[cat] ?? 0}
              onCommit={(n) => setBudget(cat, n)}
              className={`${fieldCls} w-24 px-3 py-2 text-right tabular-nums`}
            />
          </div>
        ))}
      </Card>
      <p className="mt-1.5 px-1 text-[13px] text-dim">
        Месячный лимит расходов, 0 значит без лимита. Прогресс виден на «Сводке».
      </p>
    </div>
  );
}

const STATUS_STYLE: Record<string, string> = {
  ok: "text-pos",
  error: "text-error",
  syncing: "text-dim",
  idle: "text-dim",
  offline: "text-warn",
};

const THEME_OPTIONS: { id: Theme; label: string }[] = [
  { id: "system", label: "Система" },
  { id: "light", label: "Светлая" },
  { id: "dark", label: "Тёмная" },
];

function ThemeCard() {
  const [theme, setThemeState] = useState<Theme>(DEFAULT_THEME);

  useEffect(() => {
    setThemeState(getTheme());
  }, []);

  function choose(t: Theme) {
    setThemeState(t);
    setTheme(t);
  }

  return (
    <div>
      <SettingsTitle>Оформление</SettingsTitle>
      <div className="grid grid-cols-3 gap-2">
        {THEME_OPTIONS.map((o) => (
          <button
            key={o.id}
            type="button"
            onClick={() => choose(o.id)}
            className={`min-h-[40px] text-[14px] font-medium ${
              theme === o.id ? "chip-on" : "chip"
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function SettingsTitle({ children }: { children: React.ReactNode }) {
  return (
    <div className="label mb-2 px-1">
      {children}
    </div>
  );
}

function SyncCard({ fieldCls }: { fieldCls: string }) {
  const { sync, syncState, setSyncConfig, pullNow } = useStore();
  const busy = syncState.status === "syncing";

  return (
    <div>
      <SettingsTitle>Синхронизация</SettingsTitle>
      <Card>
        <p className="mb-3 text-[13px] text-dim">
          Данные хранятся в Google-таблице, поэтому приложение работает
          одинаково на телефоне и на компьютере.
        </p>
        {!sync.url.trim() && (
          <p className="mb-3 rounded-control bg-warn-soft px-3.5 py-2.5 text-[13px] text-ink">
            Синхронизация не настроена, данные есть только на этом устройстве.
            Вставьте ссылку хаба вместе с токеном (…/exec?token=…) и нажмите
            «Синхронизировать сейчас».
          </p>
        )}

        <input
          type="url"
          inputMode="url"
          placeholder="https://script.google.com/macros/s/.../exec?token=…"
          value={sync.url}
          onChange={(e) => setSyncConfig({ url: e.target.value })}
          className={`${fieldCls} min-h-[44px] w-full px-3.5 py-2.5 text-[13px]`}
        />

        <label className="mt-3 flex items-center justify-between text-[15px]">
          <span>Синхронизировать автоматически</span>
          <input
            type="checkbox"
            checked={sync.auto}
            onChange={(e) => setSyncConfig({ auto: e.target.checked })}
            className="h-5 w-5 accent-accent"
          />
        </label>

        {/* Одна кнопка: синхронизация всегда сливает данные устройства и
            таблицы. Прежнее «Сохранить» перезаписывало таблицу целиком и на
            новом устройстве могло стереть всё. */}
        <div className="mt-4">
          <button
            type="button"
            disabled={busy || !sync.url.trim()}
            onClick={() => void pullNow()}
            className="btn-primary w-full text-[15px]"
          >
            Синхронизировать сейчас
          </button>
        </div>

        {syncState.message && (
          <div
            className={`mt-2.5 text-[13px] ${
              STATUS_STYLE[syncState.status] ?? "text-dim"
            }`}
          >
            {syncState.message}
            {syncState.lastSync
              ? ` · ${new Date(syncState.lastSync).toLocaleTimeString("ru-RU", {
                  hour: "2-digit",
                  minute: "2-digit",
                })}`
              : ""}
          </div>
        )}
      </Card>
    </div>
  );
}

// Название счёта: правим локально, сохраняем при выходе из поля. Пустое имя и
// повтор чужого имени не сохраняем — счёт нельзя было бы отличить в формах.
function AccountNameInput({
  id,
  name,
  otherNames,
  onRename,
}: {
  id: string;
  name: string;
  otherNames: string[];
  onRename: (name: string) => void;
}) {
  const [text, setText] = useState(name);
  const focused = useRef(false);
  // Переименовываем, только если в поле правда печатали: иначе выход из поля
  // вернул бы старое имя поверх переименования с другого устройства.
  const dirty = useRef(false);
  useEffect(() => {
    if (!focused.current || !dirty.current) setText(name);
  }, [name]);

  function commit() {
    if (!dirty.current) {
      setText(name);
      return;
    }
    dirty.current = false;
    const trimmed = text.trim();
    const duplicate = otherNames.some(
      (n) => n.trim().toLowerCase() === trimmed.toLowerCase()
    );
    if (!trimmed || duplicate) {
      if (duplicate) alert(`Счёт «${trimmed}» уже есть`);
      setText(name);
      return;
    }
    if (trimmed !== name) onRename(trimmed);
    else setText(name);
  }

  return (
    <input
      type="text"
      value={text}
      onFocus={() => {
        focused.current = true;
        dirty.current = false;
      }}
      onChange={(e) => {
        dirty.current = true;
        setText(e.target.value);
      }}
      onBlur={() => {
        focused.current = false;
        commit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      aria-label="Название счёта"
      data-account-id={id}
      className="min-w-0 flex-1 bg-transparent text-[15px] outline-none focus:ring-0"
    />
  );
}

// «сверено 2 окт. · поправка …» под остатком счёта. У кредитки поле показывает
// долг, поэтому знак поправки берём в долге: долг вырос — «+».
function ReconciledNote({ account }: { account: Account }) {
  const r = activeReconciliation(account);
  if (!r) {
    return (
      <div className="mt-1 text-right text-[12px] text-dim">
        не сверено, введите остаток из банка
      </div>
    );
  }
  const adj =
    (account.kind === "credit_card" ? -1 : 1) * (r.adjustment ?? 0);
  return (
    <div className="mt-1 text-right text-[12px] text-dim">
      сверено {formatDateShort(r.date)}
      {Math.round(adj) !== 0
        ? ` · поправка ${adj > 0 ? "+" : "−"}${formatMoney(Math.abs(adj))}`
        : ""}
    </div>
  );
}
