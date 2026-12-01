// Calendário de trabalho: dias úteis reais, não um número fixo de horas por mês.
//
// Novembro/2026 tem 21 dias de semana; fevereiro/2026, 20. Usar 160h para todo
// mês fazia a hora de um mês longo parecer mais cara e a capacidade não bater
// com o que o calendário de fato oferece. Feriados contam como dia útil (pedido
// do usuário) — só sábado e domingo ficam de fora.

/** Horas por dia útil de uma jornada integral. */
export const HORAS_POR_DIA = 8;

/** `defaultHours` de quem tem jornada integral (8h × 20 dias, a convenção antiga). */
export const JORNADA_INTEGRAL_MENSAL = 160;

/** Dias de segunda a sexta entre `start` e `end`, inclusive. */
export const countWeekdays = (start: Date, end: Date): number => {
  let count = 0;
  const current = new Date(start);
  current.setHours(0, 0, 0, 0);
  const last = new Date(end);
  last.setHours(0, 0, 0, 0);

  while (current <= last) {
    const day = current.getDay();
    if (day !== 0 && day !== 6) count++;
    current.setDate(current.getDate() + 1);
  }
  return count;
};

/** Dias úteis do mês "YYYY-MM". */
export const weekdaysInMonth = (monthKey: string): number => {
  const [y, m] = monthKey.split('-').map(Number);
  return countWeekdays(new Date(y, m - 1, 1), new Date(y, m, 0));
};

/**
 * Fração da jornada integral. `defaultHours` 160 (o padrão) = 1; 80 = meio
 * período. Cadastro sem valor é tratado como integral.
 */
export const fatorJornada = (defaultHours?: number): number =>
  defaultHours && defaultHours > 0 ? defaultHours / JORNADA_INTEGRAL_MENSAL : 1;

/** "YYYY-MM-DD" no fuso local (toISOString converteria para UTC e mudaria o dia). */
export const toIsoDate = (d: Date): string => {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
};
