// Файл любого вида в выписки: PDF, таблица Excel, файл 1С или архив с ними. Одно
// место и для экрана загрузки, и для проверок.
import { Answers, parseAnswers } from "./answers";
import { isAlfaTable, parseAlfaTable } from "./banks/alfaTable";
import { decodeOneC, parseOneC } from "./banks/onec";
import { parseRows } from "./banks/screens";
import { kindOfFile } from "./file";
import { parseStatements, Statement, StatementError } from "./parse";
import { PdfJs, readPdfLines } from "./pdf";
import { readSheet } from "./sheet";
import { unzip } from "./zip";

export interface ReadOptions {
  // PDF читает большая библиотека, грузим её, только когда она нужна
  pdf: () => Promise<PdfJs>;
  onPage?: (page: number, total: number) => void;
  // файл внутри архива не прочитался, остальным это не мешает
  onFail?: (name: string, error: unknown) => void;
}

export interface FileContent {
  statements: Statement[];
  answers: Answers[];
}

const USEFUL = /\.(?:pdf|txt|xlsx|zip|json)$/i;
// Mac кладёт в архив свои служебные копии файлов
const JUNK = /(?:^|\/)(?:__MACOSX\/|\._)/;
const MAX_DEPTH = 1; // банк отдаёт архив, а его кладут в архив со всеми выписками

export async function readFile(data: Uint8Array, options: ReadOptions, depth = 0): Promise<FileContent> {
  const kind = kindOfFile(data);
  const only = (statements: Statement[]): FileContent => ({ statements, answers: [] });
  if (kind === "answers") return { statements: [], answers: [parseAnswers(data)] };
  if (kind === "rows") return only([parseRows(data)]);
  if (kind === "1c") return only(parseOneC(decodeOneC(data)));
  if (kind === "pdf") return only(parseStatements(await readPdfLines(await options.pdf(), data, options.onPage)));
  if (kind === "xlsx") {
    const rows = await readSheet(data);
    if (isAlfaTable(rows)) return only([parseAlfaTable(rows)]);
    throw new StatementError("not-statement", "Эту таблицу приложение не знает. Подходит «Выписка по счёту» Альфы, у других банков нужен PDF");
  }

  const files = depth > MAX_DEPTH ? [] : await unzip(data, (name) => USEFUL.test(name) && !JUNK.test(name));
  if (!files.length) throw new StatementError("not-statement", "В архиве нет выписок. Нужны PDF, файлы 1С или таблица Альфы");
  const out: FileContent = { statements: [], answers: [] };
  let empty: StatementError | null = null;
  for (const f of files) {
    try {
      const got = await readFile(f.data, options, depth + 1);
      out.statements.push(...got.statements);
      out.answers.push(...got.answers);
    } catch (e) {
      // по одному из счетов движений не было, и это не ошибка
      if (e instanceof StatementError && e.code === "no-rows") empty = e;
      else if (options.onFail && files.length > 1) options.onFail(f.name.replace(/^.*\//, ""), e);
      else throw e;
    }
  }
  if (!out.statements.length && !out.answers.length && empty) throw empty;
  return out;
}
