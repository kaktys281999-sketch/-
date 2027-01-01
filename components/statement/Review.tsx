"use client";

import { useMemo, useState } from "react";
import { AppState } from "@/lib/types";
import { categoryShort } from "@/lib/categoryStyle";
import { formatDateShort, formatMoney, plural } from "@/lib/format";
import { currentBalance } from "@/lib/calc";
import { BANK_NAME } from "@/lib/statement/core";
import { answeredAsks } from "@/lib/statement/answers";
import { applyBatch } from "@/lib/statement/apply";
import { dayDiff } from "@/lib/statement/match";
import {
  AskGroup,
  Batch,
  Choices,
  isAdding,
  isFixed,
  NewCredit,
  Plan,
  PlanRow,
  summarize,
  Target,
  targetOf,
} from "@/lib/statement/plan";
import { Card } from "../ui";
import { FileErrors } from "./Pick";
import { accountName, cap, creditName, DEBT_TEXT, Figure, ops, periodText, rub, sameTarget, targetLook, TargetTag } from "./parts";
import { Ask, TargetPicker } from "./TargetPicker";

export interface ReviewProps {
  state: AppState; // данные на момент открытия файлов вместе с новыми счетами
  batch: Batch;
  choices: Choices;
  errors: { name: string; message: string }[];
  onAccount: (from: string, to: string | "new") => void;
  onBalance: (accountId: string, value: number) => void;
  onGroup: (key: string, t: Target) => void;
  onRow: (key: string, t: Target) => void;
  onCredit: (draft: NewCredit) => void;
  onApart: (key: string) => void;
  onOld: (on: boolean) => void;
}

export function Review(p: ReviewProps) {
  const { state, batch, choices } = p;
  const sum = useMemo(() => summarize(batch, choices), [batch, choices]);
  // остатки, как они станут после загрузки
  const after = useMemo(() => {
    const next = applyBatch(state, batch, choices, Date.now(), "preview");
    return new Map(batch.plans.map((x) => [x.accountId, currentBalance(next, x.accountId)]));
  }, [state, batch, choices]);

  const period = commonPeriod(batch);

  return (
    <div className="space-y-4">
      {p.errors.length > 0 && <FileErrors errors={p.errors} />}
      <Card className="!px-0 !py-4">
        {period && <div className="mb-2 text-[13px] text-dim">{cap(period)}</div>}
        {sum.adding > 0 ? (
          <div className="flex items-baseline gap-2">
            <span className="num text-[40px] leading-none">{sum.adding}</span>
            <span className="text-[16px] text-ink-2">
              {plural(sum.adding, ["новая операция", "новые операции", "новых операций"])}
            </span>
          </div>
        ) : (
          <div className="font-display text-[28px] font-bold leading-tight tracking-[-0.02em]">Нового нет</div>
        )}
        <div className="mt-1.5 text-[13px] leading-snug text-dim">
          {[
            sum.matched ? `${sum.matched} уже у вас ${plural(sum.matched, ["внесена", "внесены", "внесено"])}` : "",
            sum.known ? `${sum.known} ${plural(sum.known, ["загружена", "загружены", "загружено"])} раньше` : "",
            sum.pairs ? `${sum.pairs} ${plural(sum.pairs, ["перевод", "перевода", "переводов"])} между своими счетами` : "",
          ]
            .filter(Boolean)
            .join(", ") || "всё в этих выписках новое"}
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <Figure label="Траты" value={rub(sum.expenseKop)} />
          <Figure label="Доход" value={rub(sum.incomeKop)} />
        </div>
      </Card>

      <Accounts {...p} after={after} />
      {batch.asks.length > 0 && <Asks {...p} />}
      <Buckets {...p} />

      {sum.old > 0 && (
        <Card className="!px-0 !py-4">
          <label className="flex cursor-pointer items-start justify-between gap-4">
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold">
                До {formatDateShort(batch.plans.find((x) => x.manualUntil)?.manualUntil ?? batch.plans[0].statement.to)} не внесено{" "}
                {sum.old}
              </span>
              <span className="mt-1 block text-[13px] leading-snug text-dim">
                {ops(sum.old)} на {rub(sum.oldKop)} из времени, когда вы вели учёт руками. Часть могла быть внесена другой
                суммой, поэтому сами не добавятся
              </span>
            </span>
            <input
              type="checkbox"
              checked={choices.includeOld}
              onChange={(e) => p.onOld(e.target.checked)}
              className="mt-0.5 h-6 w-6 shrink-0 accent-[var(--fin-accent)]"
              aria-label="Добавить и их"
            />
          </label>
        </Card>
      )}

      {batch.plans.some((x) => x.onlyInApp.length > 0) && <OnlyInApp batch={batch} state={state} />}
    </div>
  );
}

// Период пишем один раз наверху, если он у всех файлов общий
function commonPeriod(batch: Batch): string | null {
  const [first, ...rest] = batch.plans.map((x) => periodText(x.statement.from, x.statement.to));
  return first && rest.every((x) => x === first) ? first : null;
}

// Чего в выписке не хватает. Молчать об этом нельзя: остаток сойдётся, а операций
// не будет
function warnings(x: Plan, last: string): string[] {
  const { held, gaps, to } = x.statement;
  const out = [...(x.missed ? [x.missed] : []), ...(gaps ?? [])].map((g) =>
    g.kop === null
      ? `Нет выписки ${periodText(g.from, g.to)}. Догрузите её, иначе операции этих дней пропадут`
      : `Нет выписки ${periodText(g.from, g.to)}, а остаток за эти дни изменился на ${rub(g.kop)}. Догрузите её`
  );
  if (dayDiff(last, to) > WARN_DAYS) {
    out.push(`Выписка кончается ${formatDateShort(to)}, у других счетов ${formatDateShort(last)}. Догрузите свежую`);
  }
  if (held) {
    out.push(
      `Банк ещё не провёл ${ops(held.count)} на ${rub(held.kop)}. Из остатка они уже вычтены, а в список придут со следующей выпиской`
    );
  }
  return out;
}
const LATE_DAYS = 2;
const WARN_DAYS = 7; // отстала на пару дней, хватит подписи «сошлось на …»

// ----- Счета и файлы -----

function Accounts({ state, batch, choices, after, onAccount, onBalance }: ReviewProps & { after: Map<string, number> }) {
  const [open, setOpen] = useState<string | null>(null);
  const busy = new Set(batch.plans.map((x) => x.accountId));
  const period = commonPeriod(batch);
  const last = batch.plans.map((x) => x.statement.to).sort().slice(-1)[0];
  return (
    <Card className="!px-0 !pb-2 !pt-4">
      <div className="flex items-baseline justify-between px-5 pb-1">
        <span className="text-[15px] font-semibold">{batch.plans.length > 1 ? "Счета" : "Счёт"}</span>
        <span className="text-[13px] text-dim">станет</span>
      </div>
      {batch.plans.map((x) => {
        const st = x.statement;
        const isOpen = open === x.accountId;
        const fits = state.accounts.filter(
          (a) => (a.kind === "credit_card") === (st.kind === "credit_card") && (a.id === x.accountId || !busy.has(a.id))
        );
        const adding = x.rows.filter((r) => isAdding(r, choices)).length;
        const late = dayDiff(last, st.to) > LATE_DAYS;
        const note = [
          period ? "" : cap(periodText(st.from, st.to)),
          adding ? `новых ${adding}` : "нового нет",
          x.fresh ? "" : `узнано ${x.rows.filter((r) => r.status !== "new" && r.status !== "old").length}`,
        ]
          .filter(Boolean)
          .join(", ");
        return (
          <div key={x.accountId}>
            <button
              type="button"
              onClick={() => setOpen(isOpen ? null : x.accountId)}
              aria-expanded={isOpen}
              className="flex w-full items-center gap-3 px-5 py-2.5 text-left active:bg-inset"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-medium">
                  {x.account.name}
                  {x.fresh && <span className="badge badge-blue ml-2 align-middle">новый</span>}
                </span>
                <span className="block text-[13px] leading-snug text-dim">{cap(note)}</span>
              </span>
              <span className="shrink-0 text-right">
                <span className="block text-[16px] font-bold">{formatMoney(after.get(x.accountId) ?? 0)}</span>
                <span className={`block text-[12px] ${st.closingKop === null || late ? "text-dim" : "text-pos"}`}>
                  {st.closingKop !== null
                    ? late
                      ? `сошлось на ${formatDateShort(st.to)}`
                      : "как в банке"
                    : choices.balances?.[x.accountId]
                      ? "с ваших слов"
                      : "по операциям"}
                </span>
              </span>
            </button>
            {warnings(x, last).map((text) => (
              <p key={text} className="uved mb-2.5 px-3.5 py-2.5 text-[13px] leading-snug text-ink-2">
                {text}
              </p>
            ))}
            {st.closingKop === null && !isOpen && (
              <Balance
                value={choices.balances?.[x.accountId]?.value ?? after.get(x.accountId) ?? 0}
                typed={Boolean(choices.balances?.[x.accountId])}
                bank={BANK_NAME[st.bank]}
                onChange={(v) => onBalance(x.accountId, v)}
              />
            )}
            {isOpen && (
              <div className="px-5 pb-3 pt-1">
                <div className="mb-2 text-[12px] leading-snug text-dim">
                  Выписка {BANK_NAME[st.bank]}
                  {st.tail ? `, ${st.kind === "business" ? "расчётный " : ""}счёт на ··${st.tail}` : ""}, {ops(st.rows.length)}. К какому
                  счёту отнести
                </div>
                <div className="flex flex-wrap gap-2">
                  {fits.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => {
                        if (a.id !== x.accountId) onAccount(x.accountId, a.id);
                        setOpen(null);
                      }}
                      aria-pressed={a.id === x.accountId}
                      className={`min-h-[40px] px-3.5 text-[14px] font-medium ${a.id === x.accountId ? "k on chip" : "k chip"}`}
                    >
                      {a.name}
                    </button>
                  ))}
                  {!x.fresh && (
                    <button
                      type="button"
                      onClick={() => {
                        onAccount(x.accountId, "new");
                        setOpen(null);
                      }}
                      className="k btn-tint min-h-[40px] px-3.5 text-[14px]"
                    >
                      Новый счёт
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </Card>
  );
}

// Т-Банк остатка в справке не печатает. Показываем, сколько выходит по
// операциям, и даём вписать то, что видно в приложении банка
function Balance({ value, typed, bank, onChange }: { value: number; typed: boolean; bank: string; onChange: (v: number) => void }) {
  const pretty = (n: number) => {
    const [whole, kop] = Math.abs(n).toFixed(2).split(".");
    const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");
    return `${n < 0 ? "\u2212" : ""}${grouped}${kop === "00" ? "" : `,${kop}`}`;
  };
  const [draft, setDraft] = useState<string | null>(null);
  function commit() {
    const text = (draft ?? "").replace(/\s/g, "").replace(",", ".").replace("\u2212", "-");
    setDraft(null);
    const n = Number(text);
    if (text && Number.isFinite(n)) onChange(Math.round(n * 100) / 100);
  }
  return (
    <label className="uved mb-2.5 flex items-center justify-between gap-3 px-3.5 py-2.5">
      <span className="min-w-0">
        <span className="block text-[14px] leading-snug">Сейчас на карте</span>
        <span className="block text-[12px] leading-snug text-dim">
          {typed ? "запишется эта цифра" : `${bank} остаток в справке не печатает`}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1.5">
        <input
          type="text"
          inputMode="decimal"
          value={draft ?? pretty(value)}
          onFocus={(e) => {
            setDraft(typed ? pretty(value) : "");
            requestAnimationFrame(() => e.target.select());
          }}
          onChange={(e) => setDraft(e.target.value.replace(/[^\d.,\-\u2212\s]/g, ""))}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          placeholder={pretty(value)}
          className="field min-h-[40px] w-[112px] !bg-[var(--fin-card)] px-2.5 text-right text-[16px]"
        />
        <span className="text-[14px] text-dim">₽</span>
      </span>
    </label>
  );
}

// ----- Вопросы -----

const ASKS_SHOWN = 6;

// Кому в этой загрузке уже решили записать новый долг: им можно и возвращать
function newDebtors(choices: Choices): { lend: string[]; borrow: string[] } {
  const all = [...Object.values(choices.groups), ...Object.values(choices.rows)];
  const pick = (act: "lend" | "borrow") => all.flatMap((t) => (t.kind === "debt" && t.act === act ? [t.person] : []));
  return { lend: pick("lend"), borrow: pick("borrow") };
}

function Asks({ state, batch, choices, onGroup, onCredit }: ReviewProps) {
  // Ответы из файла стояли ещё до первого нажатия. Такие вопросы внизу, порядок
  // дальше не меняем, чтобы список не прыгал под рукой
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const given = useMemo(() => answeredAsks(batch, choices), [batch]);
  const fresh = batch.asks.filter((a) => !given.has(a.key));
  const ready = batch.asks.filter((a) => given.has(a.key));
  const [open, setOpen] = useState<string | null>(fresh[0]?.key ?? null);
  const [all, setAll] = useState(false);
  const [showReady, setShowReady] = useState(false);
  const shown = [...(all ? fresh : fresh.slice(0, ASKS_SHOWN)), ...(showReady ? ready : [])];
  const answered = useMemo(() => answeredAsks(batch, choices), [batch, choices]);
  const lent = useMemo(() => newDebtors(choices), [choices]);
  const many = batch.plans.length > 1;

  // у строк одного человека ответы бывают разные: аванс, долг, билеты
  function targetsOf(key: string): Target[] {
    const rows = batch.plans.flatMap((p) => p.rows).filter((r) => r.group === key && r.status === "new" && !r.sure);
    const out: Target[] = [];
    for (const r of rows) {
      const t = targetOf(r, choices);
      if (!out.some((x) => sameTarget(x, t))) out.push(t);
    }
    return out;
  }

  function answer(g: AskGroup, t: Target) {
    onGroup(g.key, t);
    // сразу к следующему без ответа
    const next = fresh.find((a) => a.key !== g.key && !answered.has(a.key));
    if (next && fresh.indexOf(next) >= ASKS_SHOWN) setAll(true);
    setOpen(next?.key ?? null);
  }

  return (
    <Card className="!px-0 !pb-2 !pt-4">
      <div className="flex items-baseline justify-between px-5 pb-1">
        <span className="text-[15px] font-semibold">Подскажите один раз</span>
        <span className="tnum text-[13px] text-dim">
          {answered.size} из {batch.asks.length}
        </span>
      </div>
      <p className="px-5 pb-2 text-[13px] leading-snug text-dim">
        {fresh.length
          ? "Дальше эти места и люди разложатся сами. Без ответа попадут туда, что справа"
          : "Ответы уже стоят, их можно проверить и поправить"}
      </p>
      {shown.map((g) => {
        const own = targetsOf(g.key);
        const t = own[0] ?? choices.groups[g.key] ?? g.target;
        const done = answered.has(g.key);
        const isOpen = open === g.key;
        const ask: Ask = {
          label: g.label,
          note: g.target.kind === "op" && g.target.note ? g.target.note : g.label,
          kind: g.kind,
          income: g.income,
          accountId: g.accountIds[0],
          count: g.count,
          kop: g.kop,
          first: g.first,
          suggested: g.target,
        };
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
                <span className="block text-[13px] leading-snug text-dim">
                  <span className={g.income ? "tnum text-pos" : "tnum"}>
                    {g.income ? "+" : "−"}
                    {rub(g.kop)}
                  </span>
                  {g.count > 1 ? `, ${g.count} ${plural(g.count, ["раз", "раза", "раз"])}` : ""}, {periodText(g.first, g.last)}
                  {many && `, ${g.accountIds.map((id) => accountName(state.accounts, id)).join(", ")}`}
                </span>
              </span>
              <TargetTag look={own.length > 1 ? { text: "По-разному" } : targetLook(t, state, choices.credits)} muted={!done} />
            </button>
            {isOpen && (
              <div className="px-5 pb-3 pt-1">
                <TargetPicker
                  state={state}
                  ask={ask}
                  value={done && own.length < 2 ? t : null}
                  credits={choices.credits ?? []}
                  lent={lent}
                  onPick={(x) => answer(g, x)}
                  onCredit={(d) => {
                    onCredit(d);
                    answer(g, { kind: "credit", creditId: d.id });
                  }}
                />
              </div>
            )}
          </div>
        );
      })}
      {!all && fresh.length > ASKS_SHOWN && (
        <button type="button" onClick={() => setAll(true)} className="btn-ghost w-full text-[15px]">
          Ещё {fresh.length - ASKS_SHOWN}
        </button>
      )}
      {ready.length > 0 && !showReady && (
        <button type="button" onClick={() => setShowReady(true)} className="btn-ghost w-full text-[15px]">
          Уже отвечено, {ready.length}
        </button>
      )}
    </Card>
  );
}

// ----- Что разложилось само -----

interface Bucket {
  key: string;
  title: string;
  note: string;
  rows: PlanRow[];
  kop: number;
}

function bucketsOf(batch: Batch, choices: Choices): Bucket[] {
  const map = new Map<string, Bucket>();
  for (const r of batch.plans.flatMap((x) => x.rows)) {
    if (!isAdding(r, choices)) continue;
    const t = targetOf(r, choices);
    let key = "";
    let title = "";
    let note = "";
    if (t.kind === "op") {
      key = `${t.type}|${t.category}`;
      title = t.category;
      if (t.category === "Платёж по кредиту") note = "кредит не заведён";
    } else if (t.kind === "transfer" || t.kind === "join") {
      key = "transfer";
      title = "Между своими счетами";
    } else if (t.kind === "sub") {
      key = "sub";
      title = "Подписки";
      note = "закроются";
    } else if (t.kind === "credit") {
      key = "credit";
      title = "Платежи по кредитам";
    } else if (t.kind === "debt") {
      key = "debt";
      title = "Долги";
    }
    const b = map.get(key) ?? { key, title, note, rows: [], kop: 0 };
    b.rows.push(r);
    b.kop += r.row.kop;
    map.set(key, b);
  }
  // перевод между счетами в сумме ничего не меняет, показываем его размах
  const size = (b: Bucket) => (b.key === "transfer" ? b.rows.reduce((s, r) => s + Math.abs(r.row.kop), 0) : Math.abs(b.kop));
  return [...map.values()].sort((a, b) => size(b) - size(a));
}

const ROWS_SHOWN = 30;

function Buckets({ state, batch, choices, onGroup, onRow, onCredit, onApart }: ReviewProps) {
  const buckets = useMemo(() => bucketsOf(batch, choices), [batch, choices]);
  const [open, setOpen] = useState<string | null>(null);
  const [limit, setLimit] = useState(ROWS_SHOWN);
  const [editing, setEditing] = useState<string | null>(null);
  const [single, setSingle] = useState(false);
  const lent = useMemo(() => newDebtors(choices), [choices]);
  const many = batch.plans.length > 1;
  const groupSize = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of batch.plans.flatMap((x) => x.rows)) {
      if (!r.pair && isAdding(r, choices)) m.set(r.group, (m.get(r.group) ?? 0) + 1);
    }
    return m;
  }, [batch, choices]);
  if (!buckets.length) return null;

  return (
    <Card className="!px-0 !pb-2 !pt-4">
      <div className="zag px-5 pb-1">Как разложится</div>
      <p className="px-5 pb-1 text-[13px] text-dim">Нажмите, чтобы посмотреть и поправить</p>
      {buckets.map((b) => {
        const isOpen = open === b.key;
        const between = b.key === "transfer";
        const rows = isOpen ? [...b.rows].sort((x, y) => (when(x) < when(y) ? 1 : -1)) : [];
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
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-medium leading-snug">{b.title}</span>
                <span className="block text-[13px] text-dim">
                  {ops(b.rows.length)}
                  {b.note ? `, ${b.note}` : ""}
                </span>
              </span>
              <span className={`tnum shrink-0 text-[15px] font-semibold ${!between && b.kop > 0 ? "text-pos" : ""}`}>
                {!between && b.kop > 0 ? "+" : ""}
                {rub(between ? b.rows.reduce((s, r) => s + Math.abs(r.row.kop), 0) : b.kop)}
              </span>
            </button>
            {isOpen && (
              <div className="uved mb-2 px-3 py-1">
                {rows.slice(0, limit).map((r) => {
                  const t = targetOf(r, choices);
                  const fixed = isFixed(r);
                  const isEdit = editing === r.row.key;
                  const size = groupSize.get(r.group) ?? 1;
                  const several = size > 1;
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
                          <span className="block truncate text-[14px]">{rowTitle(state, choices, r, t)}</span>
                          <span className="block truncate text-[12px] text-dim">
                            {formatDateShort(r.row.date)}
                            {r.row.time ? `, ${r.row.time.replace(":", ".")}` : ""}
                            {many && !between ? `, ${accountName(state.accounts, r.accountId)}` : ""}
                          </span>
                        </span>
                        <span className="tnum shrink-0 text-[14px]">{rub(r.row.kop)}</span>
                      </button>
                      {isEdit && (
                        <div className="px-3 pb-3 pt-1">
                          <div className="mb-2 break-words text-[12px] leading-snug text-dim">{r.row.text}</div>
                          {r.pair ? (
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-[13px] leading-snug text-ink-2">
                                Есть в обеих выписках, поэтому запись одна
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  onApart(r.row.key);
                                  setEditing(null);
                                }}
                                className="k btn-tint min-h-[36px] shrink-0 px-3 text-[13px]"
                              >
                                Это разные
                              </button>
                            </div>
                          ) : (
                            <>
                              {several && !fixed && (
                                <div className="mb-2.5 flex gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setSingle(false)}
                                    className={`min-h-[36px] px-3 text-[13px] ${single ? "k chip" : "k on chip"}`}
                                  >
                                    Все {size} отсюда
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setSingle(true)}
                                    className={`min-h-[36px] px-3 text-[13px] ${single ? "k on chip" : "k chip"}`}
                                  >
                                    Только эту
                                  </button>
                                </div>
                              )}
                              <TargetPicker
                                state={state}
                                ask={{
                                  label: r.about.label,
                                  note: t.kind === "op" && t.note ? t.note : r.about.label,
                                  kind: r.about.kind,
                                  income: r.row.kop > 0,
                                  accountId: r.accountId,
                                  count: single || fixed ? 1 : size,
                                  kop: single || fixed ? Math.abs(r.row.kop) : Math.abs(r.row.kop) * size,
                                  first: r.row.date,
                                }}
                                value={t}
                                credits={choices.credits ?? []}
                                lent={lent}
                                onPick={(x) => {
                                  if (single || fixed || !several) onRow(r.row.key, x);
                                  else onGroup(r.group, x);
                                  setEditing(null);
                                }}
                                onCredit={(d) => {
                                  onCredit(d);
                                  const x: Target = { kind: "credit", creditId: d.id };
                                  if (single || fixed || !several) onRow(r.row.key, x);
                                  else onGroup(r.group, x);
                                  setEditing(null);
                                }}
                              />
                            </>
                          )}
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

const when = (r: PlanRow) => `${r.row.date} ${r.row.time ?? ""}`;

function rowTitle(state: AppState, choices: Choices, r: PlanRow, t: Target): string {
  if (t.kind === "sub") return (state.recurring ?? []).find((x) => x.id === t.ruleId)?.title || r.about.label;
  if (t.kind === "credit") return creditName(t.creditId, state, choices.credits);
  if (t.kind === "debt") return `${DEBT_TEXT[t.act]}, ${t.person}`;
  if (t.kind === "transfer" || t.kind === "join") {
    const here = accountName(state.accounts, r.accountId);
    const there = accountName(state.accounts, t.otherId);
    return r.row.kop < 0 ? `${here} → ${there}` : `${there} → ${here}`;
  }
  return (t.kind === "op" && t.note) || r.about.label;
}

// ----- Записи, которых нет в выписках -----

function OnlyInApp({ batch, state }: { batch: Batch; state: AppState }) {
  const [open, setOpen] = useState(false);
  const list = batch.plans.flatMap((x: Plan) => x.onlyInApp.map((m) => ({ m, accountId: x.accountId })));
  return (
    <Card className="!px-0 !py-4">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-start justify-between gap-3 text-left"
      >
        <span className="min-w-0">
          <span className="block text-[15px] font-semibold">Есть у вас, нет в выписках, {list.length}</span>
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
          {list.map(({ m, accountId }) => (
            <div key={`${accountId}-${m.ref}`} className="flex items-center justify-between gap-3 py-1.5 text-[14px]">
              <span className="min-w-0 truncate">
                <span className="text-dim">{formatDateShort(m.date)}</span> {m.note || categoryShort(m.category) || "Перевод"}
                {batch.plans.length > 1 && <span className="text-dim">, {accountName(state.accounts, accountId)}</span>}
              </span>
              <span className="tnum shrink-0">{rub(m.kop)}</span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

export function AcceptBar({
  batch,
  choices,
  onAccept,
  onBack,
}: {
  batch: Batch;
  choices: Choices;
  onAccept: () => void;
  onBack: () => void;
}) {
  const rows = batch.plans.flatMap((x) => x.rows);
  const n = rows.filter((r) => isAdding(r, choices)).length;
  const left = batch.asks.length - answeredAsks(batch, choices).size;
  const links = rows.some((r) => r.status === "matched") || Object.keys(choices.balances ?? {}).length > 0;
  if (!n && !links) {
    return (
      <div className="list-niz px-4 pb-[max(14px,env(safe-area-inset-bottom))] pt-3">
        <button type="button" onClick={onBack} className="k k--i btn-primary min-h-[52px] w-full text-[16px]">
          Понятно
        </button>
      </div>
    );
  }
  return (
    <div className="list-niz px-4 pb-[max(14px,env(safe-area-inset-bottom))] pt-3">
      {left > 0 && (
        <div className="mb-2 text-center text-[13px] text-dim">Без ответа {left}, это можно поправить и потом</div>
      )}
      <div className="flex gap-2.5">
        <button type="button" onClick={onBack} className="k btn-quiet min-h-[52px] px-5 text-[16px]">
          Назад
        </button>
        <button type="button" onClick={onAccept} className="k k--i btn-primary min-h-[52px] flex-1 text-[16px]">
          {n ? `Добавить ${ops(n)}` : "Принять остаток"}
        </button>
      </div>
    </div>
  );
}
