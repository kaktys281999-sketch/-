"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { uid, useStore } from "@/lib/store";
import { Account, AppState } from "@/lib/types";
import { monthKeyFromISO, todayISO } from "@/lib/format";
import { parseStatement, Statement, StatementError } from "@/lib/statement/parse";
import { decodeOneC, parseOneC } from "@/lib/statement/banks/onec";
import { kindOfFile } from "@/lib/statement/file";
import { loadPdfJs, readPdfLines } from "@/lib/statement/pdf";
import { mergeStatements } from "@/lib/statement/merge";
import { accountFor, newAccountName } from "@/lib/statement/owner";
import { buildBatch, Choices, NewCredit, NO_CHOICES, Part, Target } from "@/lib/statement/plan";
import { Done, LoadResult } from "./statement/Done";
import { Pick, Progress, Reading } from "./statement/Pick";
import { AcceptBar, Review } from "./statement/Review";

// Загрузка выписок банков. Шаги: выбрать файлы, проверить, принять. Файлов может
// быть сразу несколько, по одному на счёт. PDF карт и файл 1С расчётного счёта
// читаются на устройстве, в данные попадают только операции (lib/statement).
type Step = "pick" | "reading" | "review" | "done";
type FileError = { name: string; message: string };
const START: Progress = { file: 0, files: 0, name: "", page: 0, total: 0 };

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
  const [errors, setErrors] = useState<FileError[]>([]);
  const [progress, setProgress] = useState<Progress>(START);
  const [parts, setParts] = useState<Part[]>([]);
  const [choices, setChoices] = useState<Choices>(NO_CHOICES);
  // переводы, про которые владелец сказал «это разные операции»
  const [apart, setApart] = useState<ReadonlySet<string>>(new Set());
  const [result, setResult] = useState<LoadResult | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // План строим по данным на момент открытия файлов: пришедшая посреди проверки
  // синхронизация не должна менять список под рукой. Запись всё равно идёт по
  // свежим данным (applyBatch).
  const base = useRef<AppState>(state);
  const batch = useMemo(() => (parts.length ? buildBatch(base.current, parts, apart) : null), [parts, apart]);
  // проверке нужны и счета, которых ещё нет
  const seen = useMemo((): AppState => {
    const ids = new Set(base.current.accounts.map((a) => a.id));
    return { ...base.current, accounts: [...base.current.accounts, ...parts.map((p) => p.account).filter((a) => !ids.has(a.id))] };
  }, [parts]);

  useEffect(() => {
    scrollRef.current?.scrollTo(0, 0);
  }, [step]);

  async function readFiles(files: File[]) {
    setErrors([]);
    setProgress({ ...START, files: files.length, file: 1, name: files[0]?.name ?? "" });
    setStep("reading");
    const read: Statement[] = [];
    const failed: FileError[] = [];
    const fail = (name: string, e: unknown) => failed.push({ name: files.length > 1 ? name : "", message: readableError(e) });
    try {
      for (const [i, file] of files.entries()) {
        const at = { file: i + 1, files: files.length, name: file.name };
        setProgress({ ...at, page: 0, total: 0 });
        let data: Uint8Array;
        try {
          data = new Uint8Array(await file.arrayBuffer());
          if (kindOfFile(data) === "1c") {
            read.push(...parseOneC(decodeOneC(data)));
            continue;
          }
        } catch (e) {
          fail(file.name, e);
          continue;
        }
        // нет сети, значит, не прочитать ни один PDF: ошибка одна на всех, ниже
        const lib = await loadPdfJs();
        try {
          read.push(parseStatement(await readPdfLines(lib, data, (page, total) => setProgress({ ...at, page, total }))));
        } catch (e) {
          fail(file.name, e);
        }
      }
    } catch (e) {
      failed.push({ name: "", message: readableError(e) });
    }
    setErrors(failed);
    if (!read.length) {
      setStep("pick");
      return;
    }
    base.current = state;
    setParts(assignAccounts(state, mergeStatements(read)));
    setChoices(NO_CHOICES);
    setApart(new Set());
    setStep("review");
  }

  function changeAccount(from: string, to: string | "new") {
    setParts((list) =>
      list.map((p) => {
        if (p.account.id !== from) return p;
        const account = to === "new" ? freshAccount(base.current, p.statement) : base.current.accounts.find((a) => a.id === to);
        return account ? { ...p, account } : p;
      })
    );
    // ответы про места и людей остаются, ответы по строкам зависели от счёта
    setChoices((c) => ({ ...c, rows: {}, balances: {} }));
  }

  function accept() {
    if (!batch) return;
    const id = acceptStatement(batch, choices);
    setResult({ id, batch, choices });
    setStep("done");
  }

  const setGroup = (key: string, target: Target) => setChoices((c) => ({ ...c, groups: { ...c.groups, [key]: target } }));
  const setRow = (key: string, target: Target) => setChoices((c) => ({ ...c, rows: { ...c.rows, [key]: target } }));
  const addCredit = (draft: NewCredit) => setChoices((c) => ({ ...c, credits: [...(c.credits ?? []), draft] }));

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center md:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="Выписки банков"
    >
      <button
        type="button"
        aria-label="Закрыть"
        onClick={onClose}
        className="podlozhka absolute inset-0"
      />
      <div className="list-sverhu animate-sheet relative flex h-[100dvh] w-full flex-col md:h-[90vh] md:max-w-xl md:overflow-hidden">
        <div className="flex items-center justify-between px-4 pb-2 pt-[max(14px,env(safe-area-inset-top))]">
          <span className="font-display text-[19px] font-bold tracking-[-0.02em]">Выписки банков</span>
          <button type="button" onClick={onClose} className="btn-ghost min-h-[40px] px-3 text-[15px]">
            Закрыть
          </button>
        </div>
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 pb-6">
          {step === "pick" && <Pick state={state} errors={errors} onFiles={readFiles} onUndo={undoStatement} />}
          {step === "reading" && <Reading {...progress} />}
          {step === "review" && batch && (
            <Review
              state={seen}
              batch={batch}
              choices={choices}
              errors={errors}
              onAccount={changeAccount}
              onBalance={(accountId, value) =>
                setChoices((c) => ({ ...c, balances: { ...c.balances, [accountId]: { value, date: todayISO() } } }))
              }
              onGroup={setGroup}
              onRow={setRow}
              onCredit={addCredit}
              onApart={(key) => setApart((s) => new Set([...s, key]))}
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
                setParts([]);
                setErrors([]);
                setStep("pick");
              }}
              onShow={() => onShowOperations(monthKeyFromISO(result.batch.plans.map((p) => p.statement.to).sort().slice(-1)[0]))}
              onOpenSettings={onOpenSettings}
            />
          )}
        </div>
        {step === "review" && batch && (
          <AcceptBar batch={batch} choices={choices} onAccept={accept} onBack={() => setStep("pick")} />
        )}
      </div>
    </div>
  );
}

function freshAccount(state: AppState, st: Statement): Account {
  return {
    id: uid(),
    name: newAccountName(state, st),
    baseBalance: (st.openingKop ?? 0) / 100,
    ...(st.kind === "credit_card" ? { kind: "credit_card" as const, creditLimit: (st.limitKop ?? 0) / 100 } : {}),
  };
}

// Какой файл к какому счёту. Счёта этого банка ещё нет, заведём новый
function assignAccounts(state: AppState, list: Statement[]): Part[] {
  const busy = new Set<string>();
  let known = state;
  const parts = list.map((statement): Part => {
    const id = accountFor(state, statement, busy);
    let account = id ? state.accounts.find((a) => a.id === id) : undefined;
    if (!account) {
      account = freshAccount(known, statement);
      known = { ...known, accounts: [...known.accounts, account] }; // чтобы имена не совпали
    }
    busy.add(account.id);
    return { statement, account };
  });
  // в том же порядке, что счета в приложении, новые в конце
  const order = new Map(state.accounts.map((a, i) => [a.id, i]));
  const place = (p: Part) => order.get(p.account.id) ?? state.accounts.length;
  return parts.sort((a, b) => place(a) - place(b));
}

function readableError(e: unknown): string {
  if (e instanceof StatementError) return e.message;
  const name = e instanceof Error ? e.name : "";
  if (name === "PasswordException") return "Файл закрыт паролем. Сохраните выписку без пароля";
  if (name === "InvalidPDFException") return "Файл повреждён или это не PDF. Скачайте выписку ещё раз";
  if (e instanceof TypeError) return "Не загрузилась часть приложения для чтения PDF. Проверьте интернет и выберите файл снова";
  return "Не получилось прочитать файл. Скачайте выписку ещё раз и попробуйте снова";
}
