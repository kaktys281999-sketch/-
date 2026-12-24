// Чтение PDF на устройстве. Библиотека pdf.js лежит в public/pdfjs и грузится
// только здесь, когда выбран файл. Сам файл устройство не покидает.
import { PdfCell, PdfLine } from "./parse";

// Нужная нам часть pdf.js
interface PdfTextItem {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
}
interface PdfPage {
  getTextContent(): Promise<{ items: PdfTextItem[] }>;
  cleanup(): void;
}
interface PdfDocument {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
}
export interface PdfJs {
  getDocument(params: Record<string, unknown>): {
    promise: Promise<PdfDocument>;
    destroy(): Promise<void>;
  };
  GlobalWorkerOptions: { workerSrc: string };
}

const LIB = "/pdfjs/pdf.min.mjs";
const WORKER = "/pdfjs/pdf.worker.min.mjs";

let loading: Promise<PdfJs> | null = null;
export function loadPdfJs(): Promise<PdfJs> {
  if (!loading) {
    loading = (import(/* webpackIgnore: true */ LIB) as Promise<PdfJs>)
      .then((lib) => {
        lib.GlobalWorkerOptions.workerSrc = WORKER;
        return lib;
      })
      .catch((e) => {
        loading = null; // нет сети, следующая попытка загрузит заново
        throw e;
      });
  }
  return loading;
}

// Куски текста страницы собираем в строки: одна высота, слева направо. Пробел
// ставим по промежутку между кусками, в самих кусках его может не быть.
export function itemsToLines(items: PdfTextItem[], page: number): PdfLine[] {
  interface Piece {
    x: number;
    y: number;
    w: number;
    size: number;
    text: string;
  }
  const pieces: Piece[] = [];
  for (const it of items) {
    const text = it.str ?? "";
    const t = it.transform;
    if (!text.trim() || !t) continue;
    const size = Math.hypot(t[2], t[3]) || it.height || 9;
    pieces.push({ x: t[4], y: t[5], w: it.width ?? 0, size, text });
  }
  pieces.sort((a, b) => b.y - a.y || a.x - b.x);

  const rows: Piece[][] = [];
  for (const p of pieces) {
    const row = rows[rows.length - 1];
    const base = row?.[0];
    if (base && Math.abs(base.y - p.y) <= Math.min(base.size, p.size) * 0.45) row.push(p);
    else rows.push([p]);
  }

  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    const cells: PdfCell[] = [];
    let end = -Infinity;
    for (const p of row) {
      const gap = p.x - end;
      const cell = cells[cells.length - 1];
      if (!cell || gap > p.size * 0.9) cells.push({ x: p.x, text: p.text });
      else cell.text += gap > p.size * 0.16 ? ` ${p.text}` : p.text;
      end = Math.max(end, p.x + p.w);
    }
    return { page, y: row[0].y, size: row[0].size, cells };
  });
}

export async function readPdfLines(
  lib: PdfJs,
  data: ArrayBuffer | Uint8Array,
  onPage?: (page: number, total: number) => void
): Promise<PdfLine[]> {
  const task = lib.getDocument({
    data: data instanceof Uint8Array ? data : new Uint8Array(data),
    // код из файла не выполняем, наружу ни за чем не ходим
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    const lines: PdfLine[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      lines.push(...itemsToLines(content.items, n));
      page.cleanup();
      onPage?.(n, doc.numPages);
    }
    return lines;
  } finally {
    await task.destroy().catch(() => {});
  }
}
