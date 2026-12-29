// Выписка расчётного счёта в формате 1С, файл .txt. Её отдаёт интернет-банк для
// бизнеса, вид у всех банков один.
//
//   1CClientBankExchange
//   Кодировка=Windows
//   СекцияРасчСчет
//   ДатаНачала=01.11.2026
//   ДатаКонца=30.11.2026
//   РасчСчет=40802810000000001234
//   НачальныйОстаток=5000.00
//   ВсегоПоступило=25000.00
//   ВсегоСписано=20049.00
//   КонечныйОстаток=9951.00
//   КонецРасчСчет
//   СекцияДокумент=Платежное поручение
//   Номер=17
//   Дата=05.11.2026
//   Сумма=25000.00
//   ПлательщикСчет=…          чей счёт в плательщиках, у того расход
//   ПолучательСчет=…          чей в получателях, у того приход
//   КонецДокумента
//
// Вторая сторона здесь названа всегда, поэтому перевод себе узнаём по ИНН и имени,
// а не по догадке. ИНН и номера счетов дальше разбора не идут.
import { assignKeys, BankId, isoDate, normalizeSpaces, Row, Side, Statement, StatementError, sums, verify } from "../core";
import { bankIdOf } from "../owner";
import { fullPerson } from "../places";

const MAGIC = "1CClientBankExchange";

// Первая строка латиницей, она читается в любой кодировке
export function isOneC(data: Uint8Array): boolean {
  return String.fromCharCode(...data.subarray(0, 64)).includes(MAGIC);
}

// Кодировку банк пишет внутри файла русским словом, поэтому пробуем по очереди
export function decodeOneC(data: Uint8Array): string {
  for (const name of ["utf-8", "windows-1251", "ibm866"]) {
    const text = new TextDecoder(name).decode(data);
    if (/Кодировка|РасчСчет|СекцияДокумент/.test(text)) return text;
  }
  throw new StatementError("not-statement", "Файл 1С повреждён, русские буквы в нём не читаются. Скачайте выписку ещё раз");
}

type Fields = Map<string, string>;
interface Exchange {
  head: Fields;
  accounts: string[];
  balances: Fields[];
  docs: Fields[];
}

// Строка «Ключ=Значение». Всё остальное это перенос длинного назначения платежа
const KEY = /^([А-ЯЁ][А-Яа-яЁё]*\d?)=(.*)$/;

function readFields(text: string): Exchange {
  const head: Fields = new Map();
  const out: Exchange = { head, accounts: [], balances: [], docs: [] };
  let now = head;
  let last = "";
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line === "КонецФайла") break;
    if (line === "СекцияРасчСчет") {
      out.balances.push((now = new Map()));
      last = "";
      continue;
    }
    if (line === "КонецРасчСчет" || line === "КонецДокумента") {
      now = head;
      last = "";
      continue;
    }
    const m = KEY.exec(line);
    if (!m) {
      if (last) now.set(last, `${now.get(last)} ${line}`);
      continue;
    }
    const [, key, value] = m;
    if (key === "СекцияДокумент") {
      out.docs.push((now = new Map([["Вид", value.trim()]])));
      last = "";
      continue;
    }
    // счетов в условиях отбора может быть несколько
    if (key === "РасчСчет" && now === head) out.accounts.push(value.trim());
    else if (!now.has(key)) now.set(key, value.trim());
    last = key;
  }
  return out;
}

const get = (f: Fields, ...keys: string[]) => keys.map((k) => f.get(k) ?? "").find(Boolean) ?? "";

function kopOf(raw: string): number | null {
  const m = /^(-?)(\d+)(?:[.,](\d{1,2}))?$/.exec(raw.replace(/\s/g, ""));
  if (!m) return null;
  const kop = Number(m[2]) * 100 + Number((m[3] ?? "").padEnd(2, "0"));
  return m[1] ? -kop : kop;
}

function dayOf(raw: string): string {
  const m = /\d{2}\.\d{2}\.\d{4}/.exec(raw);
  return m ? isoDate(m[0]) : "";
}

type Who = "Плательщик" | "Получатель";
const accountsOf = (d: Fields, who: Who) => [d.get(`${who}Счет`), d.get(`${who}РасчСчет`)];
// «ИНН 7700000000 ООО "Ромашка" Р/С 40702… в ПАО Банк», номера лежат и в своих полях
const nameOf = (d: Fields, who: Who) =>
  normalizeSpaces(
    get(d, `${who}1`, who)
      .replace(/^ИНН\s*\d*\s*(?:КПП\s*\d*\s*)?/i, "")
      .replace(/\s+р\/с\s+\d.*$/i, "")
  );

function mostUsed(list: string[]): string {
  const n = new Map<string, number>();
  for (const x of list) if (x) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

// Имя банка в документах пишут по-разному, БИК у головного офиса один
const BIK: Record<string, BankId> = { "044525593": "alfa", "044525225": "sber", "044525974": "tbank", "044525677": "yandex" };
const KNOWN = new Set<string>(Object.values(BIK));

function bankOf(names: string[], biks: string[], sender: string): BankId {
  const id = [bankIdOf(mostUsed(names)), BIK[mostUsed(biks)], bankIdOf(sender)].find((x) => x && KNOWN.has(x));
  if (!id) {
    throw new StatementError(
      "not-statement",
      "Не понял, какого банка этот расчётный счёт. Приложение знает Альфу, Сбер, Т-Банк и Яндекс"
    );
  }
  return id as BankId;
}

// Один файл может нести несколько счетов, на каждый своя выписка
export function parseOneC(text: string): Statement[] {
  const file = readFields(text);
  const accounts = [...new Set([...file.balances.map((b) => get(b, "РасчСчет")), ...file.accounts])].filter(Boolean);
  if (!accounts.length) {
    throw new StatementError("not-statement", "В файле 1С нет выписки по счёту. Нужна именно выписка за период");
  }
  const done: Statement[] = [];
  let empty: StatementError | null = null;
  for (const account of accounts) {
    try {
      done.push(readAccount(file, account));
    } catch (e) {
      // по одному из счетов движений не было, остальным это не мешает
      if (!(e instanceof StatementError) || e.code !== "no-rows") throw e;
      empty = e;
    }
  }
  if (!done.length) throw empty!;
  return done;
}

function readAccount(file: Exchange, account: string): Statement {
  const mine = file.docs.flatMap((d) => {
    const out = accountsOf(d, "Плательщик").includes(account);
    if (!out && !accountsOf(d, "Получатель").includes(account)) return [];
    const [us, them]: [Who, Who] = out ? ["Плательщик", "Получатель"] : ["Получатель", "Плательщик"];
    return [{ d, out, us, them }];
  });
  const inn = mostUsed(mine.map((x) => get(x.d, `${x.us}ИНН`)));
  const owner = fullPerson(mostUsed(mine.map((x) => nameOf(x.d, x.us))));

  const numbers: string[] = [];
  const rows = mine.map(({ d, out, them }): Row => {
    const kop = kopOf(get(d, "Сумма"));
    const date = dayOf(get(d, out ? "ДатаСписано" : "ДатаПоступило")) || dayOf(get(d, "Дата"));
    if (kop === null || !date) {
      throw new StatementError("mismatch", `Не разобрать документ № ${get(d, "Номер") || "без номера"} в файле 1С`);
    }
    const name = nameOf(d, them);
    const theirInn = get(d, `${them}ИНН`);
    const person = fullPerson(name);
    // двенадцать цифр бывает только у человека и у ИП
    const self = theirInn.length === 12 && inn ? theirInn === inn : Boolean(person && person === owner);
    const bank = get(d, `${them}Банк1`);
    const why = normalizeSpaces(
      get(d, "НазначениеПлатежа") || [1, 2, 3, 4, 5, 6].map((n) => d.get(`НазначениеПлатежа${n}`) ?? "").join(" ")
    );
    const side: Side = { name, why, ...(bank ? { bank } : {}), ...(self ? { self } : {}) };
    numbers.push(get(d, "Номер"));
    return { date, kop: out ? -kop : kop, text: normalizeSpaces([name, why].filter(Boolean).join(". ")), side };
  });

  const totals = totalsOf(file, account, rows);
  verify(rows, totals);
  // Номер документа один и тот же в любой выгрузке, а назначение банк переносит
  // и сокращает по-разному
  const number = new Map(rows.map((r, i) => [r, numbers[i]]));
  return {
    bank: bankOf(
      mine.map((x) => get(x.d, `${x.us}Банк1`)),
      mine.map((x) => get(x.d, `${x.us}БИК`)),
      get(file.head, "Отправитель")
    ),
    kind: "business",
    ...totals,
    owner,
    tail: account.slice(-4),
    rows: assignKeys(rows, "r", (r) => number.get(r) || r.text),
  };
}

// Секция остатков бывает одна на весь период, а бывает на каждый день
function totalsOf(file: Exchange, account: string, rows: Row[]) {
  const parts = file.balances
    .filter((b) => get(b, "РасчСчет") === account)
    .map((b) => ({ b, from: dayOf(get(b, "ДатаНачала")), to: dayOf(get(b, "ДатаКонца", "ДатаНачала")) }))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  const first = parts[0];
  const last = parts[parts.length - 1];
  const from = first?.from || dayOf(get(file.head, "ДатаНачала"));
  let to = parts.map((p) => p.to).sort().slice(-1)[0] || dayOf(get(file.head, "ДатаКонца"));
  // период можно выбрать и вперёд, а остаток банк знает только на день выгрузки
  const made = dayOf(get(file.head, "ДатаСоздания"));
  if (made && to > made && made >= from) to = made;

  const total = (key: string): number | null => {
    const list = parts.map((p) => kopOf(get(p.b, key)));
    return list.length && list.every((x) => x !== null) ? list.reduce((s: number, x) => s + x!, 0) : null;
  };
  const opening = first ? kopOf(get(first.b, "НачальныйОстаток")) : null;
  const closing = last ? kopOf(get(last.b, "КонечныйОстаток")) : null;
  const got = sums(rows);
  const inKop = total("ВсегоПоступило");
  const outKop = total("ВсегоСписано");
  // обороты банк печатать не обязан, тогда проверяют остатки. Нет ни того, ни
  // другого, верить файлу нельзя
  const checked = inKop !== null && outKop !== null ? opening !== null || closing !== null : opening !== null && closing !== null;
  if (!from || !to || !checked) return verifyNothing();
  const plus = inKop ?? got.inKop;
  const minus = outKop ?? got.outKop;
  return {
    from,
    to,
    openingKop: opening ?? closing! - plus + minus,
    closingKop: closing ?? opening! + plus - minus,
    inKop: plus,
    outKop: minus,
  };
}

function verifyNothing(): never {
  verify([], null);
  throw new Error("unreachable");
}
