// Степень закраски, 0, 20, 50, 80, 100. Штрих это данные, поэтому густота считается, а не назначается на глаз.
export type Z = 0 | 20 | 50 | 80 | 100;

// Чем крупнее трата среди трат этого месяца, тем гуще клетка. Половина трат самые светлые, одна из двадцати закрашена целиком
export function spendLevel(amounts: number[]): (amount: number) => Z {
  const a = amounts.filter((x) => x > 0).sort((x, y) => x - y);
  const q = (p: number) => a[Math.min(a.length - 1, Math.floor(p * a.length))] ?? 0;
  const [half, large, huge] = [q(0.5), q(0.8), q(0.95)];
  return (x) => (x <= half ? 20 : x <= large ? 50 : x < huge ? 80 : 100);
}

// Скоро платить. Прошёл срок, клетка целиком, сегодня и завтра почти, дальше светлее
export function dueLevel(days: number): Z {
  return days < 0 ? 100 : days <= 1 ? 80 : days <= 3 ? 50 : 20;
}
