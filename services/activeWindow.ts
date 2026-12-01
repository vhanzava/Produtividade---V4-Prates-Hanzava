import { EmployeeConfig, TimeEntry } from '../types';
import { countWeekdays, toIsoDate } from './calendar';

// Período em que cada colaborador de fato trabalhou — a base da capacidade.
//
// A capacidade de alguém só existe enquanto a pessoa está no time. Antes, quem
// não tinha data de entrada/saída no cadastro somava o mês inteiro: o Maycon,
// que parou em 05/11, contava 168h de capacidade em novembro com 18h feitas; o
// Dyonathan, que começou em 05/11, também contava desde o dia 1º. As duas
// distorções puxavam a ocupação do time para baixo.
//
// Regra:
//   - Início: a data de entrada do cadastro; sem ela, o primeiro apontamento.
//   - Fim: a data de saída do cadastro; sem ela, o último apontamento — mas só
//     se a pessoa está há mais de DIAS_UTEIS_PARADO_PARA_SAIDA dias úteis sem
//     apontar. Quem apontou ontem continua ativo.
//   - Quem nunca apontou e não tem data de entrada não tem capacidade.
// O que estiver no cadastro sempre vence o que foi inferido.

/** Dias úteis sem nenhum apontamento para considerar que a pessoa saiu. */
export const DIAS_UTEIS_PARADO_PARA_SAIDA = 10;

export interface JanelaAtiva {
  /** "YYYY-MM-DD" — desde quando a capacidade conta. */
  inicio?: string;
  /** "YYYY-MM-DD" — até quando a capacidade conta. Ausente = segue ativo. */
  fim?: string;
  inicioInferido: boolean;
  fimInferido: boolean;
  /** Nunca apontou e não tem data de entrada: capacidade zero. */
  semApontamento: boolean;
}

export const buildActiveWindows = (
  employees: EmployeeConfig[],
  /** Todos os apontamentos da base, já com o nome canônico do executor. */
  entries: TimeEntry[],
  hoje: Date = new Date(),
): Map<string, JanelaAtiva> => {
  const primeiro = new Map<string, Date>();
  const ultimo = new Map<string, Date>();
  entries.forEach(e => {
    if (!(e.realizedDecimal > 0)) return;
    const p = primeiro.get(e.executor);
    if (!p || e.date < p) primeiro.set(e.executor, e.date);
    const u = ultimo.get(e.executor);
    if (!u || e.date > u) ultimo.set(e.executor, e.date);
  });

  const cadastro = new Map(employees.map(e => [e.name, e]));
  const nomes = new Set([...cadastro.keys(), ...primeiro.keys()]);
  const janelas = new Map<string, JanelaAtiva>();

  nomes.forEach(nome => {
    const cfg = cadastro.get(nome);
    const p = primeiro.get(nome);
    const u = ultimo.get(nome);

    let inicio = cfg?.startDate;
    let inicioInferido = false;
    if (!inicio && p) { inicio = toIsoDate(p); inicioInferido = true; }

    let fim = cfg?.endDate;
    let fimInferido = false;
    if (!fim && u) {
      const diaSeguinte = new Date(u);
      diaSeguinte.setDate(diaSeguinte.getDate() + 1);
      if (countWeekdays(diaSeguinte, hoje) > DIAS_UTEIS_PARADO_PARA_SAIDA) {
        fim = toIsoDate(u);
        fimInferido = true;
      }
    }

    janelas.set(nome, {
      inicio,
      fim,
      inicioInferido,
      fimInferido,
      semApontamento: !p && !cfg?.startDate,
    });
  });

  return janelas;
};
