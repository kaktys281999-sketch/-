// Клетка степени из стиля ERG. 0 пусто, дальше 20, 50, 80, 100 закрашено. Рядом всегда слово или сумма, одна клетка ничего не говорит.
// beda красным, prishlo зелёным, остальное краской листа
import type { Z } from "@/lib/stepen";

export function Kletka({ z, ton, s = 24 }: { z: Z; ton?: "beda" | "prishlo"; s?: number }) {
  const cvet = ton === "beda" ? " erg-red" : ton === "prishlo" ? " erg-green" : "";
  return <i aria-hidden className={`erg-z shrink-0${cvet}`} data-z={z} style={{ ["--s" as string]: `${s}px` }} />;
}
