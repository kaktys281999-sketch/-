// «Выписка по счету» Альфа-Банка.
//
//   Дата проводки  Код операции   Описание                              Сумма
//   12.07.2026     CRD_8BK2M4     Операция по карте: 220015++++++7294,  -2 490,00 RUR
//                                 место совершения: RU\MOSCOW\KIOSK MCC5942
//
// Времени операции нет, день это день проводки. Когда банк печатает день
// покупки в описании, берём его. Приход без знака, расход с минусом. Имён в
// переводах СБП нет.
import {
  accountTail,
  assignKeys,
  cellsBetween,
  DASH,
  DATE,
  findOwner,
  isoDate,
  joinHyphens,
  lineText,
  MONEY,
  normalizeSpaces,
  parseKop,
  PdfLine,
  readTable,
  Row,
  SIGNED,
  Statement,
  sums,
  Totals,
  verify,
} from "../core";

const CUR = "(?:RUR|RUB|₽|руб\\.?)";
// в коде операции всегда есть цифра, иначе за код сойдёт первое слово описания
const CODE = "(?:[A-ZА-ЯЁ_/.-]*\\d[A-ZА-ЯЁ0-9_/.-]*|HOLD)";
const START = new RegExp(`^(${DATE})(?: (${CODE})(?= ))? (.*?) ?(${SIGNED}) ?${CUR}$`);
const BOUGHT = /(?:^|[^\d.])(\d{2})[./-](\d{2})[./-](\d{2}|\d{4})(?![\d.])/g;

const TABLE_HEAD = /^Дата проводки/i;
const FURNITURE = [
  /^в валюте сч[её]та$/i,
  /^Операции по сч[её]ту/i,
  /^Страница \d+/i,
  /^За период с /i,
  // место для подписи внизу каждой страницы, операции продолжаются на следующей
  /^\(подпись сотрудника/i,
  /^\(Ф\.? ?И\.? ?О/i,
];

export function isAlfa(flat: string): boolean {
  return /Выписка по сч[её]ту/i.test(flat) && /Дата проводки/i.test(flat) && /альфа|alfabank/i.test(flat);
}

interface Open {
  row: Row;
  code: string;
  descX: number;
  sumX: number;
}

export function parseAlfa(lines: PdfLine[]): Statement {
  const flat = normalizeSpaces(lines.map(lineText).join(" "));
  const headIndex = lines.findIndex((l) => TABLE_HEAD.test(lineText(l)));
  const headCells = headIndex < 0 ? [] : lines[headIndex].cells;
  const headX = headCells.find((c) => /^Описание/i.test(normalizeSpaces(c.text)))?.x;

  const open = readTable<Open>(lines, {
    head: TABLE_HEAD,
    furniture: FURNITURE,
    start(text, line) {
      const m = START.exec(text);
      if (!m) return null;
      const descX = line.cells.length > 2 && headX !== undefined ? headX : -Infinity;
      return {
        row: { text: m[3].trim(), date: isoDate(m[1]), processed: isoDate(m[1]), kop: parseKop(m[4]) },
        code: m[2] ?? "",
        descX,
        sumX: line.cells.length > 2 ? line.cells[line.cells.length - 1].x : Infinity,
      };
    },
    more(op, text, line) {
      const columns = op.descX !== -Infinity;
      if (columns) {
        // длинный код тоже переносится, поэтому берём ячейки колонки описания
        const rest = cellsBetween(line, op.descX, op.sumX);
        const left = line.cells[0]?.x ?? 0;
        if (!rest && left < op.descX - line.size) return true;
        if (!rest || left > op.descX + line.size * 1.5) return false;
        op.row.text = `${op.row.text} ${rest}`.trim();
        return true;
      }
      op.row.text = `${op.row.text} ${text}`.trim();
      return true;
    },
  });

  // HOLD это ещё не проведённая покупка: в итоги не входит и придёт потом
  // обычной строкой со своим кодом
  const done = open.filter((o) => o.code !== "HOLD");
  const rows = done.map((o) => finish(o));
  const printed = parseTotals(flat);
  const ok = printed && sums(rows).inKop === printed.inKop && sums(rows).outKop === printed.outKop;
  const all = ok || done.length === open.length ? rows : open.map((o) => finish(o));
  const totals = verify(all, printed);
  return {
    bank: "alfa",
    kind: "card",
    ...totals,
    owner: findOwner(lines.slice(0, headIndex < 0 ? 30 : headIndex)),
    tail: accountTail(flat),
    rows: assignKeys(all, "a"),
  };
}

export function mccOf(text: string): Pick<Row, "mcc"> {
  const mcc = /MCC ?:? ?(\d{4})/i.exec(text)?.[1];
  return mcc ? { mcc } : {};
}
// номер карты банк закрывает плюсами в PDF и звёздочками в таблице
export function cardOf(text: string): Pick<Row, "card"> {
  const card = /\d{4,6}[+*]{4,}(\d{4})/.exec(text)?.[1];
  return card ? { card: `*${card}` } : {};
}

function finish(o: Open): Row {
  const text = joinHyphens(o.row.text);
  const card = cardOf(text);
  const bought = card.card ? boughtOn(text, o.row.date) : null;
  return { ...o.row, text, ...(bought ? { date: bought } : {}), ...mccOf(text), ...card };
}

// День покупки из описания: самый ранний, если он не дальше десяти дней до
// проводки
function boughtOn(text: string, processed: string): string | null {
  let best: string | null = null;
  const at = Date.parse(`${processed}T00:00:00Z`);
  for (const m of text.matchAll(BOUGHT)) {
    const iso = isoDate(`${m[1]}.${m[2]}.${m[3]}`);
    const days = (at - Date.parse(`${iso}T00:00:00Z`)) / 86400000;
    if (!(days >= 0 && days <= 10)) continue;
    if (!best || iso < best) best = iso;
  }
  return best;
}

function parseTotals(flat: string): Totals | null {
  const S = `([${DASH}]? ?${MONEY})`;
  const period = new RegExp(`За период с (${DATE}) по (${DATE})`, "i").exec(flat);
  const opening = new RegExp(`Входящий остаток ${S}`, "i").exec(flat);
  const inc = new RegExp(`Поступления ${S}`, "i").exec(flat);
  const out = new RegExp(`Расходы ${S}`, "i").exec(flat);
  const closing = new RegExp(`Исходящий остаток ${S}`, "i").exec(flat);
  if (!period || !opening || !inc || !out || !closing) return null;
  return {
    from: isoDate(period[1]),
    to: isoDate(period[2]),
    openingKop: parseKop(opening[1]),
    closingKop: parseKop(closing[1]),
    inKop: Math.abs(parseKop(inc[1])),
    outKop: Math.abs(parseKop(out[1])),
  };
}
