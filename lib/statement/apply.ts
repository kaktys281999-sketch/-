// Запись загруженных выписок в данные и отмена загрузки.
import { Account, AppState, BankImport, BankRow, Credit, Debt, Operation } from "../types";
import { activeReconciliation, currentBalance, reconcileAccount } from "../calc";
import { monthsFor, openLedger, toRub } from "./ledger";
import { Batch, Choices, isAdding, isWaiting, Plan, PlanRow, refsOf, targetOf } from "./plan";

export { newCredit } from "./ledger";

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
  const ledger = openLedger(state, accounts, choices.credits ?? [], now);
  const bankRows: Record<string, BankRow> = { ...(state.bankRows ?? {}) };
  const importId = new Map(plans.map((p, i) => [p.accountId, plans.length === 1 ? batchId : `${batchId}-${i + 1}`]));
  const count = new Map(plans.map((p) => [p.accountId, { added: 0, matched: 0, skipped: 0, asked: 0, credits: [] as string[] }]));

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

  const months = monthsFor(
    rows.flatMap((r) => {
      const t = isAdding(r, choices) ? targetOf(r, choices) : null;
      return t?.kind === "sub" && !t.month ? [{ key: r.row.key, date: r.row.date, ruleId: t.ruleId }] : [];
    }),
    ledger
  );

  for (const r of rows) {
    const n = count.get(r.accountId)!;
    if (r.status === "known" || r.status === "pair") continue;
    if (r.status === "matched") {
      link(r, r.refs.join(" "));
      n.matched++;
      continue;
    }
    // Непонятное не записываем, а запоминаем вопросом (questions.ts). Остаток от
    // этого не страдает, его назвал банк
    if (isWaiting(r, choices)) {
      link(r, "", { ask: { acc: r.accountId, label: r.about.label, kind: r.about.kind, guess: r.target } });
      n.asked++;
      continue;
    }
    if (!isAdding(r, choices)) {
      // не внесённое тогда не запоминаем: предложим снова, если попросят
      if (r.status === "old") continue;
      link(r, "");
      n.skipped++;
      continue;
    }
    const { key, date, time, kop } = r.row;
    const before = ledger.opened.length;
    const refs = ledger.write({ key, date, time, kop, accountId: r.accountId, label: r.about.label }, targetOf(r, choices), months.get(key));
    n.credits.push(...ledger.opened.slice(before));
    link(r, refs.to, refs.extra);
    if (refs.extra.add) n.added++;
    else n.matched++;
    // первая сторона этого перевода ждала ответа с прошлой загрузки
    const first = r.settles ? bankRows[r.settles] : undefined;
    if (r.settles && first) bankRows[r.settles] = { ...first, to: refs.to, ok: true, at: now };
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

  const next: AppState = { ...ledger.into(state), accounts, bankRows, updatedAt: now };

  // Остатки сверяем в конце, когда все переводы уже на месте. Старая выписка
  // более свежую сверку не сбивает.
  const records: BankImport[] = [];
  for (const p of plans) {
    const { statement: st, accountId } = p;
    const account = accounts.find((a) => a.id === accountId)!;
    const typed = st.closingKop === null ? choices.balances?.[accountId] : undefined;
    const closing = st.closingKop === null ? (typed?.value ?? null) : toRub(st.closingKop);
    const current = activeReconciliation(account);
    // Остатка на конец нет, но внутри периода банк его печатал. Дальше считаем по
    // строкам самой выписки, среди них есть и те, что ещё ждут ответа
    const after = (day: string, rows: PlanRow[]) => rows.reduce((sum, r) => sum + (r.row.date > day ? r.row.kop : 0), 0);
    const waiting = p.rows.filter((r) => isWaiting(r, choices));
    const counted =
      closing !== null
        ? null
        : st.printed
          ? st.printed.kop + after(st.printed.date, p.rows)
          : waiting.length
            ? Math.round(currentBalance(next, accountId) * 100) + after(current?.date ?? "", waiting)
            : null;
    const known = counted === null ? closing : toRub(counted);
    const date = typed?.date ?? st.to;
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
      ...(n.asked ? { asked: n.asked } : {}),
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
  // связи других загрузок с убранными записями тоже теряют смысл, а строка, за которую
  // ответила эта загрузка, снова ждёт ответа
  for (const [key, l] of Object.entries(bankRows)) {
    if (l.off || !l.to || !refsOf(l).every((ref) => gone.has(ref))) continue;
    if (l.ask) {
      const { ok: _answered, ...rest } = l;
      bankRows[key] = { ...rest, to: "", at: now };
    } else bankRows[key] = { ...l, off: true, at: now };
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
