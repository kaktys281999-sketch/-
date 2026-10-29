// Цвет и эмодзи категорий, как метки категорий в Copilot Money (замер 04.10.2026,
// docs/РАЗБОР-COPILOT.md): название окрашено цветом категории, перед ним эмодзи.
// Цвета взяты из палитры Copilot, у каждой категории свой. Неизвестная
// категория (переименованная, из старых данных) получает цвет по имени, всегда
// один и тот же, и метку 🏷️.
import { OpType } from "./types";

export interface CategoryStyle {
  emoji: string;
  color: string;
}

const STYLES: Record<string, CategoryStyle> = {
  // личные расходы
  "Продукты / еда / вода": { emoji: "🛒", color: "#40BF40" },
  "Рестораны и кафе": { emoji: "🍽️", color: "#EA687C" },
  "Проезд / транспорт": { emoji: "🚕", color: "#00ACFE" },
  "Мобильный / подписки": { emoji: "📱", color: "#32AFD1" },
  "Остальное / разное": { emoji: "📦", color: "#8E9BB4" },
  // рабочие расходы
  "Claude / GPT / нейросети": { emoji: "🤖", color: "#A66BF2" },
  Profi: { emoji: "💼", color: "#F27F0C" },
  "Selectel / хостинг": { emoji: "🖥️", color: "#5B8CFF" },
  // доходы
  "Проектные выплаты": { emoji: "💰", color: "#00CC4B" },
  "Разовые сделки": { emoji: "🤝", color: "#E1B321" },
  "Прочий доход": { emoji: "✨", color: "#94AE43" },
  // кредиты и займы
  "Получен кредит": { emoji: "🏦", color: "#E1B321" },
  "Платёж по кредиту": { emoji: "🏦", color: "#E1B321" },
  "Дал в долг": { emoji: "🫱", color: "#F57171" },
  "Возврат долга мне": { emoji: "💸", color: "#59CC33" },
};

const TRANSFER: CategoryStyle = { emoji: "🔁", color: "#8E9BB4" };

// Запасные цвета для неизвестных категорий, тоже из палитры Copilot
const FALLBACK = ["#E1B321", "#00ACFE", "#EA687C", "#94AE43", "#FF8833", "#32AFD1", "#F57171"];

export function categoryStyle(category: string, type?: OpType): CategoryStyle {
  if (type === "transfer") return TRANSFER;
  const known = STYLES[category];
  if (known) return known;
  let h = 0;
  for (const ch of category) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { emoji: "🏷️", color: FALLBACK[h % FALLBACK.length] };
}

// Короткое имя для метки: «Продукты / еда / вода» → «Продукты»
export function categoryShort(category: string): string {
  return category.split(" / ")[0];
}
