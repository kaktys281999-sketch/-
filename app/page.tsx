"use client";

import { useEffect, useRef, useState } from "react";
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
import { StatementSheet } from "@/components/Statement";
import { QuestionsSheet } from "@/components/Questions";
import { SyncBadge } from "@/components/SyncBadge";

// Навигация сверху (решение Тимура 04.10.2026, «навигацию тоже как у Copilot»): разделы
// вкладками с прокруткой, выбранная закрашена, новая операция кнопкой «+ Операция»
// и окном поверх экрана. Раньше было семь вкладок внизу, на телефоне тесно.
type Tab = "summary" | "operations" | "debts" | "credits" | "subscriptions" | "settings";

const TABS: { id: Tab; label: string }[] = [
  { id: "summary", label: "Сводка" },
  { id: "operations", label: "Операции" },
  { id: "debts", label: "Долги" },
  { id: "credits", label: "Кредиты" },
  { id: "subscriptions", label: "Каждый месяц" },
  { id: "settings", label: "Настройки" },
];

export default function Home() {
  const [tab, setTab] = useState<Tab>("summary");
  const [month, setMonth] = useState<string>("");
  // запрос поиска, переданный из «Сводки» в «Операции»
  const [opsSearch, setOpsSearch] = useState<{ q: string; seq: number }>({
    q: "",
    seq: 0,
  });

  // Окно новой операции. Черновик приходит, например, переводом со счёта,
  // нажатым на «Сводке».
  const [addOpen, setAddOpen] = useState(false);
  const [addPrefill, setAddPrefill] = useState<Partial<Omit<Operation, "id">> | undefined>();
  // Окно загрузки выписки банка
  const [statementOpen, setStatementOpen] = useState(false);
  const openStatement = () => setStatementOpen(true);
  // Вопросы про операции, которые приложение не поняло
  const [questionsOpen, setQuestionsOpen] = useState(false);
  const openQuestions = () => {
    setStatementOpen(false);
    setQuestionsOpen(true);
  };
  const sheetOpen = addOpen || statementOpen || questionsOpen;
  const tabsRef = useRef<HTMLElement>(null);

  function openAdd(prefill?: Partial<Omit<Operation, "id">>) {
    setAddPrefill(prefill);
    setAddOpen(true);
  }

  function openTransferFrom(accountId: string) {
    openAdd({ type: "transfer", category: "", accountId });
  }

  function openSearch(q: string) {
    setOpsSearch((s) => ({ q, seq: s.seq + 1 }));
    setTab("operations");
  }

  // Новая вкладка открывается сверху, а её пилюля въезжает в видимую часть ленты
  useEffect(() => {
    window.scrollTo(0, 0);
    tabsRef.current
      ?.querySelector<HTMLElement>(`[data-tab="${tab}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
  }, [tab]);

  // Под открытым окном страница не прокручивается
  useEffect(() => {
    document.body.style.overflow = sheetOpen ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [sheetOpen]);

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
      <header className="bar sticky top-0 z-20">
        <div className="mx-auto max-w-5xl px-4 pt-[max(12px,env(safe-area-inset-top))] md:px-6">
          <div className="flex h-9 items-center justify-between">
            <span className="flex items-center gap-2">
              {/* Знак приложения, FIN в геометрии знака ERG (scripts/fin-mark.py). Файлом, не рисуем в разметке */}
              <img src="/mark.svg" alt="" width={46} height={24} className="mark-light h-6 w-auto" />
              <img src="/mark-dark.svg" alt="" width={46} height={24} className="mark-dark h-6 w-auto" />
              <span className="zag">Финансы</span>
            </span>
            <SyncBadge />
          </div>
          <nav
            ref={tabsRef}
            aria-label="Разделы"
            className="no-scrollbar -mx-4 flex overflow-x-auto px-4 pt-2 md:mx-0 md:px-0"
          >
            {TABS.map(({ id, label }) => {
              const active = tab === id;
              return (
                <button
                  key={id}
                  type="button"
                  data-tab={id}
                  onClick={() => setTab(id)}
                  aria-current={active ? "page" : undefined}
                  className={`min-h-[42px] shrink-0 px-3.5 text-[15px] ${active ? "tab-on" : "tab"}`}
                >
                  {label}
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      <div className="mx-auto w-full max-w-md flex-1 space-y-4 px-4 pb-32 pt-2 md:max-w-5xl md:px-6 md:pb-28 md:pt-4">
        <h1 className="sr-only">{title}</h1>

        {showMonthSwitcher && <MonthSwitcher value={month} onChange={setMonth} />}

        <div key={tab} className="animate-fadein space-y-4">
          {tab === "summary" && (
            <Summary
              month={month}
              onSelectMonth={setMonth}
              onOpenOperations={() => setTab("operations")}
              onOpenDebts={() => setTab("debts")}
              onOpenCredits={() => setTab("credits")}
              onOpenSubscriptions={() => setTab("subscriptions")}
              onOpenSearch={openSearch}
              onTransferFrom={openTransferFrom}
              onOpenSettings={() => setTab("settings")}
              onOpenStatement={openStatement}
              onOpenQuestions={openQuestions}
            />
          )}
          {tab === "operations" && (
            <div className="md:mx-auto md:max-w-4xl">
              <Operations month={month} search={opsSearch} onOpenStatement={openStatement} onOpenQuestions={openQuestions} />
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
              <Subscriptions onOpenCredits={() => setTab("credits")} />
            </div>
          )}
          {tab === "settings" && (
            <div className="md:mx-auto md:max-w-2xl">
              <Settings onOpenStatement={openStatement} />
            </div>
          )}
        </div>
      </div>

      {/* Новая операция. Кнопка с подписью: одну круглую «+» Тимур не нашёл
          (05.10.2026), поэтому со словом */}
      {!sheetOpen && (
        <button
          type="button"
          onClick={() => openAdd()}
          className="k k--ruchka fab fixed bottom-[max(20px,calc(env(safe-area-inset-bottom)+12px))] right-4 z-30 md:right-[max(24px,calc((100vw-64rem)/2))]"
        >
          + Операция
        </button>
      )}

      {statementOpen && (
        <StatementSheet
          onClose={() => setStatementOpen(false)}
          onShowOperations={(m) => {
            setStatementOpen(false);
            setMonth(m);
            setTab("operations");
          }}
          onOpenQuestions={openQuestions}
          onOpenSettings={() => {
            setStatementOpen(false);
            setTab("settings");
          }}
        />
      )}

      {questionsOpen && <QuestionsSheet onClose={() => setQuestionsOpen(false)} />}

      {addOpen && (
        <div className="fixed inset-0 z-40 flex items-end justify-center md:items-center" role="dialog" aria-modal="true" aria-label="Новая операция">
          <button
            type="button"
            aria-label="Закрыть"
            onClick={() => setAddOpen(false)}
            className="podlozhka absolute inset-0"
          />
          <div className="list-sverhu animate-sheet relative flex max-h-[100dvh] w-full flex-col md:max-h-[90vh] md:max-w-xl">
            <div className="flex items-center justify-between px-4 pb-2 pt-[max(14px,env(safe-area-inset-top))]">
              <span className="zag">Новая операция</span>
              <button type="button" onClick={() => setAddOpen(false)} className="btn-ghost min-h-[40px] px-3 text-[15px]">
                Закрыть
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-4 pb-[max(24px,env(safe-area-inset-bottom))]">
              <AddOperation
                initialPrefill={addPrefill}
                onShowMonth={(m) => {
                  setAddOpen(false);
                  setMonth(m);
                  setTab("operations");
                }}
              />
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
