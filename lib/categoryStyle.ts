// Категория это слово. Эмодзи и цвета категорий сняты вместе с обликом Copilot (27.12.2026), место занимает клетка степени.
// Короткое имя для метки: «Продукты / еда / вода» → «Продукты»
export function categoryShort(category: string): string {
  return category.split(" / ")[0];
}
