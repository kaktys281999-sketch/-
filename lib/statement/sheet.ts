// Таблица Excel, ровно столько, сколько нужно выписке: первый лист текстом.
// Стилей, формул и картинок не читаем.
import { normalizeSpaces, StatementError } from "./core";
import { unzip } from "./zip";

export type SheetRow = Map<string, string>; // буква столбца и текст ячейки

const ENTITY: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
function plain(xml: string): string {
  return xml.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex?: string, dec?: string, name?: string) => {
    if (name) return ENTITY[name] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

// Текст ячейки или общей строки бывает разбит на куски с разным оформлением
function textOf(xml: string): string {
  const parts = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g);
  return [...parts].map((m) => plain(m[1])).join("");
}

const attr = (xml: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(xml)?.[1];

export function sheetRows(sheet: string, strings: string): SheetRow[] {
  const shared = [...strings.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));
  return [...sheet.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)].map((r) => {
    const row: SheetRow = new Map();
    for (const c of (r[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const column = /^[A-Z]+/.exec(attr(c[1], "r") ?? "")?.[0];
      const type = attr(c[1], "t");
      const value = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(c[2] ?? "")?.[1];
      const raw = type === "s" ? shared[Number(value)] : type === "inlineStr" ? textOf(c[2] ?? "") : value === undefined ? "" : plain(value);
      const text = normalizeSpaces(raw ?? "");
      if (column && text) row.set(column, text);
    }
    return row;
  });
}

const decode = (data: Uint8Array | undefined) => (data ? new TextDecoder("utf-8").decode(data) : "");

export async function readSheet(data: Uint8Array): Promise<SheetRow[]> {
  const files = await unzip(data, (n) => n === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  const sheets = files.filter((f) => f.name !== "xl/sharedStrings.xml").sort((a, b) => a.name.length - b.name.length || (a.name < b.name ? -1 : 1));
  if (!sheets.length) throw new StatementError("not-statement", "В таблице нет листов. Скачайте выписку ещё раз");
  return sheetRows(decode(sheets[0].data), decode(files.find((f) => f.name === "xl/sharedStrings.xml")?.data));
}
