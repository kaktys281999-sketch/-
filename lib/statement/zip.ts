// Архив zip. Таблица Excel внутри это тоже он. Распаковывает сам браузер, без
// библиотек, на устройстве.
import { StatementError } from "./core";

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

const MAX_FILES = 300;
const MAX_BYTES = 60 * 1024 * 1024; // распакованного: битый архив не должен съесть память

export function isZip(data: Uint8Array): boolean {
  return data[0] === 0x50 && data[1] === 0x4b && data[2] === 3 && data[3] === 4;
}

const broken = () => new StatementError("not-statement", "Архив повреждён. Скачайте файл ещё раз");

// Имена внутри архива бывают в UTF-8 и в старой русской кодировке
function nameOf(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("ibm866").decode(bytes);
  }
}

async function inflate(data: Uint8Array, limit: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new StatementError(
      "not-statement",
      "Этот браузер не открывает архивы и таблицы. Обновите систему или загрузите файл с компьютера"
    );
  }
  const reader = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) break;
      parts.push(value);
    }
  } catch {
    throw broken();
  }
  if (size > limit) {
    await reader.cancel().catch(() => {});
    throw new StatementError("not-statement", "Файл слишком большой для выписки");
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// Файлы архива, которые нужны вызывающему. Остальные даже не распаковываем
export async function unzip(data: Uint8Array, want: (name: string) => boolean): Promise<ZipEntry[]> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  // оглавление лежит в конце файла, за ним только необязательный комментарий
  let end = data.length - 22;
  const floor = Math.max(0, end - 65535);
  while (end >= floor && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < floor) throw broken();
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  if (count > MAX_FILES) throw new StatementError("not-statement", "В архиве слишком много файлов, это не выписка");
  const out: ZipEntry[] = [];
  let left = MAX_BYTES;
  try {
    for (let i = 0; i < count; i++) {
      if (view.getUint32(at, true) !== 0x02014b50) throw broken();
      const flags = view.getUint16(at + 8, true);
      const method = view.getUint16(at + 10, true);
      const packed = view.getUint32(at + 20, true);
      const nameLen = view.getUint16(at + 28, true);
      const start = view.getUint32(at + 42, true);
      const name = nameOf(data.subarray(at + 46, at + 46 + nameLen));
      at += 46 + nameLen + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
      if (name.endsWith("/") || !want(name)) continue;
      if (flags & 1) throw new StatementError("not-statement", "Архив закрыт паролем. Сохраните файлы без пароля");
      if (view.getUint32(start, true) !== 0x04034b50) throw broken();
      const from = start + 30 + view.getUint16(start + 26, true) + view.getUint16(start + 28, true);
      const body = data.subarray(from, from + packed);
      if (body.length !== packed || (method !== 0 && method !== 8)) throw broken();
      const plain = method === 0 ? body : await inflate(body, left);
      left -= plain.length;
      out.push({ name, data: plain });
    }
  } catch (e) {
    throw e instanceof RangeError ? broken() : e;
  }
  return out;
}
