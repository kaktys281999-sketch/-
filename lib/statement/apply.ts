// Запись загруженных выписок в данные и отмена загрузки.
import { Account, AppState, BankImport, BankRow, Credit, Debt, Operation, OpType, RecurringRule } from "../types";
import { activeReconciliation, debtOutstanding, reconcileAccount, subscriptionOpId } from "../calc";
import { addMonthsISO, generatePaymentDates, monthKeyFromISO, shiftMonth } from "../format";
import { dayDiff } from "./match";
import {
  bankOpId,
  Batch,
  Choices,
  isAdding,
  NewCredit,
  openDebts,
  OTHER_INCOME,
  plannedDay,
  Plan,
  PlanRow,
  refsOf,
  Target,
  targetOf,
} from "./plan";

const MISC = "Остальное / разное";
const toRub = (kop: number) => Math.round(kop) / 100;
const round2 = (x: number) => Math.round(x * 100) / 100;

export function newCredit(draft: NewCredit, now: number): Credit {
  const receivedDate = addMonthsISO(draft.first, -1);
  return {
    id: draft.id,
    name: draft.name,
    received: draft.received ?? round2(draft.payment * draft.count),
    receivedDate,
    payment: draft.payment,
    count: draft.count,
    paymentDates: generatePaymentDates(receivedDate, draft.count),
    accountId: draft.accountId,
    payments: [],
    updatedAt: now,
  };
}

export function applyPlan(state: AppState, plan: Plan, choices: Choices, now: number, importId: string): AppState {
  return applyBatch(state, { plans: [plan], asks: plan.asks }, choices, now, importId);
}

export function applyBatch(
  state: AppState,
  batch: Batch,
  choices: Choices,
  now: number,
  batchId: string
): AppState {
  // Счёт мог исчезнуть, пока владелец проверял список: такой файл пропускаем
  const plans = batch.plans.filter((p) => p.fresh || state.accounts.some((a) => a.id === p.accountId));
  if (!plans.length) return state;
  const opened = plans
    .filter((p) => !state.accounts.some((a) => a.id === p.accountId))
    .map((p): Account => ({ ...p.account, updatedAt: now }));
  const accounts = [...state.accounts, ...opened];
  const accountIds = new Set(accounts.map((a) => a.id));

  const ops = new Map(state.operations.map((o) => [o.id, o]));
  const credits = new Map((state.credits ?? []).map((c) => [c.id, c]));
  const debts = new Map((state.debts ?? []).map((d) => [d.id, d]));
  const rules = new Map((state.recurring ?? []).map((r) => [r.id, r]));
  const drafts = new Map((choices.credits ?? []).map((c) => [c.id, c]));
  const bankRows: Record<string, BankRow> = { ...(state.bankRows ?? {}) };
  const importId = new Map(plans.map((p, i) => [p.accountId, plans.length === 1 ? batchId : `${batchId}-${i + 1}`]));
  const count = new Map(plans.map((p) => [p.accountId, { added: 0, matched: 0, skipped: 0, credits: [] as string[] }]));

  const link = (r: PlanRow, to: string, extra: Partial<BankRow> = {}) => {
    bankRows[r.row.key] = { to, place: r.about.place, imp: importId.get(r.accountId)!, at: now, kop: r.row.kop, ...extra };
  };

  // По времени, а не по файлам: возврат долга ищет долг, взятый неделей раньше
  // с другой карты
  const when = (r: PlanRow) => `${r.row.date} ${r.row.time ?? "99:99"}`;
  const rows = plans
    .flatMap((p) => p.rows)
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (when(a.r) < when(b.r) ? -1 : when(a.r) > when(b.r) ? 1 : a.i - b.i))
    .map((x) => x.r);

  const months = monthsFor(rows, choices, rules, ops);

  for (const r of rows) {
    const n = count.get(r.accountId)!;
    if (r.status === "known" || r.status === "pair") continue;
    if (r.status === "matched") {
      link(r, r.refs.join(" "));
      n.matched++;
      continue;
    }
    if (!isAdding(r, choices)) {
      // не внесённое тогда не запоминаем: предложим снова, если попросят
      if (r.status === "old") continue;
      link(r, "");
      n.skipped++;
      continue;
    }
    const refs = write(r, targetOf(r, choices));
    link(r, refs.to, refs.extra);
    if (refs.extra.add) n.added++;
    else n.matched++;
  }

  // Запись одной строки. Возвращает ссылку на неё
  function write(r: PlanRow, t: Target): { to: string; extra: Partial<BankRow> } {
    const amount = toRub(Math.abs(r.row.kop));
    const { accountId } = r;
    const out = r.row.kop < 0;
    const common = { date: r.row.date, amount, ...(r.row.time ? { time: r.row.time } : {}), updatedAt: now };
    const id = bankOpId(r.row.key);
    const added = (to: string) => ({ to, extra: { add: true } });

    if (t.kind === "join") {
      const o = ops.get(t.opId);
      if (o && !o.deleted) {
        const { type, category, note, accountId: from, toAccountId } = o;
        ops.set(o.id, {
          ...o,
          type: "transfer",
          category: "",
          note: type === "transfer" ? note : "",
          accountId: out ? accountId : t.otherId,
          toAccountId: out ? t.otherId : accountId,
          updatedAt: now,
        });
        const prev = { type, category, note, accountId: from, ...(toAccountId ? { toAccountId } : {}) };
        return { to: `op:${o.id}`, extra: { prev } };
      }
      t = { kind: "transfer", otherId: t.otherId, note: "" };
    }
    if (t.kind === "credit") {
      let c = credits.get(t.creditId);
      const draft = c ? undefined : drafts.get(t.creditId);
      if (draft) {
        c = newCredit(draft, now);
        count.get(accountId)!.credits.push(c.id);
      }
      if (c && !c.deleted) {
        const payment = { id, date: r.row.date, amount, accountId };
        credits.set(c.id, { ...c, payments: [...c.payments.filter((p) => p.id !== id), payment], updatedAt: now });
        return added(`creditpay:${c.id}:${id}`);
      }
    }
    if (t.kind === "sub") {
      const rule = rules.get(t.ruleId);
      const month = t.month ?? months.get(r.row.key);
      const subId = subscriptionOpId(t.ruleId, month ?? "");
      const exists = ops.get(subId);
      if (rule && month && (!exists || exists.deleted)) {
        ops.set(subId, {
          ...common,
          id: subId,
          type: rule.type,
          category: rule.category,
          accountId,
          note: rule.title || rule.note || "",
          recurringId: rule.id,
        });
        return added(`op:${subId}`);
      }
      // за этот месяц уже оплачено, второй платёж ложится обычной тратой
      if (rule) t = { kind: "op", type: rule.type as "expense_personal", category: rule.category, note: rule.title || rule.note || "" };
    }
    if (t.kind === "debt") {
      const to = writeDebt(r, t, id, amount);
      if (to) return added(to);
      t = {
        kind: "op",
        type: "credit_loan",
        category: t.act === "repay" ? "Платёж по кредиту" : out ? "Дал в долг" : "Возврат долга мне",
        note: t.person,
      };
    }
    if (t.kind === "transfer" && accountIds.has(t.otherId) && t.otherId !== accountId) {
      ops.set(id, {
        ...common,
        id,
        type: "transfer",
        category: "",
        accountId: out ? accountId : t.otherId,
        toAccountId: out ? t.otherId : accountId,
        note: t.note,
      });
      return added(`op:${id}`);
    }
    // Обычная запись. Сюда же попадает цель, которой больше нет (удалили счёт)
    const plain =
      t.kind === "op"
        ? { type: t.type, category: t.category, note: t.note }
        : {
            type: (out ? "expense_personal" : "income") as OpType,
            category: out ? MISC : OTHER_INCOME,
            note: r.about.label,
          };
    ops.set(id, { ...common, id, accountId, ...plain });
    return added(`op:${id}`);
  }

  // Новый долг или платёж по открытому. Платёж больше остатка закрывает
  // следующие долги того же человека, хвост остаётся на последнем
  function writeDebt(r: PlanRow, t: Target & { kind: "debt" }, id: string, amount: number): string | null {
    const { accountId } = r;
    if (t.act === "lend" || t.act === "borrow") {
      const debt: Debt = {
        id,
        direction: t.act === "lend" ? "owed_to_me" : "i_owe",
        person: t.person,
        amount,
        date: r.row.date,
        accountId,
        note: "",
        payments: [],
        updatedAt: now,
      };
      debts.set(id, debt);
      return `debt:${id}`;
    }
    const list = openDebts([...debts.values()], t.act, t.person);
    if (!list.length) return null;
    const refs: string[] = [];
    let left = amount;
    list.forEach((d, i) => {
      if (left <= 0.005) return;
      const part = i === list.length - 1 ? left : Math.min(left, round2(debtOutstanding(d)));
      const pid = i ? `${id}-${i + 1}` : id;
      debts.set(d.id, {
        ...d,
        payments: [...d.payments.filter((p) => p.id !== pid), { id: pid, date: r.row.date, amount: round2(part), accountId }],
        updatedAt: now,
      });
      refs.push(`debtpay:${d.id}:${pid}`);
      left = round2(left - part);
    });
    return refs.join(" ");
  }

  // Вторая сторона переводов ссылается на ту же запись. Если первую решили не
  // добавлять, обе строки останутся неразобранными
  for (const r of rows) {
    if (r.status !== "pair" || !r.pair) continue;
    const lead = bankRows[r.pair.key];
    if (!lead || lead.off || !lead.to) continue;
    link(r, lead.to);
    count.get(r.accountId)!.matched++;
  }

  const next: AppState = {
    ...state,
    accounts,
    operations: [...ops.values()],
    credits: [...credits.values()],
    ...(state.debts || debts.size ? { debts: [...debts.values()] } : {}),
    bankRows,
    updatedAt: now,
  };

  // Остатки сверяем в конце, когда все переводы уже на месте. Старая выписка
  // более свежую сверку не сбивает.
  const records: BankImport[] = [];
  for (const p of plans) {
    const { statement: st, accountId } = p;
    const account = accounts.find((a) => a.id === accountId)!;
    const typed = st.closingKop === null ? choices.balances?.[accountId] : undefined;
    const closing = st.closingKop === null ? (typed?.value ?? null) : toRub(st.closingKop);
    // остатка на конец нет, но внутри периода банк его печатал: считаем от него
    const printed = closing === null ? st.printed : undefined;
    const known = printed ? toRub(printed.kop) : closing;
    const date = typed?.date ?? printed?.date ?? st.to;
    const current = activeReconciliation(account);
    const reconcile = known !== null && (!current || current.date <= date);
    if (reconcile) {
      const fields = reconcileAccount(next, accountId, known, date, now);
      next.accounts = next.accounts.map((a) => (a.id === accountId ? { ...a, ...fields, updatedAt: now } : a));
    }
    const n = count.get(accountId)!;
    records.push({
      id: importId.get(accountId)!,
      at: now,
      accountId,
      from: st.from,
      to: st.to,
      added: n.added,
      matched: n.matched,
      skipped: n.skipped,
      closing,
      ...(plans.length > 1 ? { batch: batchId } : {}),
      bank: st.bank,
      ...(st.tail ? { tail: st.tail } : {}),
      ...(n.credits.length ? { credits: n.credits } : {}),
      ...(opened.some((a) => a.id === accountId) ? { opened: true } : {}),
      ...(reconcile
        ? {
            before: {
              baseBalance: account.baseBalance,
              ...(account.reconciled ? { reconciled: account.reconciled } : {}),
            },
          }
        : {}),
      updatedAt: now,
    });
  }
  next.bankImports = [...(state.bankImports ?? []), ...records];
  return next;
}

// Владелец сказал «это аренда» про все платежи человеку. Месяц берём по дню:
// платёж ближе всех к сроку закрывает этот срок, 30 ноября это уже декабрь.
// Кому срока не хватило, ложится обычной тратой.
function monthsFor(
  rows: PlanRow[],
  choices: Choices,
  rules: ReadonlyMap<string, RecurringRule>,
  ops: ReadonlyMap<string, Operation>
): Map<string, string> {
  const options: { key: string; id: string; month: string; days: number }[] = [];
  for (const r of rows) {
    if (!isAdding(r, choices)) continue;
    const t = targetOf(r, choices);
    const rule = t.kind === "sub" && !t.month ? rules.get(t.ruleId) : undefined;
    if (!rule) continue;
    const at = monthKeyFromISO(r.row.date);
    for (const month of [shiftMonth(at, -1), at, shiftMonth(at, 1)]) {
      const id = subscriptionOpId(rule.id, month);
      const paid = ops.get(id);
      const days = Math.abs(dayDiff(r.row.date, plannedDay(rule, month)));
      if ((!paid || paid.deleted) && days <= 20) options.push({ key: r.row.key, id, month, days });
    }
  }
  const out = new Map<string, string>();
  const closed = new Set<string>();
  for (const o of options.sort((x, y) => x.days - y.days)) {
    if (out.has(o.key) || closed.has(o.id)) continue;
    out.set(o.key, o.month);
    closed.add(o.id);
  }
  return out;
}

// ----- Отмена -----

const batchOf = (i: BankImport) => i.batch ?? i.id;

// Последняя действующая загрузка: отменить можно только её, иначе остатки более
// поздних потеряли бы опору
export function lastImport(state: AppState, accountId?: string): BankImport | undefined {
  return (state.bankImports ?? [])
    .filter((i) => !i.undone && (!accountId || i.accountId === accountId))
    .sort((a, b) => b.at - a.at || (a.to < b.to ? 1 : -1))[0];
}

// Загрузки для списка: файлы, выбранные вместе, одной строкой
export interface LoadedBatch {
  id: string;
  at: number;
  imports: BankImport[];
}
export function loadedBatches(state: AppState): LoadedBatch[] {
  const map = new Map<string, LoadedBatch>();
  for (const i of state.bankImports ?? []) {
    if (i.undone) continue;
    const id = batchOf(i);
    const b = map.get(id) ?? { id, at: i.at, imports: [] };
    b.imports.push(i);
    map.set(id, b);
  }
  return [...map.values()].sort((a, b) => b.at - a.at);
}

// id любой загрузки из пачки или самой пачки, отменяется вся пачка
export function undoImport(state: AppState, id: string, now: number): AppState {
  const named = (state.bankImports ?? []).find((i) => i.id === id || i.batch === id);
  if (!named) return state;
  const batch = batchOf(named);
  const list = (state.bankImports ?? []).filter((i) => batchOf(i) === batch && !i.undone);
  if (!list.length) return state;
  const ids = new Set(list.map((i) => i.id));

  const gone = new Set<string>(); // ссылки на записи, которых больше нет
  const restore = new Map<string, NonNullable<BankRow["prev"]>>();
  const bankRows: Record<string, BankRow> = {};
  for (const [key, l] of Object.entries(state.bankRows ?? {})) {
    if (!ids.has(l.imp) || l.off) {
      bankRows[key] = l;
      continue;
    }
    bankRows[key] = { ...l, off: true, at: now };
    if (l.add) refsOf(l).forEach((ref) => gone.add(ref));
    if (l.prev && l.to.startsWith("op:")) restore.set(l.to.slice(3), l.prev);
  }
  // связи других загрузок с убранными записями тоже теряют смысл
  for (const [key, l] of Object.entries(bankRows)) {
    if (!l.off && l.to && refsOf(l).every((ref) => gone.has(ref))) bankRows[key] = { ...l, off: true, at: now };
  }

  const paysOf = (kind: "creditpay" | "debtpay", owner: string) => {
    const prefix = `${kind}:${owner}:`;
    return new Set([...gone].filter((ref) => ref.startsWith(prefix)).map((ref) => ref.slice(prefix.length)));
  };
  const operations = state.operations.map((o): Operation => {
    if (gone.has(`op:${o.id}`)) return o.deleted ? o : { ...o, deleted: true, updatedAt: now };
    const prev = restore.get(o.id);
    if (!prev || o.deleted || o.type !== "transfer") return o;
    const { toAccountId: _other, ...rest } = o;
    return { ...rest, ...prev, updatedAt: now };
  });
  const made = new Set(list.flatMap((i) => i.credits ?? []));
  const credits = (state.credits ?? []).map((c): Credit => {
    if (made.has(c.id)) return { ...c, deleted: true, payments: [], updatedAt: now };
    const pays = paysOf("creditpay", c.id);
    return pays.size ? { ...c, payments: c.payments.filter((p) => !pays.has(p.id)), updatedAt: now } : c;
  });
  const debts = state.debts?.map((d): Debt => {
    if (gone.has(`debt:${d.id}`)) return { ...d, deleted: true, updatedAt: now };
    const pays = paysOf("debtpay", d.id);
    return pays.size ? { ...d, payments: d.payments.filter((p) => !pays.has(p.id)), updatedAt: now } : d;
  });

  const byAccount = new Map(list.map((i) => [i.accountId, i]));
  let accounts = state.accounts.map((a): Account => {
    const imp = byAccount.get(a.id);
    // остаток возвращаем, только если после загрузки счёт заново не сверяли
    if (!imp?.before || a.reconciled?.at !== imp.at) return a;
    const { reconciled: _set, ...rest } = a;
    return {
      ...rest,
      baseBalance: imp.before.baseBalance,
      ...(imp.before.reconciled ? { reconciled: imp.before.reconciled } : {}),
      updatedAt: now,
    };
  });

  // счёт, который завела сама загрузка, убираем, если им больше не пользовались
  const deletedAccountIds = { ...(state.deletedAccountIds ?? {}) };
  for (const i of list) {
    if (!i.opened || accounts.length <= 1) continue;
    const used =
      operations.some((o) => !o.deleted && (o.accountId === i.accountId || o.toAccountId === i.accountId)) ||
      credits.some((c) => !c.deleted && (c.accountId === i.accountId || c.payments.some((p) => p.accountId === i.accountId))) ||
      (debts ?? []).some((d) => !d.deleted && (d.accountId === i.accountId || d.payments.some((p) => p.accountId === i.accountId)));
    if (used) continue;
    accounts = accounts.filter((a) => a.id !== i.accountId);
    deletedAccountIds[i.accountId] = now;
  }

  return {
    ...state,
    accounts,
    operations,
    credits,
    ...(debts ? { debts } : {}),
    ...(Object.keys(deletedAccountIds).length ? { deletedAccountIds } : {}),
    bankRows,
    bankImports: (state.bankImports ?? []).map((i) => (ids.has(i.id) ? { ...i, undone: true, updatedAt: now } : i)),
    updatedAt: now,
  };
}

// Для подсказок «Сводки»: за какой день есть учёт
export function accountedUntil(state: AppState): string | null {
  let last = "";
  for (const o of state.operations) {
    if (!o.deleted && !o.recurringId && o.date > last) last = o.date;
  }
  for (const i of state.bankImports ?? []) if (!i.undone && i.to > last) last = i.to;
  return last || null;
}
