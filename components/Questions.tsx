"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { AppState, Operation } from "@/lib/types";
import { TYPES } from "@/lib/categories";
import { categoryShort } from "@/lib/categoryStyle";
import { formatDateShort, formatMoney, plural } from "@/lib/format";
import { Answer, CashGap, cashGap, Question, QuestionItem, questionsOf, waitingCount } from "@/lib/statement/questions";
import { manualEra, NewCredit, Target } from "@/lib/statement/plan";
import { Card, NumberInput } from "./ui";
import { accountName, ops, periodText, rub, sameTarget, targetLook, TargetTag } from "./statement/parts";
import { Ask, TargetPicker } from "./statement/TargetPicker";

// Вопросы про операции, которые приложение не поняло. Открыт всегда один, после ответа
// открывается следующий. Ответ можно дать сразу про все строки или только про отмеченные.
const ROWS_SHOWN = 5;
const firstName = (label: string) => label.replace(/ \p{Lu}\.$/u, "");

export function QuestionsSheet({ onClose }: { onClose: () => void }) {
  const { state, answerQuestions, addOperation, deleteOperation } = useStore();
  const all = useMemo(() => questionsOf(state), [state]);
  const gap = useMemo(() => cashGap(state), [state]);
  // порядок держим тот, что был при открытии: список не должен прыгать под рукой
  const order = useRef<string[]>([]);
  for (const q of all) if (!order.current.includes(q.key)) order.current.push(q.key);
  const list = [...all].sort((a, b) => order.current.indexOf(a.key) - order.current.indexOf(b.key));
  const [open, setOpen] = useState<string | null>(list[0]?.key ?? null);
  const [last, setLast] = useState<{ text: string; undo: () => void } | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const moved = useRef(false); // к вопросу подводим после ответа, а не при открытии окна

  const waiting = list.filter((q) => q.waiting);
  const twice = list.filter((q) => !q.waiting && q.items[0].twin);
  const check = list.filter((q) => !q.waiting && !q.items[0].twin && !q.old);
  const old = list.filter((q) => q.old);

  // Следующий вопрос после этого, по кругу
  function next(key: string) {
    const i = list.findIndex((q) => q.key === key);
    const after = [...list.slice(i + 1), ...list.slice(0, Math.max(0, i))].filter((q) => q.key !== key);
    moved.current = true;
    setOpen(after[0]?.key ?? null);
  }

  // Всё, что добавлено галочкой, можно убрать разом
  function dropOld() {
    const keys = old.flatMap((q) => q.items.map((i) => i.key));
    const undo = answerQuestions([{ keys, answer: { kind: "skip" } }]);
    setLast({
      text: `Убрано, ${ops(keys.length)}`,
      undo: () => {
        undo();
        setLast(null);
      },
    });
    setOpen(list.find((q) => !q.old)?.key ?? null);
  }

  function give(q: Question, parts: { keys: string[]; answer: Answer | null }[], draft?: NewCredit) {
    const n = parts.reduce((s, p) => s + p.keys.length, 0);
    const undo = answerQuestions(parts, draft);
    setLast({
      text: `Записано. ${q.label}, ${ops(n)}`,
      undo: () => {
        undo();
        setLast(null);
        setOpen(q.key);
      },
    });
    // ответили не про все строки, вопрос остаётся открытым
    if (n >= q.items.length) next(q.key);
  }

  useEffect(() => {
    if (!open || !moved.current) return;
    moved.current = false;
    scroll.current?.querySelector(`[data-q="${CSS.escape(open)}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [open]);

  const block = (title: string, text: string, items: Question[], action?: React.ReactNode) =>
    items.length > 0 && (
      <Card className="!px-0 !pb-2 !pt-4">
        <div className="flex items-baseline justify-between px-5 pb-1">
          <span className="zag">{title}</span>
          <span className="tnum text-[13px] text-dim">{items.length}</span>
        </div>
        <p className="px-5 pb-2 text-[13px] leading-snug text-dim">{text}</p>
        {action}
        {items.map((q) => (
          <div key={q.key} data-q={q.key} className="scroll-mt-2">
            <button
              type="button"
              onClick={() => setOpen(open === q.key ? null : q.key)}
              aria-expanded={open === q.key}
              className="flex w-full items-center gap-3 px-5 py-2.5 text-left active:bg-inset"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[16px] font-bold tracking-[-0.01em]">{q.label}</span>
                <span className="block text-[13px] leading-snug text-dim">
                  <span className={q.income ? "tnum text-pos" : "tnum"}>
                    {q.income ? "+" : "−"}
                    {rub(q.kop)}
                  </span>
                  {q.items.length > 1 ? `, ${q.items.length} ${plural(q.items.length, ["раз", "раза", "раз"])}` : ""}, {periodText(q.first, q.last)}
                </span>
              </span>
              {open !== q.key && <Tag q={q} state={state} />}
            </button>
            {open === q.key && <Open key={`${q.key}|${q.items.length}`} q={q} state={state} onGive={(parts, draft) => give(q, parts, draft)} onSkip={() => next(q.key)} />}
          </div>
        ))}
      </Card>
    );

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center md:items-center" role="dialog" aria-modal="true" aria-label="Вопросы">
      <button type="button" aria-label="Закрыть" onClick={onClose} className="podlozhka absolute inset-0" />
      <div className="list-sverhu animate-sheet relative flex h-[100dvh] w-full flex-col md:h-[90vh] md:max-w-xl md:overflow-hidden">
        <div className="flex items-center justify-between px-4 pb-2 pt-[max(14px,env(safe-area-inset-top))]">
          <span className="font-display text-[19px] font-bold tracking-[-0.02em]">Что это было</span>
          <button type="button" onClick={onClose} className="btn-ghost min-h-[40px] px-3 text-[15px]">
            Закрыть
          </button>
        </div>
        <div ref={scroll} className="flex-1 space-y-4 overflow-y-auto px-4 pb-6">
          {block("Ждут ответа", "В доходы и траты эти операции пока не вошли. Остатки на счетах верные", waiting)}
          {block("Внесено дважды", "Похожая запись у вас уже была, вы вносили её сами", twice)}
          {block("Записано наугад", "Приложение не знало, что это, и положило в «Остальное» или «Прочий доход»", check)}
          {gap && (
            <Cash
              key={gap.amount}
              gap={gap}
              onGive={(op) => {
                const id = addOperation(op);
                setLast({
                  text: `Записано. Наличные, ${categoryShort(op.category).toLowerCase()}`,
                  undo: () => {
                    deleteOperation(id);
                    setLast(null);
                  },
                });
              }}
            />
          )}
          {block("Добавлено галочкой", `Это время до ${formatDateShort(manualEra(state) ?? "")}, когда вы вели учёт сами и эти операции не внесли`, old, old.length > 1 && (
            <div className="px-5 pb-2 pt-1">
              <button type="button" onClick={dropOld} className="k btn-tint min-h-[40px] px-3.5 text-[14px]">
                Убрать все, {ops(old.reduce((s, q) => s + q.items.length, 0))}
              </button>
            </div>
          ))}
          {!list.length && !gap && (
            <Card>
              <p className="py-10 text-center text-[15px] text-dim">Вопросов нет, всё понятно</p>
            </Card>
          )}
        </div>
        {last && (
          <div className="list-niz flex items-center justify-between gap-3 px-5 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 text-[14px]" role="status">
            <span className="min-w-0 truncate">{last.text}</span>
            <button type="button" onClick={last.undo} className="slovo shrink-0 text-[15px]">
              Вернуть
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// Наличные, которые ушли или появились без записи. Можно разложить по частям: записал
// одну, вопрос остаётся про остаток
function Cash({ gap, onGive }: { gap: CashGap; onGive: (op: Omit<Operation, "id">) => void }) {
  const income = gap.amount > 0;
  const total = Math.abs(gap.amount);
  const [sum, setSum] = useState(total);
  const [note, setNote] = useState("");
  const [date, setDate] = useState(gap.date);
  const types = TYPES.filter((t) => (income ? t.type === "income" : t.type === "expense_personal" || t.type === "expense_work"));
  const amount = Math.min(total, Math.max(0, sum));
  return (
    <Card className="!px-0 !pb-4 !pt-4">
      <div className="px-5">
        <div className="zag">{income ? "Появились наличные" : "Наличные ушли без записи"}</div>
        <div className="num mt-2 text-[34px] leading-none">{formatMoney(total)}</div>
        <p className="mt-2 text-[13px] leading-snug text-dim">
          {income
            ? "На руках больше, чем по записям. Кто дал? Можно записать по частям"
            : "На руках меньше, чем по записям. На что ушли? Можно записать по частям, остаток от этого не изменится"}
        </p>
        <div className="mt-3 grid grid-cols-2 gap-2.5">
          <label className="block text-[13px] text-dim">
            Сколько, ₽
            <NumberInput value={sum} onCommit={(n) => setSum(Math.min(total, Math.max(0, n)))} className="field mt-1 min-h-[44px] w-full px-3 text-[16px]" />
          </label>
          <label className="block text-[13px] text-dim">
            Когда
            <input
              type="date"
              value={date}
              max={gap.date}
              onChange={(e) => e.target.value && setDate(e.target.value > gap.date ? gap.date : e.target.value)}
              className="field mt-1 min-h-[44px] w-full px-3 text-[16px]"
            />
          </label>
        </div>
        <label className="mt-2.5 block text-[13px] text-dim">
          {income ? "От кого или за что" : "На что"}
          <input
            value={note}
            onChange={(e) => setNote(e.target.value.slice(0, 120))}
            placeholder={income ? "" : "не помню"}
            className="field mt-1 min-h-[44px] w-full px-3 text-[16px]"
          />
        </label>
        <div className="mt-3 flex flex-wrap gap-2">
          {types.flatMap((t) =>
            t.categories.map((c) => (
              <button
                key={c.name}
                type="button"
                disabled={!amount}
                onClick={() => onGive({ date, type: t.type, category: c.name, amount, accountId: gap.accountId, note: note.trim() || "Наличные без записи" })}
                className="k chip min-h-[40px] max-w-full truncate px-3.5 text-[14px] font-medium"
              >
                {categoryShort(c.name)}
              </button>
            ))
          )}
        </div>
      </div>
    </Card>
  );
}

function Tag({ q, state }: { q: Question; state: AppState }) {
  if (q.items[0].twin) return q.waiting ? <TargetTag look={{ text: "Уже внесено?" }} muted /> : null;
  if (q.waiting) return q.guess ? <TargetTag look={targetLook(q.guess, state)} muted /> : null;
  const now = q.items[0].now;
  const same = now && q.items.every((i) => sameTarget(i.now, now));
  return <TargetTag look={same ? targetLook(now, state) : { text: "По-разному" }} muted />;
}

// Раскрытый вопрос
function Open({
  q,
  state,
  onGive,
  onSkip,
}: {
  q: Question;
  state: AppState;
  onGive: (parts: { keys: string[]; answer: Answer | null }[], draft?: NewCredit) => void;
  onSkip: () => void;
}) {
  const many = q.items.length > 1;
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [all, setAll] = useState(false);
  // есть повтор, догадка или операция старая, тогда ответ почти всегда один, остальное по
  // нажатию
  const simple = Boolean(q.items[0].twin) || Boolean(q.old) || Boolean(q.guess);
  const [more, setMore] = useState(!simple);
  const own = q.items[0].now;
  const suggested = q.guess?.kind === "op" ? q.guess.note : own?.kind === "op" ? own.note : "";
  const plain = q.name ?? (q.kind === "person" ? firstName(q.label) : q.label);
  const [note, setNote] = useState(suggested && suggested !== q.label ? suggested : plain);
  const picked = q.items.filter((i) => !off.has(i.key));
  const keys = picked.map((i) => i.key);
  const twins = picked.filter((i) => i.twin);
  const sum = picked.reduce((s, i) => s + Math.abs(i.kop), 0);
  const dates = picked.map((i) => i.date).sort();
  const shown = all ? q.items : q.items.slice(0, ROWS_SHOWN);

  const toggle = (key: string) =>
    setOff((s) => {
      const n = new Set(s);
      if (!n.delete(key)) n.add(key);
      return n;
    });

  const ask: Ask = {
    label: q.label,
    note: note.trim(),
    kind: q.kind,
    income: q.income,
    accountId: picked[0]?.accountId ?? q.items[0].accountId,
    count: Math.max(1, picked.length),
    kop: sum,
    first: dates[0] ?? q.first,
    suggested: q.guess,
  };
  const pick = (t: Target) => keys.length && onGive([{ keys, answer: t }]);
  const guess = q.guess ?? null;
  const named = (t: Target): Target => (t.kind === "op" ? { ...t, note: note.trim() } : t);
  const field = (
    <label className="block text-[13px] text-dim">
      {q.income ? "От кого или за что" : "На что"}
      <input
        value={note}
        onChange={(e) => setNote(e.target.value.slice(0, 120))}
        className="field mt-1 min-h-[44px] w-full px-3 text-[16px]"
      />
    </label>
  );
  // подпись нужна и догадке: «Проектные выплаты» без имени заказчика ничего не скажут
  const signed = !twins.length && guess?.kind === "op";

  return (
    <div className="space-y-3 px-5 pb-4 pt-1">
      <div className="uved px-3 py-1.5">
        {shown.map((i) => (
          <Row key={i.key} i={i} state={state} many={many} on={!off.has(i.key)} onToggle={() => toggle(i.key)} />
        ))}
        {(q.items.length > shown.length || many) && (
          <div className="flex items-center justify-between gap-3 px-1 pb-1 pt-1.5 text-[14px]">
            {q.items.length > shown.length ? (
              <button type="button" onClick={() => setAll(true)} className="slovo min-h-[36px]">
                Ещё {q.items.length - shown.length}
              </button>
            ) : (
              <span />
            )}
            {many && (
              <button
                type="button"
                onClick={() => {
                  setAll(true);
                  setOff(off.size ? new Set() : new Set(keys));
                }}
                className="slovo min-h-[36px]"
              >
                {off.size ? "Отметить все" : "Снять все"}
              </button>
            )}
          </div>
        )}
      </div>

      {signed && field}
      {keys.length > 0 && (twins.length > 0 || q.old || guess) && (
        <button
          type="button"
          onClick={() => (twins.length ? onGive(byTwin(twins)) : guess ? pick(named(guess)) : pick({ kind: "skip" }))}
          className="k k--i btn-primary min-h-[48px] w-full px-4 text-[15px]"
        >
          {twins.length ? (q.waiting ? "Да, это уже внесено" : "Да, убрать повтор") : guess ? `Да, ${guessText(guess, state)}` : "Убрать из учёта"}
        </button>
      )}
      {!more && (
        <div className="flex gap-1">
          <button type="button" onClick={() => setMore(true)} className="btn-ghost !min-h-[40px] px-3 text-[14px]">
            {twins.length ? "Нет, это разное" : q.old && !guess ? "Нет, оставить" : "Нет, другое"}
          </button>
          <button type="button" onClick={onSkip} className="btn-ghost !min-h-[40px] px-3 text-[14px]">
            Пропустить
          </button>
        </div>
      )}

      {more && (
        <>
          {!signed && field}
          {keys.length > 0 ? (
            <TargetPicker
              key={`${q.key}|${state.debts?.length ?? 0}`}
              state={state}
              ask={ask}
              value={!q.waiting && own && picked.every((i) => sameTarget(i.now, own)) ? own : null}
              credits={[]}
              lent={NOBODY}
              onPick={pick}
              onCredit={(draft) => onGive([{ keys, answer: { kind: "credit", creditId: draft.id } }], draft)}
            />
          ) : (
            <p className="text-[14px] text-dim">Отметьте операции, про которые ответ</p>
          )}
          <div className="flex gap-2">
            {!q.waiting && keys.length > 0 && (
              <button type="button" onClick={() => onGive([{ keys, answer: null }])} className="k btn-tint min-h-[40px] px-3.5 text-[14px]">
                Записано верно
              </button>
            )}
            <button type="button" onClick={onSkip} className="btn-ghost !min-h-[40px] px-3 text-[14px]">
              Пропустить
            </button>
          </div>
        </>
      )}
    </div>
  );
}
const NOBODY = { lend: [], borrow: [] };

function Row({ i, state, many, on, onToggle }: { i: QuestionItem; state: AppState; many: boolean; on: boolean; onToggle: () => void }) {
  const account = accountName(state.accounts, i.accountId);
  const body = (
    <>
      <span className="min-w-0 flex-1 text-[14px] leading-snug">
        {formatDateShort(i.date)}
        {!many && i.time ? `, ${i.time.replace(":", ".")}` : ""}
        {i.twin ? (
          <span className="block text-[13px] text-dim">
            у вас «{i.twin.text}», {formatDateShort(i.twin.date)}
          </span>
        ) : (
          <span className="text-dim">, {account}</span>
        )}
      </span>
      <span className="tnum shrink-0 text-[14px] font-semibold">{rub(i.kop)}</span>
    </>
  );
  if (!many) return <div className="flex items-center gap-3 px-1 py-1.5">{body}</div>;
  return (
    <label className="flex min-h-[40px] cursor-pointer items-center gap-3 px-1 py-1.5">
      <input type="checkbox" checked={on} onChange={onToggle} className="k-kletka shrink-0" />
      {body}
    </label>
  );
}

// У каждой строки своя запись, поэтому и ответ у каждой свой
function byTwin(items: QuestionItem[]): { keys: string[]; answer: Answer }[] {
  return items.map((i) => ({ keys: [i.key], answer: { kind: "same", refs: i.twin!.refs } }));
}

function guessText(t: Target, state: AppState): string {
  if (t.kind === "op") return t.category === "Остальное / разное" ? t.note.toLowerCase() : categoryShort(t.category).toLowerCase();
  if (t.kind === "transfer") return `перевод, ${accountName(state.accounts, t.otherId)}`;
  const s = targetLook(t, state).text;
  return s ? s[0].toLowerCase() + s.slice(1) : "";
}

// Вход в вопросы на «Сводке». Пока операции ждут ответа, итоги месяца неполные, и об
// этом надо сказать прямо
export function QuestionsCard({ state, onOpen }: { state: AppState; onOpen: () => void }) {
  const n = waitingCount(state);
  const check = useMemo(() => (n ? 0 : questionsOf(state).length + Number(Boolean(cashGap(state)))), [state, n]);
  if (!n && !check) return null;
  return (
    <div className="card flex items-center justify-between gap-3 p-4 md:col-span-2">
      <span className="min-w-0">
        <span className="block text-[15px] font-semibold leading-snug">
          {n ? `${ops(n)} ${plural(n, ["ждёт", "ждут", "ждут"])} ответа` : `${check} ${plural(check, ["вопрос", "вопроса", "вопросов"])} по записанному`}
        </span>
        <span className="mt-0.5 block text-[13px] leading-snug text-dim">
          {n ? "В доходы и траты пока не вошли" : "Приложение не знало, что это, и записало наугад"}
        </span>
      </span>
      <button type="button" onClick={onOpen} className="k k--i btn-primary shrink-0 px-4 text-[15px]">
        {n ? "Ответить" : "Разобрать"}
      </button>
    </div>
  );
}
