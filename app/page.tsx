"use client";

import { useEffect, useState, ComponentType } from "react";
import { monthKey } from "@/lib/format";
import { Operation } from "@/lib/types";
import { MonthSwitcher } from "@/components/MonthSwitcher";
import { Summary } from "@/components/Summary";
import { AddOperation } from "@/components/AddOperation";
import { Operations } from "@/components/Operations";
import { Debts } from "@/components/Debts";
import { Credits } from "@/components/Credits";
import { Subscriptions } from "@/components/Subscriptions";
import { Settings } from "@/components/Settings";
import { SyncBadge } from "@/components/SyncBadge";
import { SaveButton } from "@/components/SaveButton";
import {
  IconSummary,
  IconAdd,
  IconList,
  IconDebts,
  IconCredit,
  IconSubscriptions,
  IconSettings,
} from "@/components/icons";

type Tab =
  | "summary"
  | "add"
  | "operations"
  | "debts"
  | "credits"
  | "subscriptions"
  | "settings";

const TABS: {
  id: Tab;
  label: string;
  Icon: ComponentType<{ className?: string }>;
}[] = [
  { id: "summary", label: "Сводка", Icon: IconSummary },
  { id: "add", label: "Добавить", Icon: IconAdd },
  { id: "operations", label: "Операции", Icon: IconList },
  { id: "debts", label: "Долги", Icon: IconDebts },
  { id: "credits", label: "Кредиты", Icon: IconCredit },
  { id: "subscriptions", label: "Подписки", Icon: IconSubscriptions },
  { id: "settings", label: "Настройки", Icon: IconSettings },
];

export default function Home() {
  const [tab, setTab] = useState<Tab>("summary");
  const [month, setMonth] = useState<string>("");
  // запрос поиска, переданный из «Сводки» в «Операции»
  const [opsSearch, setOpsSearch] = useState<{ q: string; seq: number }>({
    q: "",
    seq: 0,
  });

  // Переход в «Добавить» с готовым черновиком (например, перевод со счёта,
  // нажатый на «Сводке»). Сбрасывается при любом другом выборе вкладки.
  const [addPrefill, setAddPrefill] = useState<Partial<Omit<Operation, "id">> | undefined>();

  function goTab(id: Tab) {
    setAddPrefill(undefined);
    setTab(id);
  }

  function openTransferFrom(accountId: string) {
    setAddPrefill({ type: "transfer", category: "", accountId });
    setTab("add");
  }

  function openSearch(q: string) {
    setOpsSearch((s) => ({ q, seq: s.seq + 1 }));
    setTab("operations");
  }

  // Новая вкладка открывается сверху. Раньше она наследовала прокрутку
  // прошлой и открывалась где-то в середине списка.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [tab]);

  // Текущий месяц и работа с localStorage — только на клиенте, чтобы
  // статически отрендеренный HTML не расходился с гидрацией.
  useEffect(() => {
    setMonth(monthKey(new Date()));
  }, []);

  const showMonthSwitcher = tab === "summary" || tab === "operations";

  // Спокойный экран загрузки
  if (!month) {
    return (
      <main className="flex min-h-screen items-center justify-center text-[15px] text-dim">
        Загрузка…
      </main>
    );
  }

  const title = TABS.find((t) => t.id === tab)?.label ?? "Финансы";

  return (
    <main className="flex min-h-screen flex-col">
      {/* ===== Десктоп: верхняя панель вкладок ===== */}
      <header className="bar sticky top-0 z-20 hidden border-b border-line md:block">
        <div className="mx-auto flex h-14 max-w-5xl items-center gap-6 px-6">
          <span className="font-display text-[20px] font-extrabold tracking-[-0.02em]">Финансы</span>
          <nav className="flex items-center gap-1">
            {TABS.map(({ id, label, Icon }) => {
              const active = tab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => goTab(id)}
                  className={`flex min-h-[36px] items-center gap-1.5 rounded-control px-3 text-[14px] font-medium transition-colors duration-fast ${
                    active ? "chip-on" : "text-ink-2 hover:bg-bg"
                  }`}
                >
                  <Icon className="h-[18px] w-[18px]" />
                  {label}
                </button>
              );
            })}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <SaveButton />
            <SyncBadge />
          </div>
        </div>
      </header>

      {/* ===== Телефон: заголовок раздела ===== */}
      <header className="bar sticky top-0 z-10 px-4 pb-2 pt-3 md:hidden">
        <div className="flex items-end justify-between">
          <h1 className="font-display text-[28px] font-bold leading-[1.1] tracking-[-0.025em]">
            {title}
          </h1>
          <div className="flex items-center gap-2 pb-1.5">
            <SaveButton />
            <SyncBadge />
          </div>
        </div>
      </header>

      <div className="mx-auto w-full max-w-md flex-1 space-y-4 px-4 pb-28 pt-1 md:max-w-5xl md:px-6 md:pb-12 md:pt-6">
        {/* Десктоп: заголовок раздела */}
        <h1 className="hidden font-display text-[28px] font-bold leading-[1.1] tracking-[-0.025em] md:block">
          {title}
        </h1>

        {showMonthSwitcher && (
          <MonthSwitcher value={month} onChange={setMonth} />
        )}

        <div key={tab} className="animate-fadein space-y-4">
          {tab === "summary" && (
            <Summary
              month={month}
              onSelectMonth={setMonth}
              onOpenDebts={() => setTab("debts")}
              onOpenCredits={() => setTab("credits")}
              onOpenSubscriptions={() => setTab("subscriptions")}
              onOpenSearch={openSearch}
              onTransferFrom={openTransferFrom}
              onOpenSettings={() => goTab("settings")}
            />
          )}
          {tab === "add" && (
            <div className="md:mx-auto md:max-w-xl">
              <AddOperation
                initialPrefill={addPrefill}
                onShowMonth={(m) => {
                  setMonth(m);
                  setTab("operations");
                }}
              />
            </div>
          )}
          {tab === "operations" && (
            <div className="md:mx-auto md:max-w-4xl">
              <Operations month={month} search={opsSearch} />
            </div>
          )}
          {tab === "debts" && (
            <div className="md:mx-auto md:max-w-4xl">
              <Debts />
            </div>
          )}
          {tab === "credits" && (
            <div className="md:mx-auto md:max-w-3xl">
              <Credits />
            </div>
          )}
          {tab === "subscriptions" && (
            <div className="md:mx-auto md:max-w-2xl">
              <Subscriptions />
            </div>
          )}
          {tab === "settings" && (
            <div className="md:mx-auto md:max-w-2xl">
              <Settings />
            </div>
          )}
        </div>
      </div>

      {/* ===== Телефон: нижняя панель вкладок ===== */}
      <nav className="bar-paper fixed inset-x-0 bottom-0 z-10 border-t border-line md:hidden">
        <div className="mx-auto flex max-w-md px-0.5 pb-[env(safe-area-inset-bottom)]">
          {TABS.map(({ id, label, Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => goTab(id)}
                aria-label={label}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-[52px] min-w-0 flex-1 flex-col items-center justify-center gap-1 pb-1.5 pt-2 transition-colors duration-fast ${
                  active ? "text-accent-text" : "text-dim"
                }`}
              >
                <Icon className="h-[23px] w-[23px]" />
                <span
                  className={`w-full truncate text-center text-[9.5px] leading-none tracking-tight ${
                    active ? "font-semibold" : "font-medium"
                  }`}
                >
                  {label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </main>
  );
}
