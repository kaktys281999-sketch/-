// Чьи это деньги: имя владельца, банк второй стороны и счёт приложения, к
// которому относится выписка.
import { Account, AppState } from "../types";
import { BANK_NAME, BankId, Statement, StatementRow } from "./core";
import { Described, lower } from "./places";

// Банк по тексту выписки («Т-Банк», «Сбербанк Онлайн») и по имени счёта
const BANKS: { id: string; inText: RegExp; inName: RegExp }[] = [
  { id: "sber", inText: /сбер|sber|сбп сб/, inName: /сбер/ },
  // отдельным словом: в «интернет-банк» тоже есть «т-банк»
  { id: "tbank", inText: /(?:^|[^а-яa-z])(?:т-?банк|t-?bank)|тинькофф|tinkoff/, inName: /(?:^|[^а-яa-z])т-?банк|тинькофф|tinkoff/ },
  { id: "alfa", inText: /альфа|alfa/, inName: /альфа|alfa/ },
  { id: "yandex", inText: /яндекс|yandex/, inName: /яндекс|yandex|сплит/ },
  { id: "vtb", inText: /втб|vtb/, inName: /втб/ },
  { id: "ozon", inText: /озон|ozon/, inName: /озон|ozon/ },
  { id: "raif", inText: /райф|raif/, inName: /райф/ },
];

export function bankIdOf(text: string | undefined): string | null {
  const t = lower(text ?? "");
  return t ? (BANKS.find((b) => b.inText.test(t))?.id ?? null) : null;
}

// Расчётный счёт и накопления это не карта, выписка по карте не про них
const BUSINESS = /расч[её]тн|бизнес|(?:^|\s)ип(?:\s|$)/i;
const SAVINGS = /вклад|накоп|копилк|сейв/i;
const NOT_CARD = new RegExp(`${BUSINESS.source}|${SAVINGS.source}`, "i");

export const isBusiness = (a: Pick<Account, "name">) => BUSINESS.test(a.name);

function accountsOfBank(accounts: Account[], bank: string): Account[] {
  const rule = BANKS.find((b) => b.id === bank);
  if (!rule) return [];
  return accounts
    .filter((a) => rule.inName.test(lower(a.name)) || a.id === bank)
    .sort((a, b) => Number(NOT_CARD.test(a.name)) - Number(NOT_CARD.test(b.name)));
}

export function accountByBank(accounts: Account[], bankText: string, exceptId: string): string | null {
  const id = bankIdOf(bankText);
  if (!id) return null;
  return accountsOfBank(accounts, id).find((a) => a.id !== exceptId && a.kind !== "credit_card")?.id ?? null;
}

// Второй счёт в том же банке: «перевод между счетами одного клиента». Чаще всего
// это накопления, у них в приложении своё имя
export function insideAccount(accounts: Account[], bank: string, except: ReadonlySet<string>): string | null {
  const list = accountsOfBank(accounts, bank).filter((a) => !except.has(a.id) && a.kind !== "credit_card" && !isBusiness(a));
  return (list.find((a) => SAVINGS.test(a.name)) ?? list[0])?.id ?? null;
}

// Свой расчётный счёт. Банк назван, значит, в этом банке
export function businessAccount(accounts: Account[], bankText: string | undefined, exceptId: string): string | null {
  const id = bankIdOf(bankText);
  const list = id ? accountsOfBank(accounts, id) : accounts;
  return list.find((a) => a.id !== exceptId && isBusiness(a))?.id ?? null;
}

// Счёт, к которому относится выписка. Сначала помним по прошлой загрузке, потом
// по имени банка. busy это счета, уже занятые другими файлами. Не нашли, вернём
// null: счёт заведёт загрузка.
export function accountFor(state: AppState, st: Statement, busy: ReadonlySet<string> = new Set()): string | null {
  const alive = new Set(state.accounts.map((a) => a.id));
  const past = [...(state.bankImports ?? [])]
    .filter((i) => i.bank === st.bank && i.tail && i.tail === st.tail && alive.has(i.accountId))
    .sort((a, b) => b.at - a.at)[0];
  if (past && !busy.has(past.accountId)) return past.accountId;
  // счёт того же банка, который уже узнан под другим номером, не берём
  const taken = new Set(
    (state.bankImports ?? [])
      .filter((i) => !i.undone && i.bank === st.bank && i.tail && st.tail && i.tail !== st.tail)
      .map((i) => i.accountId)
  );
  const credit = st.kind === "credit_card";
  const found = accountsOfBank(state.accounts, st.bank).find(
    (a) =>
      (a.kind === "credit_card") === credit &&
      !busy.has(a.id) &&
      !taken.has(a.id) &&
      // выписка карты на расчётный счёт не ложится и наоборот
      isBusiness(a) === (st.kind === "business") &&
      (st.kind === "deposit" ? SAVINGS.test(a.name) : true)
  );
  if (found || !credit) return found?.id ?? null;
  // кредитку называют и без банка. Если такая одна, выписка про неё
  const plain = state.accounts.filter((a) => a.kind === "credit_card" && !BANKS.some((b) => b.inName.test(lower(a.name))));
  return plain.length === 1 && !busy.has(plain[0].id) && !taken.has(plain[0].id) ? plain[0].id : null;
}

export function newAccountName(state: AppState, st: Statement): string {
  const bank = BANK_NAME[st.bank];
  const base = { credit_card: `${bank}, кредитка`, deposit: `${bank}, накопления`, business: `${bank}, расчётный`, card: bank }[st.kind];
  const names = new Set(state.accounts.map((a) => lower(a.name)));
  if (!names.has(lower(base))) return base;
  return st.tail ? `${base} ··${st.tail}` : `${base} 2`;
}

// «Иван Петрович И.» в переводе и «Иванов Иван Петрович» в шапке выписки
export function isOwner(personPlace: string, owner: string): boolean {
  const words = (x: string) => lower(x).split(/\s+/).map((w) => w.replace(/\.$/, "")).filter(Boolean);
  const o = words(owner);
  const p = words(personPlace);
  if (o.length < 2 || p.length < 2) return false;
  // таблица Альфы печатает владельца как «Иванов И. П.». Тогда важен порядок:
  // имя к имени, фамилия к фамилии
  if (o.slice(1).every((w) => w.length === 1)) {
    const same = (a: string | undefined, b: string | undefined) => !a || !b || a[0] === b[0];
    return p[0].length > 1 && same(p[0], o[1]) && same(p[p.length - 1], o[0]) && (p.length < 3 || same(p[1], o[2]));
  }
  const left = [...o];
  for (const w of p) {
    const i = left.findIndex((x) => (w.length > 1 ? x === w : x.startsWith(w)));
    if (i < 0) return false;
    left.splice(i, 1);
  }
  return true;
}

// Владелец по всем выбранным файлам: Т-Банк и Альфа имён в переводах не
// печатают, зато Яндекс рядом с именем печатает телефон, по нему и узнаём
export interface Owner {
  name: string;
  phones: Set<string>;
}

export function ownerOf(list: { statement: Statement; about: Described[] }[]): Owner {
  // полное имя лучше, чем «Иванов И. П.»
  const long = (x: string) => x.split(/\s+/).filter((w) => w.replace(/\.$/, "").length > 1).length;
  const name = list.map((x) => x.statement.owner).sort((a, b) => long(b) - long(a))[0] ?? "";
  const phones = new Set<string>();
  for (const { about } of list) {
    for (const d of about) if (d.kind === "person" && d.phone && isOwner(d.place, name)) phones.add(d.phone);
  }
  return { name, phones };
}

// Переводит ли владелец сам себе: да, нет (это другой человек) или неизвестно
export function selfTransfer(d: Described, who: Owner): boolean | null {
  if (d.mine !== undefined) return d.mine;
  if (d.kind === "own") return true;
  if (d.toSelf) return true;
  if (d.kind === "person") return who.name ? isOwner(d.place, who.name) : null;
  if (!d.phone) return null;
  // свой телефон известен из другой выписки, значит, чужой это точно не я
  return who.phones.has(d.phone) ? true : who.phones.size ? false : null;
}

// Люди по телефону. Яндекс печатает и имя, и номер, Т-Банк и Альфа только номер.
// Когда файлы выбраны вместе, имя находится и для них. Один и тот же человек бывает
// «Борис К.» и «Борис Тестович К.», берём полное. Дальше разбора номера не идут
export function nameByPhone(list: Described[][]): Described[][] {
  const names = new Map<string, Pick<Described, "place" | "label">>();
  for (const d of list.flat()) {
    if (d.kind !== "person" || !d.phone) continue;
    const have = names.get(d.phone);
    if (!have || d.place.split(" ").length > have.place.split(" ").length) names.set(d.phone, { place: d.place, label: d.label });
  }
  if (!names.size) return list;
  // имя и буква фамилии те же, значит, это он, а не другой человек с тем же номером
  const same = (a: string, b: string) => a.split(" ")[0] === b.split(" ")[0] && a.split(" ").pop()![0] === b.split(" ").pop()![0];
  return list.map((about) =>
    about.map((d) => {
      const found = d.phone ? names.get(d.phone) : undefined;
      const known = found && (d.kind === "other" || (d.kind === "person" && same(d.place, found.place))) ? found : undefined;
      return known ? { ...d, kind: "person" as const, ...known } : d;
    })
  );
}

// Перевод себе в другой банк это своё «место» на каждый банк: в Озон деньги уходят
// на покупки, а в Т-Банк просто лежат на другой карте
export function toSelfPlace(d: Described, who: Owner): Described {
  if (d.kind === "own" || d.business || selfTransfer(d, who) !== true) return d;
  const bank = (d.bank ?? "").replace(/\s*\([^)]*\)?\s*$/, "").trim();
  return {
    ...d,
    toSelf: true,
    place: bank ? `себе, ${bankIdOf(d.bank) ?? lower(bank)}` : "себе",
    label: bank ? `Себе, ${bank}` : "Себе по номеру телефона",
  };
}

export type { BankId, StatementRow };
