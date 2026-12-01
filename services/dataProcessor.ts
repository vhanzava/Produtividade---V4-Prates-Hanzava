import { TimeEntry, EmployeeConfig, ClientConfig, ClientSummary, EmployeeSummary, DashboardSummary, DepartmentSummary, DepartmentType, ClientCategory, ImplementationType } from '../types';
import { mergeEmployees, canonicalizeEntries } from './employeeMerge';
import { getEmployeeMonthCost } from './employeeCost';
import { countWeekdays, fatorJornada, HORAS_POR_DIA } from './calendar';
import { buildActiveWindows } from './activeWindow';

/**
 * Prazo padrão de implementação, em meses, quando o cliente não tem
 * `implementationMonths` configurado. Define em quantas parcelas o fee de
 * setup é reconhecido.
 */
export const DEFAULT_IMPLEMENTATION_MONTHS = 3;

/**
 * Catálogo dos tipos de implementação e a categoria de receita de cada um.
 *
 * Regra do contrato: Estruturação e Destrava Receita são **Saber**; todo o
 * resto é **Ter** — setups, implementações e ferramental (site, CRM, landing
 * page). Manter a regra aqui, e não espalhada pela UI, é o que garante que a
 * classificação não dependa de alguém lembrar dela na hora de cadastrar.
 */
export const IMPLEMENTATION_TYPES: {
  value: ImplementationType;
  label: string;
  category: ClientCategory;
}[] = [
  { value: 'estruturacao', label: 'Estruturação', category: 'Saber' },
  { value: 'destrava_receita', label: 'Destrava Receita', category: 'Saber' },
  { value: 'setup', label: 'Setup', category: 'Ter' },
  { value: 'ferramental', label: 'Ferramental (site, CRM, LP)', category: 'Ter' },
  { value: 'outro', label: 'Outro', category: 'Ter' },
];

/** Tipo assumido quando o cliente não tem `implementationType` preenchido. */
export const DEFAULT_IMPLEMENTATION_TYPE: ImplementationType = 'setup';

/**
 * Constrói o índice que resolve nome de workspace do eKyte para o nome do
 * cliente cadastrado. Sem isso, uma workspace chamada "EIVA" e um cadastro
 * chamado "FT Containers" viram dois clientes: um com as horas e o custo, outro
 * com o fee — e a margem dos dois fica errada.
 */
export const buildClientNameIndex = (clients: ClientConfig[]): Map<string, string> => {
  const index = new Map<string, string>();
  const key = (value: string) => value.trim().toLowerCase();

  // Apelidos primeiro, nomes depois: um cliente de fato cadastrado nunca é
  // apelido de outro, então o nome próprio precisa prevalecer se houver
  // conflito. Numa passada só, a ordem do array decidiria — o que é acidente.
  clients.forEach(client => {
    client.aliases?.forEach(alias => {
      if (alias && alias.trim()) index.set(key(alias), client.name);
    });
  });
  clients.forEach(client => {
    index.set(key(client.name), client.name);
  });

  return index;
};

/** Nome canônico do cliente a que uma workspace pertence. */
export const resolveClientName = (workspace: string, index: Map<string, string>): string =>
  index.get(workspace.trim().toLowerCase()) ?? workspace;

/**
 * Fração do valor de contrato que de fato vira receita desta unidade.
 * Contrato originado fora repassa só uma parte (30% na V4 Prates Hanzava);
 * contrato próprio devolve 1.
 */
export const getRepasseRatio = (client: Pick<ClientConfig, 'repassePercent'>): number => {
  const pct = client.repassePercent;
  if (pct === undefined || pct === null || !Number.isFinite(pct)) return 1;
  return Math.min(100, Math.max(0, pct)) / 100;
};

/** Royalty da matriz, em % do valor de contrato. */
export const MATRIZ_PERCENT = 20;

/** Imposto sobre o faturamento, em %. */
export const TAX_PERCENT = 6;

/**
 * Fração do valor de contrato que de fato vira FATURAMENTO da unidade.
 *
 * O valor do contrato nunca foi receita: dele saem o royalty da matriz e o
 * imposto. Trabalhar com o fee cheio superestimava a receita em ~26% e, como o
 * custo de horas é real, inflava a margem de todo cliente.
 *
 * Em contrato de repasse a conta é outra: os 30% recebidos JÁ são líquidos da
 * matriz, então descontar o royalty de novo cobraria a matriz duas vezes —
 * ali incide apenas o imposto.
 */
export const getNetRevenueRatio = (client: Pick<ClientConfig, 'repassePercent'>): number => {
  const repasse = getRepasseRatio(client);
  const deducoes = repasse < 1 ? TAX_PERCENT : MATRIZ_PERCENT + TAX_PERCENT;
  return repasse * (1 - deducoes / 100);
};

/** Categoria em que a receita de implementação de um cliente é contabilizada. */
export const getImplementationCategory = (
  client: Pick<ClientConfig, 'implementationType'>,
): ClientCategory => {
  const type = client.implementationType || DEFAULT_IMPLEMENTATION_TYPE;
  return IMPLEMENTATION_TYPES.find(t => t.value === type)?.category || 'Ter';
};

/**
 * Categorias que o cliente ocupa segundo o CADASTRO (não o período filtrado):
 * a do recorrente, mais a da implementação quando há valor de setup.
 * Use em telas de configuração; no dashboard, prefira `ClientSummary.categories`,
 * que reflete o que de fato foi reconhecido no período.
 */
export const getClientCategories = (client: ClientConfig): ClientCategory[] => {
  const categories: ClientCategory[] = [client.category];
  if (client.oneTimeFee && client.oneTimeFee > 0) {
    const implCategory = getImplementationCategory(client);
    if (!categories.includes(implCategory)) categories.push(implCategory);
  }
  return categories;
};

// Helper: "01:30" -> 1.5
export const timeToDecimal = (timeStr: string): number => {
  if (!timeStr) return 0;
  const [hours, minutes] = timeStr.split(':').map(Number);
  if (isNaN(hours) || isNaN(minutes)) return 0;
  return hours + (minutes / 60);
};

// Helper: "24/11/2025" -> Date
export const parseDate = (dateStr: string): Date => {
  const [day, month, year] = dateStr.split('/').map(Number);
  return new Date(year, month - 1, day);
};

// Helper: Date -> "YYYY-MM"
export const getMonthKey = (date: Date): string => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
};

// Helper: Get months between two dates (inclusive)
export const getMonthsInRange = (start: Date, end: Date): string[] => {
  const months: string[] = [];
  const current = new Date(start.getFullYear(), start.getMonth(), 1);
  const last = new Date(end.getFullYear(), end.getMonth(), 1);

  while (current <= last) {
    months.push(getMonthKey(current));
    current.setMonth(current.getMonth() + 1);
  }
  return months;
};

// CSV Parser
export const parseCSV = (csvContent: string): TimeEntry[] => {
  const lines = csvContent.split(/\r?\n/);
  const entries: TimeEntry[] = [];
  const clean = (str: string) => str ? str.replace(/^"|"$/g, '').trim() : '';

  let headerIndex = -1;
  for(let i=0; i<lines.length; i++) {
    if (lines[i].includes('Executor') && lines[i].includes('Workspace')) {
      headerIndex = i;
      break;
    }
  }

  if (headerIndex === -1) return [];

  const headers = lines[headerIndex].split(';').map(clean);
  const executorIdx = headers.indexOf('Executor');
  const workspaceIdx = headers.indexOf('Workspace');
  const timeIdx = headers.indexOf('Realizado');
  const dateIdx = headers.indexOf('Data');

  if (executorIdx === -1 || workspaceIdx === -1 || timeIdx === -1 || dateIdx === -1) return [];

  for (let i = headerIndex + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;

    const matches = line.match(/(".*?"|[^";]+)(?=\s*;|\s*$)/g);
    const columns = matches ? matches.map(clean) : line.split(';').map(clean);

    if (columns.length <= Math.max(executorIdx, workspaceIdx, timeIdx, dateIdx)) continue;

    const realizedTime = columns[timeIdx];
    if (!realizedTime || realizedTime === '00:00' || realizedTime === '') continue;

    const decimalTime = timeToDecimal(realizedTime);
    if (decimalTime === 0) continue;

    const dateObj = parseDate(columns[dateIdx]);

    entries.push({
      id: `${i}-${Math.random()}`,
      executor: columns[executorIdx],
      workspace: columns[workspaceIdx],
      realizedTime: realizedTime,
      realizedDecimal: decimalTime,
      dateStr: columns[dateIdx],
      date: dateObj,
      monthKey: getMonthKey(dateObj)
    });
  }

  return entries;
};

// Helper: Get Brazilian Holidays for a given year
const getHolidays = (year: number): string[] => {
  const fixed = [
    `${year}-01-01`, // Confraternização Universal
    `${year}-04-21`, // Tiradentes
    `${year}-05-01`, // Dia do Trabalho
    `${year}-09-07`, // Independência do Brasil
    `${year}-10-12`, // Nossa Senhora Aparecida
    `${year}-11-02`, // Finados
    `${year}-11-15`, // Proclamação da República
    `${year}-11-20`, // Dia da Consciência Negra
    `${year}-12-25`, // Natal
  ];

  // Movable holidays (Easter based)
  const getEaster = (y: number) => {
    const a = y % 19;
    const b = Math.floor(y / 100);
    const c = y % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(y, month - 1, day);
  };

  const easter = getEaster(year);
  const addDays = (date: Date, days: number) => {
    const result = new Date(date);
    result.setDate(result.getDate() + days);
    return result.toISOString().split('T')[0];
  };

  const carnivalTue = addDays(easter, -47);
  const carnivalMon = addDays(easter, -48);
  const goodFriday = addDays(easter, -2);
  const corpusChristi = addDays(easter, 60);

  return [...fixed, carnivalMon, carnivalTue, goodFriday, corpusChristi];
};

// Dias úteis (seg–sex) do intervalo; feriados contam como dia útil. Ver calendar.ts.
const countWorkingDays = countWeekdays;

export const calculateSummary = (
  entries: TimeEntry[], 
  employees: EmployeeConfig[], 
  clients: ClientConfig[],
  startDateStr: string,
  endDateStr: string,
  /**
   * TODOS os apontamentos, não apenas os do filtro. Cliente de Saber reconhece
   * o faturamento no primeiro mês em que houve trabalho; se esse mês fosse
   * calculado sobre a janela filtrada, olhar só o mês seguinte faria dele "o
   * primeiro" e a receita reapareceria lá — o oposto da regra.
   */
  allEntries: TimeEntry[] = entries,
): {
  clientSummaries: ClientSummary[];
  employeeSummaries: EmployeeSummary[];
  departmentSummaries: DepartmentSummary[];
  dashboard: DashboardSummary;
} => {
  
  // Funde identidades duplicadas da mesma pessoa (nome x e-mail) antes de
  // qualquer conta. Feito aqui, na leitura, corrige todo período — presente e
  // histórico — sem depender de o cadastro ter sido limpo.
  const fusao = mergeEmployees(employees);
  employees = fusao.employees;
  entries = canonicalizeEntries(entries, fusao.canonicalByKey);

  // Período ativo de cada pessoa, calculado sobre a base inteira (não só o
  // filtro): o primeiro e o último apontamento de alguém podem estar fora da
  // janela olhada. Ver activeWindow.ts.
  const janelas = buildActiveWindows(employees, canonicalizeEntries(allEntries, fusao.canonicalByKey));

  const empMap = new Map(employees.map(e => [e.name, e]));
  const clientMap = new Map(clients.map(c => [c.name, c]));

  // Determine effective date range
  let start: Date;
  let end: Date;
  let hasDateFilter = !!(startDateStr && endDateStr);

  if (startDateStr && endDateStr) {
      start = new Date(startDateStr + 'T00:00:00');
      end = new Date(endDateStr + 'T00:00:00');
  } else if (entries.length > 0) {
      // Infer from entries if no filter provided
      const dates = entries.map(e => e.date.getTime());
      start = new Date(Math.min(...dates));
      end = new Date(Math.max(...dates));
      hasDateFilter = true; // Treat as if we have a range for calculation purposes
  } else {
      start = new Date();
      end = new Date();
      hasDateFilter = false;
  }

  const activeMonths = hasDateFilter ? getMonthsInRange(start, end) : [];

  const getProRataRatio = (monthKey: string, empStartStr?: string, empEndStr?: string): number => {
    // Base filter range
    let filterStart = new Date(start);
    let filterEnd = new Date(end);
    filterEnd.setHours(23, 59, 59, 999);

    // Apply Employee Constraints
    if (empStartStr) {
        const empStart = new Date(empStartStr + 'T00:00:00');
        if (empStart > filterStart) filterStart = empStart;
    }
    if (empEndStr) {
        const empEnd = new Date(empEndStr + 'T23:59:59');
        if (empEnd < filterEnd) filterEnd = empEnd;
    }

    if (!hasDateFilter && !empStartStr && !empEndStr) return 1;

    const [y, m] = monthKey.split('-').map(Number);
    const monthStart = new Date(y, m - 1, 1);
    const monthEnd = new Date(y, m, 0); 
    monthEnd.setHours(23, 59, 59, 999);

    const effectiveStart = filterStart > monthStart ? filterStart : monthStart;
    const effectiveEnd = filterEnd < monthEnd ? filterEnd : monthEnd;

    if (effectiveStart > effectiveEnd) return 0;

    const totalWorkingDaysInMonth = countWorkingDays(monthStart, monthEnd);
    if (totalWorkingDaysInMonth === 0) return 0;

    const workingDaysOverlap = countWorkingDays(effectiveStart, effectiveEnd);
    
    return workingDaysOverlap / totalWorkingDaysInMonth;
  };

  // 1. Calculate Costs
  // As horas chegam identificadas pela workspace do eKyte, que muitas vezes tem
  // nome diferente do cadastro. O índice abaixo traz tudo para o nome canônico
  // antes de somar, para que horas e fee caiam no mesmo cliente.
  const nameIndex = buildClientNameIndex(clients);

  // Primeiro mês em que cada cliente recebeu trabalho, calculado sobre a base
  // completa. É o mês de faturamento dos contratos de Saber: escopo fechado,
  // pago de uma vez, reconhecido quando a entrega começou de fato — e não na
  // data do contrato, que pode ser semanas antes de alguém tocar no projeto.
  const primeiroMesTrabalhado = new Map<string, string>();
  allEntries.forEach(entry => {
      const nome = resolveClientName(entry.workspace, nameIndex);
      const atual = primeiroMesTrabalhado.get(nome);
      if (!atual || entry.monthKey < atual) primeiroMesTrabalhado.set(nome, entry.monthKey);
  });
  const clientStats = new Map<string, { hours: number; cost: number }>();
  const empStats = new Map<string, { hours: number; cost: number }>();

  let totalHoursRealizedGlobal = 0;
  let totalCostGlobal = 0;

  // Horas realizadas agrupadas pela categoria do cliente atendido
  const hoursByVertical: Record<ClientCategory, number> = { Saber: 0, Ter: 0, Executar: 0 };

  entries.forEach(entry => {
    const empConfig = empMap.get(entry.executor);

    let hourlyRate = 0;
    if (empConfig) {
        // Reajustes "a partir de" e exceções pontuais: ver employeeCost.ts.
        const { cost, hours } = getEmployeeMonthCost(empConfig, entry.monthKey);
        hourlyRate = hours > 0 ? cost / hours : 0;
    }

    const taskCost = entry.realizedDecimal * hourlyRate;
    const clientName = resolveClientName(entry.workspace, nameIndex);

    const cStat = clientStats.get(clientName) || { hours: 0, cost: 0 };
    cStat.hours += entry.realizedDecimal;
    cStat.cost += taskCost;
    clientStats.set(clientName, cStat);

    const eStat = empStats.get(entry.executor) || { hours: 0, cost: 0 };
    eStat.hours += entry.realizedDecimal;
    eStat.cost += taskCost;
    empStats.set(entry.executor, eStat);

    // Atribui horas à vertical do cliente que foi atendido
    const clientCat = clientMap.get(clientName)?.category || 'Executar';
    hoursByVertical[clientCat] += entry.realizedDecimal;

    totalHoursRealizedGlobal += entry.realizedDecimal;
    totalCostGlobal += taskCost;
  });

  // 2. Calculate Revenue (Fee Recorrente + OneTime Fee)
  const clientSummaries: ClientSummary[] = [];
  let totalRevenueGlobal = 0;
  const revenueByCategory: Record<ClientCategory, number> = { 'Saber': 0, 'Ter': 0, 'Executar': 0 };

  const allClientNames = new Set([...clientMap.keys(), ...clientStats.keys()]);

  allClientNames.forEach(name => {
    const stat = clientStats.get(name) || { hours: 0, cost: 0 };
    const config = clientMap.get(name);
    
    // Acumulados em valor CHEIO de contrato — o mesmo que está no PDF, e
    // portanto auditável linha a linha. A conversão para faturamento acontece
    // uma vez só, no fim.
    let grossTotal = 0;
    let grossOneTime = 0;
    // Extras pontuais entram já líquidos ou brutos conforme o lançamento, por
    // isso são somados à parte e não passam pelo netRatio geral.
    let extraNet = 0;
    let extraGross = 0;
    const extrasPorCategoria = new Map<ClientCategory, number>();
    let netRatio = 1;
    let category: ClientCategory = 'Executar';
    let implementationCategory: ClientCategory = 'Ter';
    let isActive = true;

    if (config) {
        category = config.category;
        implementationCategory = getImplementationCategory(config);
        isActive = config.isActive;
        // Do valor de contrato saem royalty da matriz e imposto; em contrato de
        // repasse, só o imposto. O custo das horas é integral de qualquer forma,
        // então tratar o fee cheio como receita mostrava margem que não existe.
        netRatio = getNetRevenueRatio(config);
        
        // One Time Fee (Implementação/Setup) — reconhecimento por competência.
        //
        // Em TER o setup é entregue ao longo de vários meses, então lançar 100%
        // da receita no mês de início descasava receita e custo: a margem do mês
        // 1 estourava e a dos seguintes afundava sem nada ter mudado na operação.
        // Por isso o valor é diluído em `implementationMonths`.
        //
        // Em SABER é o oposto: projeto de escopo fechado, cobrado e pago de uma
        // vez. Diluir inventaria receita em meses onde nada foi faturado. O valor
        // entra inteiro no mês do contrato e zera nos seguintes — a margem então
        // se dilui sozinha, conforme o custo de horas continua correndo.
        //
        // Sem data de início do contrato não há como saber a janela, então nada
        // é reconhecido — o usuário precisa preencher a data em Configurações.
        if (config.oneTimeFee && config.oneTimeFee > 0 && config.contractStartDate) {
            const months = implementationCategory === 'Saber'
                ? 1
                : Math.max(1, Math.round(config.implementationMonths ?? DEFAULT_IMPLEMENTATION_MONTHS));
            const contractStart = new Date(config.contractStartDate + 'T00:00:00');
            let startMonthIndex = contractStart.getFullYear() * 12 + contractStart.getMonth();

            // Saber: âncora é o primeiro mês com hora apontada. Sem horas em
            // lugar nenhum, cai na data do contrato como aproximação.
            if (implementationCategory === 'Saber') {
                const mesTrabalho = primeiroMesTrabalhado.get(name);
                if (mesTrabalho) {
                    const [ty, tm] = mesTrabalho.split('-').map(Number);
                    startMonthIndex = ty * 12 + (tm - 1);
                }
            }
            const perMonth = config.oneTimeFee / months;

            activeMonths.forEach(m => {
                const [y, mo] = m.split('-').map(Number);
                const offset = (y * 12 + (mo - 1)) - startMonthIndex;
                if (offset >= 0 && offset < months) {
                    // Mesmo pro-rata do fee recorrente: filtrar meio mês mostra
                    // metade da parcela reconhecida naquele mês.
                    grossOneTime += perMonth * getProRataRatio(m);
                }
            });

            grossTotal += grossOneTime;
        }

        // Vigência do contrato governa a recorrência.
        //
        // Antes o fee era gerado para TODO mês do filtro, sem olhar se o
        // cliente ainda existia. Num filtro de 11 meses, clientes churnados
        // ressuscitavam e respondiam por mais da metade do faturamento
        // reportado — receita que nunca entrou.
        const mesIndice = (iso: string) => {
            const [y, mo] = iso.split('-').map(Number);
            return y * 12 + (mo - 1);
        };
        const inicioIdx = config.contractStartDate ? mesIndice(config.contractStartDate) : null;
        const fimIdx = config.contractEndDate ? mesIndice(config.contractEndDate) : null;

        activeMonths.forEach(m => {
            const idx = mesIndice(m);
            if (inicioIdx !== null && idx < inicioIdx) return;
            if (fimIdx !== null) {
                if (idx > fimIdx) return;
            } else if (!config.isActive) {
                // Churnado sem data de saída: não dá para saber quando parou
                // de pagar. Subestimar é melhor que inventar receita.
                return;
            }
            const monthlyFee = config.history[m] !== undefined ? config.history[m] : config.defaultFee;
            grossTotal += monthlyFee * getProRataRatio(m);
        });

        // Faturamento pontual: vale só no período que contém a data. Não se
        // repete, não se dilui, e some quando o filtro não alcança o dia.
        (config.extraRevenues || []).forEach(extra => {
            const quando = new Date(extra.date + 'T12:00:00');
            if (Number.isNaN(quando.getTime()) || quando < start || quando > end) return;
            const valor = Number(extra.amount) || 0;
            if (valor === 0) return;
            extraGross += valor;
            const liquido = extra.liquido ? valor : valor * netRatio;
            extraNet += liquido;
            const cat = extra.category || config.category;
            extrasPorCategoria.set(cat, (extrasPorCategoria.get(cat) || 0) + liquido);
        });
    }

    const totalFee = grossTotal * netRatio + extraNet;
    const realizedOneTimeFee = grossOneTime * netRatio;

    if (stat.hours > 0 || totalFee > 0 || config) {
        const operatingMargin = totalFee - stat.cost;
        const margin = totalFee > 0 ? (operatingMargin / totalFee) * 100 : 0;
        const isInadimplente = !!(config?.is_inadimplente);

        // Um cliente ocupa mais de uma categoria quando teve implementação
        // reconhecida no período: o recorrente numa, o setup na outra.
        const hasImplementation = realizedOneTimeFee > 0;
        const categories: ClientCategory[] = [category];
        if (hasImplementation && !categories.includes(implementationCategory)) categories.push(implementationCategory);
        // Um extra pode pertencer a outra categoria — comissão de Saber num
        // cliente de Executar, por exemplo — e precisa aparecer no filtro dela.
        extrasPorCategoria.forEach((_, cat) => { if (!categories.includes(cat)) categories.push(cat); });

        clientSummaries.push({
            name,
            totalHours: stat.hours,
            operationalCost: stat.cost,
            grossRevenue: grossTotal + extraGross,
            netRevenue: totalFee,
            implementationRevenue: realizedOneTimeFee,
            operatingMargin,
            margin,
            isActive,
            category,
            implementationCategory,
            categories,
            is_inadimplente: isInadimplente
        });

        // Inadimplentes: custo ainda é contabilizado, mas receita é excluída
        // do total real para não distorcer a lucratividade do período.
        if (isActive || totalFee > 0) {
            if (!isInadimplente) {
                totalRevenueGlobal += totalFee;
                // Receita dividida por natureza: o fee recorrente pertence à
                // categoria de operação do cliente; a implementação pertence à
                // categoria do que foi entregue (Saber para Estruturação e
                // Destrava Receita, Ter para setups e ferramental).
                revenueByCategory[category] += totalFee - realizedOneTimeFee - extraNet;
                // Extras podem ter categoria própria (uma comissão de Saber
                // num cliente de Executar, por exemplo).
                extrasPorCategoria.forEach((valor, cat) => { revenueByCategory[cat] += valor; });
                if (hasImplementation) {
                    revenueByCategory[implementationCategory] += realizedOneTimeFee;
                }
            }
        }
    }
  });

  // 3. Employee & Department Capacity
  const employeeSummaries: EmployeeSummary[] = [];
  const deptStats = new Map<string, { realized: number; capacity: number; count: number }>();
  const departments: DepartmentType[] = ['Criação', 'Atendimento', 'Gestão de Tráfego', 'Gestão', 'Outros'];
  departments.forEach(d => deptStats.set(d, { realized: 0, capacity: 0, count: 0 }));

  // Capacidade total distribuída pelas verticais configuradas em cada player
  const capacityByVertical: Record<ClientCategory, number> = { Saber: 0, Ter: 0, Executar: 0 };

  /**
   * Colaborador que já saiu antes do período, ou que ainda nem entrou, não
   * deve constar: aparecia com capacidade e ocupação zeradas, empurrando a
   * média do departamento para baixo e sugerindo ociosidade que não existe.
   * Quem saiu no meio do período continua aparecendo — as horas dele são reais.
   */
  // Usa o período ativo (cadastro ou inferido dos apontamentos), não só as
  // datas do cadastro: quem parou de apontar há semanas e nunca recebeu data
  // de saída também deixa de somar capacidade.
  const isEmployeeInPeriod = (name: string): boolean => {
      const j = janelas.get(name);
      if (!j || j.semApontamento) return false;
      if (j.fim && new Date(j.fim + 'T23:59:59') < start) return false;
      if (j.inicio && new Date(j.inicio + 'T00:00:00') > end) return false;
      return true;
  };

  const allEmpNames = new Set(
      [...empMap.keys(), ...empStats.keys()].filter(name =>
          // Com horas apontadas, entra de qualquer jeito: o custo é real.
          (empStats.get(name)?.hours ?? 0) > 0 || isEmployeeInPeriod(name)
      )
  );

  allEmpNames.forEach(name => {
      const stat = empStats.get(name) || { hours: 0, cost: 0 };
      const config = empMap.get(name);
      const janela = janelas.get(name);
      const inicioAtivo = janela?.inicio;
      const fimAtivo = janela?.fim;
      // "Sem executor" é apontamento órfão, não uma pessoa: não tem capacidade.
      const temCapacidade = name !== 'Sem executor' && !!janela && !janela.semApontamento;
      const horasDia = HORAS_POR_DIA * fatorJornada(config?.defaultHours);

      let totalCapacity = 0;
      let dept: string = 'Outros';

      const playerVerticals: ClientCategory[] = config?.verticals?.length
          ? config.verticals
          : ['Executar'];
      const vertHours = config?.verticalHours || {};
      // Usa horas manuais se pelo menos uma vertical do player tiver valor configurado
      const useManual = playerVerticals.some(v => (vertHours[v] ?? 0) > 0);

      if (config) dept = config.department;

      if (!temCapacidade) {
          // Sem capacidade: entra só com as horas (e o custo) que apontou.
      } else if (config) {
          if (useManual) {
              // Capacidade manual: horas DIÁRIAS × dias úteis do mês × proRata
              // Mesma lógica do auto (8h × dias úteis), mas com o valor configurado pelo usuário
              activeMonths.forEach(m => {
                  const [y, month] = m.split('-').map(Number);
                  const monthStart = new Date(y, month - 1, 1);
                  const monthEnd = new Date(y, month, 0);
                  const workingDays = countWorkingDays(monthStart, monthEnd);
                  const ratio = getProRataRatio(m, inicioAtivo, fimAtivo);
                  playerVerticals.forEach(v => {
                      const dailyH = vertHours[v] ?? 0;
                      const contribution = workingDays * dailyH * ratio;
                      capacityByVertical[v] += contribution;
                      totalCapacity += contribution;
                  });
              });
          } else {
              // Auto: 8h (× fração da jornada) × dias úteis reais do mês,
              // dividido igualmente entre verticais
              activeMonths.forEach(m => {
                  const [y, month] = m.split('-').map(Number);
                  const monthStart = new Date(y, month - 1, 1);
                  const monthEnd = new Date(y, month, 0);
                  const monthlyCap = countWorkingDays(monthStart, monthEnd) * horasDia;
                  const ratio = getProRataRatio(m, inicioAtivo, fimAtivo);
                  totalCapacity += monthlyCap * ratio;
              });
              const share = totalCapacity / playerVerticals.length;
              playerVerticals.forEach(v => { capacityByVertical[v] += share; });
          }
      } else {
          // Sem cadastro: período ativo vem só dos apontamentos
          activeMonths.forEach(m => {
              const [y, month] = m.split('-').map(Number);
              const monthStart = new Date(y, month - 1, 1);
              const monthEnd = new Date(y, month, 0);
              const monthlyCap = countWorkingDays(monthStart, monthEnd) * horasDia;
              totalCapacity += monthlyCap * getProRataRatio(m, inicioAtivo, fimAtivo);
          });
          const share = totalCapacity / playerVerticals.length;
          playerVerticals.forEach(v => { capacityByVertical[v] += share; });
      }

      if (temCapacidade && totalCapacity === 0 && activeMonths.length === 0) totalCapacity = 160;

      employeeSummaries.push({
          name,
          totalHours: stat.hours,
          capacityHours: totalCapacity,
          utilizationRate: totalCapacity > 0 ? (stat.hours / totalCapacity) * 100 : 0,
          costGenerated: stat.cost,
          department: dept,
          verticals: playerVerticals,
          endDate: config?.endDate,
          capacidadeDesde: temCapacidade ? inicioAtivo : undefined,
          capacidadeAte: temCapacidade ? fimAtivo : undefined,
          periodoInferido: !!(janela?.inicioInferido || janela?.fimInferido),
      });

      const dStat = deptStats.get(dept)!;
      dStat.realized += stat.hours;
      dStat.capacity += totalCapacity;
      dStat.count += 1;
      deptStats.set(dept, dStat);
  });

  const departmentSummaries: DepartmentSummary[] = [];
  let totalCapacityGlobal = 0;

  departments.forEach(dept => {
      const s = deptStats.get(dept)!;
      if (s.count > 0 || s.capacity > 0) {
          departmentSummaries.push({
              name: dept,
              totalHoursRealized: s.realized,
              totalCapacityHours: s.capacity,
              utilizationRate: s.capacity > 0 ? (s.realized / s.capacity) * 100 : 0,
              headcount: s.count
          });
          totalCapacityGlobal += s.capacity;
      }
  });

  const operatingMarginGlobal = totalRevenueGlobal - totalCostGlobal;
  const overallMargin = totalRevenueGlobal > 0 ? (operatingMarginGlobal / totalRevenueGlobal) * 100 : 0;
  const globalCapacityRate = totalCapacityGlobal > 0 ? (totalHoursRealizedGlobal / totalCapacityGlobal) * 100 : 0;

  return {
    clientSummaries: clientSummaries.sort((a, b) => b.operatingMargin - a.operatingMargin),
    employeeSummaries: employeeSummaries.sort((a, b) => b.utilizationRate - a.utilizationRate),
    departmentSummaries: departmentSummaries.sort((a, b) => b.utilizationRate - a.utilizationRate),
    dashboard: {
      totalRevenue: totalRevenueGlobal,
      totalCost: totalCostGlobal,
      operatingMargin: operatingMarginGlobal,
      overallMargin,
      totalHours: totalHoursRealizedGlobal,
      totalCapacityHours: totalCapacityGlobal,
      globalCapacityRate,
      revenueByCategory,
      hoursByVertical,
      capacityByVertical,
      monthsInPeriod: activeMonths.length,
      // Conta só os meses do filtro que têm hora lançada: é o que revela a
      // comparação entre receita de muitos meses e custo de poucos.
      monthsWithEntries: new Set(entries.map(e => e.monthKey)).size,
    }
  };
};
