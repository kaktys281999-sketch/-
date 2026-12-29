// Какой файл к какому счёту. Счёта этого банка ещё нет, заведём новый.
import { Account, AppState } from "../types";
import { Statement } from "./core";
import { dayDiff, movesOf } from "./match";
import { accountFor, newAccountName } from "./owner";
import type { Part } from "./plan";

export function freshAccount(state: AppState, st: Statement, id: string): Account {
  return {
    id,
    name: newAccountName(state, st),
    baseBalance: (st.openingKop ?? 0) / 100,
    ...(st.kind === "credit_card" ? { kind: "credit_card" as const, creditLimit: (st.limitKop ?? 0) / 100 } : {}),
  };
}

// Сколько записей этого счёта нашлось в выписке. Счетов в одном банке бывает
// несколько, а в приложении из них есть один: по записям видно, какой
function overlap(state: AppState, st: Statement, accountId: string): number {
  const byKop = new Map<number, string[]>();
  for (const r of st.rows) {
    const kop = Math.round(r.kop / 100);
    byKop.set(kop, [...(byKop.get(kop) ?? []), r.date]);
  }
  let n = 0;
  for (const m of movesOf(state, accountId)) {
    // суммы вносили целыми рублями, копейки отбрасывали и так и так
    const rub = m.kop / 100;
    const kop = [Math.round(rub), Math.floor(rub), Math.ceil(rub)].find((x) => byKop.get(x)?.some((d) => Math.abs(dayDiff(d, m.date)) <= 1));
    if (kop === undefined) continue;
    const days = byKop.get(kop)!;
    days.splice(days.findIndex((d) => Math.abs(dayDiff(d, m.date)) <= 1), 1);
    n++;
  }
  return n;
}

export function assignAccounts(state: AppState, list: Statement[], newId: () => string): Part[] {
  const busy = new Set<string>();
  let known = state;
  const parts: Part[] = [];
  const rest = [...list];
  while (rest.length) {
    // первым выбирает тот файл, который больше похож на записи своего счёта
    let best = { i: 0, id: null as string | null, n: -1 };
    rest.forEach((st, i) => {
      const id = accountFor(state, st, busy);
      const n = id ? overlap(state, st, id) : -1;
      if (n > best.n) best = { i, id, n };
    });
    const [statement] = rest.splice(best.i, 1);
    let account = best.id ? state.accounts.find((a) => a.id === best.id) : undefined;
    if (!account) {
      account = freshAccount(known, statement, newId());
      known = { ...known, accounts: [...known.accounts, account] }; // чтобы имена не совпали
    }
    busy.add(account.id);
    parts.push({ statement, account });
  }
  // в том же порядке, что счета в приложении, новые в конце
  const order = new Map(state.accounts.map((a, i) => [a.id, i]));
  const place = (p: Part) => order.get(p.account.id) ?? state.accounts.length;
  return parts.sort((a, b) => place(a) - place(b));
}
