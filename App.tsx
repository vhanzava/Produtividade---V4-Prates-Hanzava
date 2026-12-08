import React, { useState, useEffect, useMemo } from 'react';
import { parseCSV, calculateSummary, buildClientNameIndex, resolveClientName } from './services/dataProcessor';
import { TimeEntry, EmployeeConfig, ClientConfig, UserSession, SystemBackup, HealthInput } from './types';
import FileUpload from './components/FileUpload';
import EkyteSync from './components/EkyteSync';
import { EkyteSyncResult } from './services/ekyteSync';
import Dashboard from './components/Dashboard';
import Settings from './components/Settings';
import Login from './components/Login';
import HealthDashboard from './components/HealthDashboard';
import { LayoutDashboard, Settings as SettingsIcon, LogOut, RefreshCw, Cloud, CloudOff, Info, HeartPulse, BarChart2, Loader, ShieldAlert } from 'lucide-react';
import { supabase } from './lib/supabase';
import { buildSession, fetchAccess } from './services/auth';
import { mergeEmployees, canonicalizeEntries } from './services/employeeMerge';

// O cabeçalho é claro; campos escuros nele viravam dois retângulos pretos
// disputando atenção com os botões de ação ao lado.
const DATE_INPUT_STYLE = "bg-white text-gray-900 border-gray-300 rounded-md focus:ring-2 focus:ring-brand-600/20 focus:border-brand-600 sm:text-sm px-2 py-1.5 border tnum";
// Variante clara para o card de estado vazio (fundo branco). Constante separada
// em vez de sobrescrever a de cima: com o Tailwind via CDN, classes conflitantes
// são resolvidas pela ordem da folha de estilo, não pela ordem no atributo.
const DATE_INPUT_STYLE_LIGHT = DATE_INPUT_STYLE;

const App: React.FC = () => {
  // Auth State
  const [session, setSession] = useState<UserSession | null>(null);
  // Enquanto o Supabase não devolve a sessão salva, mostrar o Login faria a
  // tela piscar a cada refresh mesmo com o usuário já logado.
  const [isRestoringSession, setIsRestoringSession] = useState(true);

  // Autenticado mas fora da lista de autorizados. Merece tela própria: sem ela
  // a pessoa veria a ferramenta vazia e acharia que está quebrada.
  const [accessDenied, setAccessDenied] = useState(false);

  // Restaura a sessão do Supabase (fica no storage do browser) e acompanha
  // logout/expiração vindos de qualquer aba.
  useEffect(() => {
    const resolveAccess = async (email: string | undefined) => {
      if (!email) {
        setSession(null);
        setAccessDenied(false);
        return;
      }
      const access = await fetchAccess(email);
      if (access.status === 'ok') {
        setSession(access.session);
        setAccessDenied(false);
      } else if (access.status === 'denied') {
        setSession(null);
        setAccessDenied(true);
      } else {
        // Falha de rede não é negativa de acesso: manter a pessoa logada com as
        // permissões da lista embutida é melhor que expulsá-la por instabilidade.
        console.error('[auth] não foi possível verificar o acesso:', access.message);
        setSession(buildSession(email));
        setAccessDenied(false);
      }
    };

    supabase.auth.getSession().then(async ({ data }) => {
      await resolveAccess(data.session?.user?.email);
      setIsRestoringSession(false);
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, authSession) => {
      resolveAccess(authSession?.user?.email);
    });

    return () => listener.subscription.unsubscribe();
  }, []);

  const handleLogout = async () => {
    await supabase.auth.signOut();
    setSession(null);
    setAccessDenied(false);
  };

  // App State
  const [entries, setEntries] = useState<TimeEntry[]>([]);
  const [employees, setEmployees] = useState<EmployeeConfig[]>([]);
  const [clients, setClients] = useState<ClientConfig[]>([]);
  const [healthInputs, setHealthInputs] = useState<Record<string, HealthInput>>({});
  const [allHealthInputs, setAllHealthInputs] = useState<HealthInput[]>([]);
  const [healthHistory, setHealthHistory] = useState<any[]>([]);
  const [activeTab, setActiveTab] = useState<'dashboard' | 'health' | 'settings'>('dashboard');
  const [currentModule, setCurrentModule] = useState<'none' | 'productivity' | 'health'>('none');
  
  // Date Filtering
  // A escolha de período é do usuário e precisa sobreviver ao reload: sem isso
  // ele reajusta o filtro em toda abertura da ferramenta.
  const PERIODO_KEY = 'ferramenta.periodo';
  const periodoSalvo = (): { start: string; end: string } | null => {
    try {
      const cru = localStorage.getItem(PERIODO_KEY);
      if (!cru) return null;
      const p = JSON.parse(cru);
      return /^\d{4}-\d{2}-\d{2}$/.test(p?.start) && /^\d{4}-\d{2}-\d{2}$/.test(p?.end) ? p : null;
    } catch { return null; }
  };
  const [startDate, setStartDate] = useState<string>(() => periodoSalvo()?.start || '');
  const [endDate, setEndDate] = useState<string>(() => periodoSalvo()?.end || '');

  useEffect(() => {
    if (!startDate || !endDate) return;
    // localStorage falha em janela privada e com armazenamento bloqueado;
    // perder a preferência é aceitável, quebrar a tela não.
    try { localStorage.setItem(PERIODO_KEY, JSON.stringify({ start: startDate, end: endDate })); } catch {}
  }, [startDate, endDate]);
  
  // Sync State
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSync, setLastSync] = useState<string>('');

  // Detect Offline/Test Mode based on Supabase URL
  // @ts-ignore
  const isOfflineMode = !supabase.supabaseUrl || supabase.supabaseUrl.includes('placeholder');

  // Período padrão e persistência do filtro.
  //
  // Antes o filtro era derivado do min/max dos apontamentos carregados, então
  // abrir a ferramenta jogava a visão para o primeiro apontamento já existente —
  // meses atrás — e obrigava a reajustar toda vez. Agora vale a última escolha
  // do próprio usuário; sem histórico, o mês vigente.
  const applyDefaultPeriod = () => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    setStartDate(prev => prev || fmt(new Date(now.getFullYear(), now.getMonth(), 1)));
    setEndDate(prev => prev || fmt(new Date(now.getFullYear(), now.getMonth() + 1, 0)));
  };

  // Initial Load from Cloud
  useEffect(() => {
    if (session?.isAuthenticated) {
        if (isOfflineMode) {
            console.log("App em Modo Offline: Pulando busca inicial de dados.");
            applyDefaultPeriod();
            return;
        }
        if (session.healthOnly) {
            // Leitor do Health Score: nada de app_state (custos, salários,
            // apontamentos). Só a lista de clientes, sem dados financeiros
            // além do fee, servida por uma função do banco.
            setCurrentModule('health');
            fetchHealthClients();
        } else {
            fetchCloudData();
        }
        fetchHealthInputs();
        fetchHealthHistory();
    }
  }, [session]);

  const fetchHealthClients = async () => {
      try {
          const { data, error } = await supabase.rpc('health_clients');
          if (error) throw error;
          setClients((data || []) as ClientConfig[]);
      } catch (err) {
          console.error("Erro ao buscar clientes do Health Score:", err);
          setStatusMsg("Erro na conexão com a nuvem.");
      }
  }; // isOfflineMode é constante, não precisa estar na dependência

  const fetchHealthHistory = async () => {
      try {
          const { data, error } = await supabase
              .from('health_score_history')
              .select('*')
              .order('changed_at', { ascending: false })
              .limit(200);
          if (error) throw error;
          if (data) setHealthHistory(data);
      } catch (err) {
          console.error("Erro ao buscar histórico de health score:", err);
      }
  };

  const fetchHealthInputs = async () => {
      try {
          const { data, error } = await supabase.from('health_inputs').select('*').order('month_key', { ascending: true });
          if (error) throw error;
          if (data) {
              console.log('[HS-FETCH] Total linhas recebidas do banco:', data.length);
              // Log de clientes com múltiplas entradas (possível causa de conflito)
              const counts: Record<string, number> = {};
              data.forEach((r: any) => { counts[r.client_id] = (counts[r.client_id] || 0) + 1; });
              const duplicates = Object.entries(counts).filter(([, c]) => c > 1);
              if (duplicates.length > 0) console.warn('[HS-FETCH] ⚠️ Clientes com múltiplas linhas:', duplicates);
              const allInputs: HealthInput[] = data.map((row: any) => ({
                  clientId: row.client_id,
                  monthKey: row.month_key,
                  checkin: row.checkin,
                  whatsapp: row.whatsapp,
                  adimplencia: row.adimplencia,
                  recarga: row.recarga,
                  roi_bucket: row.roi_bucket,
                  growth: row.growth,
                  engagement_vs_avg: row.engagement_vs_avg,
                  checkin_produtivo: row.checkin_produtivo,
                  progresso: row.progresso,
                  relacionamento_interno: row.relacionamento_interno,
                  aviso_previo: row.aviso_previo,
                  pesquisa_respondida: row.pesquisa_respondida,
                  csat_tecnico: row.csat_tecnico,
                  nps: row.nps,
                  mhs: row.mhs,
                  pesquisa_geral_respondida: row.pesquisa_geral_respondida,
                  results_focus: row.results_focus,
                  social_profile: row.social_profile,
                  espera_resultado_mensuravel: row.espera_resultado_mensuravel,
                  mensura_resultado_financeiro: row.mensura_resultado_financeiro,
                  cliente_apto_pesquisa: row.cliente_apto_pesquisa,
                  last_updated_engagement: row.last_updated_engagement,
                  last_updated_results: row.last_updated_results,
                  last_updated_relationship: row.last_updated_relationship,
                  last_updated_surveys: row.last_updated_surveys,
                  lastUpdated: row.last_updated || row.updated_at
              }));

              setAllHealthInputs(allInputs);

              const inputs: Record<string, HealthInput> = {};
              // Since we ordered by month_key ascending, iterating through will overwrite with the latest
              allInputs.forEach(input => {
                  inputs[input.clientId] = input;
              });
              setHealthInputs(inputs);
          }
      } catch (err) {
          console.error("Erro ao buscar health inputs:", err);
      }
  };

  const saveHealthInput = async (input: HealthInput) => {
      // Captura estado anterior ANTES de atualizar o estado local
      const oldInput = healthInputs[input.clientId] || null;
      const isNewRecord = !oldInput;

      // Update local state immediately
      setHealthInputs(prev => ({ ...prev, [input.clientId]: input }));

      if (isOfflineMode) {
          setStatusMsg("Avaliação salva localmente (Offline).");
          setTimeout(() => setStatusMsg(null), 3000);
          return;
      }

      try {
          const payload = {
              client_id: input.clientId,
              month_key: input.monthKey,
              checkin: input.checkin,
              whatsapp: input.whatsapp,
              adimplencia: input.adimplencia,
              recarga: input.recarga,
              roi_bucket: input.roi_bucket,
              growth: input.growth,
              engagement_vs_avg: input.engagement_vs_avg,
              checkin_produtivo: input.checkin_produtivo,
              progresso: input.progresso,
              relacionamento_interno: input.relacionamento_interno,
              aviso_previo: input.aviso_previo,
              pesquisa_respondida: input.pesquisa_respondida,
              csat_tecnico: input.csat_tecnico,
              nps: input.nps,
              mhs: input.mhs,
              pesquisa_geral_respondida: input.pesquisa_geral_respondida,

              // Metadata e qualificadores
              results_focus: input.results_focus,
              social_profile: input.social_profile,
              espera_resultado_mensuravel: input.espera_resultado_mensuravel,
              mensura_resultado_financeiro: input.mensura_resultado_financeiro,
              cliente_apto_pesquisa: input.cliente_apto_pesquisa,
              last_updated_engagement: input.last_updated_engagement,
              last_updated_results: input.last_updated_results,
              last_updated_relationship: input.last_updated_relationship,
              last_updated_surveys: input.last_updated_surveys,
              last_updated: input.lastUpdated,
              updated_at: new Date().toISOString()
          };

          // === DEBUG LOGS (remover após diagnóstico) ===
          console.log('[HS-SAVE] Iniciando save para:', input.clientId, '| mês:', input.monthKey);
          console.log('[HS-SAVE] Usuário:', session?.email);

          // Estratégia robusta: UPDATE primeiro → se não atualizou nenhuma linha, INSERT
          const { data: updatedRows, error: updateError } = await supabase
            .from('health_inputs')
            .update(payload)
            .eq('client_id', input.clientId)
            .eq('month_key', input.monthKey)
            .select();

          console.log('[HS-SAVE] UPDATE result → rows:', updatedRows?.length ?? 'null', '| error:', updateError?.message ?? 'none');
          if (updatedRows && updatedRows.length > 0) {
              console.log('[HS-SAVE] Dados gravados no banco (amostra):', {
                  client_id: updatedRows[0].client_id,
                  month_key: updatedRows[0].month_key,
                  checkin: updatedRows[0].checkin,
                  aviso_previo: updatedRows[0].aviso_previo,
                  nps: updatedRows[0].nps,
                  updated_at: updatedRows[0].updated_at,
              });
          }

          if (updateError) throw updateError;

          if (!updatedRows || updatedRows.length === 0) {
              console.log('[HS-SAVE] Nenhuma linha atualizada → tentando INSERT...');
              const { data: insertedRows, error: insertError } = await supabase
                .from('health_inputs')
                .insert(payload)
                .select();

              console.log('[HS-SAVE] INSERT result → rows:', insertedRows?.length ?? 'null', '| error:', insertError?.message ?? 'none');
              if (insertError) throw insertError;
          }

          // Verificação imediata: re-lê do banco para confirmar que o dado persistiu
          const { data: verifyRows } = await supabase
              .from('health_inputs')
              .select('client_id, month_key, checkin, aviso_previo, nps, updated_at')
              .eq('client_id', input.clientId)
              .eq('month_key', input.monthKey);
          console.log('[HS-VERIFY] Leitura imediata do banco após save:', verifyRows);

          // Registro manual no histórico com autoria e diff old→new
          const TRACKED_FIELDS = [
              'checkin','whatsapp','adimplencia','recarga',
              'roi_bucket','growth','engagement_vs_avg',
              'checkin_produtivo','progresso','relacionamento_interno',
              'aviso_previo','pesquisa_respondida',
              'csat_tecnico','nps','mhs','pesquisa_geral_respondida',
              'results_focus','social_profile',
              'espera_resultado_mensuravel','mensura_resultado_financeiro','cliente_apto_pesquisa'
          ];

          const buildSnapshot = (src: HealthInput | null) => {
              if (!src) return null;
              return TRACKED_FIELDS.reduce((acc, f) => {
                  acc[f] = (src as any)[f] ?? null;
                  return acc;
              }, {} as Record<string, any>);
          };

          const historyEntry = {
              operation: isNewRecord ? 'INSERT' : 'UPDATE',
              client_id: input.clientId,
              month_key: input.monthKey,
              changed_by: session?.email || 'desconhecido',
              old_values: buildSnapshot(oldInput),
              new_values: buildSnapshot(input),
              changed_at: new Date().toISOString()
          };

          const { error: histErr } = await supabase
              .from('health_score_history')
              .insert(historyEntry);

          if (histErr) console.warn("Aviso: histórico não registrado:", histErr.message);

          // Atualiza allHealthInputs diretamente sem re-fetch completo.
          // Isso evita que o fetchHealthInputs() sobrescreva o update otimista
          // com dados potencialmente stale do banco (causa do "snap-back").
          setAllHealthInputs(prev => {
              const idx = prev.findIndex(
                  i => i.clientId === input.clientId && i.monthKey === input.monthKey
              );
              if (idx >= 0) {
                  const updated = [...prev];
                  updated[idx] = input;
                  return updated;
              }
              return [...prev, input];
          });

          // Re-assert o estado otimista (garante que healthInputs não seja
          // sobrescrito por nenhum setState pendente de renders anteriores)
          setHealthInputs(prev => ({ ...prev, [input.clientId]: input }));

          // Busca apenas o histórico (não re-fetcha health_inputs para evitar snap-back)
          await fetchHealthHistory();
          setStatusMsg("Avaliação salva na nuvem!");
      } catch (err: any) {
          console.error("Erro ao salvar health input:", err);
          setStatusMsg(`Erro ao salvar: ${err.message || 'Erro desconhecido'}`);
      } finally {
          setTimeout(() => setStatusMsg(null), 3000);
      }
  };

  const fetchCloudData = async () => {
      setIsSyncing(true);
      try {
          const { data, error } = await supabase
            .from('app_state')
            .select('*')
            .limit(1)
            .single();

          if (error) {
              if (error.code === 'PGRST116') {
                  console.log("Banco de dados inicializado vazio.");
                  setEntries([]);
                  setEmployees([]);
                  setClients([]);
                  applyDefaultPeriod();
                  return;
              }
              throw error;
          }

          if (data) {
              const loadedEntries = (data.entries || []).map((e: any) => ({
                  ...e,
                  date: new Date(e.date)
              }));

              setEntries(loadedEntries);
              setEmployees(data.employees || []);
              setClients(data.clients || []);

              // O período NÃO é mais inferido dos apontamentos carregados: isso
              // jogava a visão para o primeiro apontamento da base, meses atrás.
              applyDefaultPeriod();
              
              if (data.updated_at) {
                  const date = new Date(data.updated_at);
                  setLastSync(date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }));
              }
          }
      } catch (err: any) {
          console.error("Erro ao buscar dados:", err);
          // Em offline real, não mostramos erro crítico, apenas fallback
          setStatusMsg("Erro na conexão com a nuvem.");
      } finally {
          setIsSyncing(false);
      }
  };

  const saveToCloud = async (
      newEntries: TimeEntry[],
      newEmps: EmployeeConfig[],
      newClients: ClientConfig[],
      successMsg?: string
  ) => {
      if (!session?.isMaster) return;

      // Em modo offline/teste, simulamos o salvamento
      if (isOfflineMode) {
          setLastSync(new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }));
          setStatusMsg(successMsg || "Ambiente de Teste: Dados atualizados localmente.");
          setTimeout(() => setStatusMsg(null), 5000);
          return;
      }

      setIsSyncing(true);
      try {
          const { error } = await supabase
            .from('app_state')
            .upsert({
                id: 1,
                entries: newEntries,
                employees: newEmps,
                clients: newClients,
                updated_at: new Date().toISOString()
            });

          if (error) throw error;
          
          setLastSync(new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }));
          setStatusMsg(successMsg || "Dados sincronizados com a nuvem!");
          setTimeout(() => setStatusMsg(null), successMsg ? 6000 : 3000);

      } catch (err: any) {
          console.error("Erro ao salvar:", err);
          setStatusMsg(`Erro ao salvar: ${err.message || 'Falha de conexão'}`);
      } finally {
          setIsSyncing(false);
      }
  };

  // -- Ingestão de apontamentos (compartilhada entre CSV e eKyte) --
  //
  // Substitui tudo que já existia dentro da janela [rangeStart, rangeEnd] pelos
  // registros recém-chegados — a origem é a fonte da verdade para aquele período —
  // e cadastra automaticamente executores e workspaces ainda desconhecidos.
  const ingestEntries = (
      newEntries: TimeEntry[],
      rangeStart: number,
      rangeEnd: number,
      options?: { workspaceStatus?: Map<string, boolean>; emailsByExecutor?: Record<string, string>; buildMessage?: (added: { newEmps: number; newClients: number }) => string }
  ) => {
    const workspaceStatus = options?.workspaceStatus;
    const nonOverlappingEntries = entries.filter(e => {
        const t = e.date.getTime();
        return t < rangeStart || t > rangeEnd;
    });

    // Dedupe por id: apontamentos do eKyte têm id estável, então sincronizar
    // períodos sobrepostos não duplica horas.
    const byId = new Map<string, TimeEntry>();
    [...nonOverlappingEntries, ...newEntries].forEach(e => byId.set(e.id, e));
    const mergedEntries = Array.from(byId.values());

    const uniqueExecutors = Array.from(new Set(newEntries.map(e => e.executor)));
    const uniqueWorkspaces = Array.from(new Set(newEntries.map(e => e.workspace)));

    const existingEmpMap = new Map(employees.map(e => [e.name, e]));
    const newEmps: EmployeeConfig[] = [];
    uniqueExecutors.forEach(name => {
         if (!existingEmpMap.has(name)) {
             newEmps.push({
                 name,
                 department: 'Outros',
                 defaultCost: 0,
                 defaultHours: 160,
                 history: {}
             });
         }
    });
    // Grava a base já fundida: identidades duplicadas da mesma pessoa (nome x
    // e-mail) viram um colaborador só, e os apontamentos passam a apontar para
    // o nome canônico. Sem isso cada sincronização recriaria a duplicata.
    const fusaoEmp = mergeEmployees([...employees, ...newEmps]);
    // E-mail de login vindo do eKyte, só onde o cadastro ainda não tem um:
    // um e-mail digitado à mão em Configurações nunca é sobrescrito.
    const emails = options?.emailsByExecutor || {};
    const updatedEmps = fusaoEmp.employees.map(e =>
        e.email || !emails[e.name] ? e : { ...e, email: emails[e.name] });
    const entriesCanon = canonicalizeEntries(mergedEntries, fusaoEmp.canonicalByKey);

    // O cadastro automático precisa enxergar APELIDOS, não só nomes.
    //
    // Comparando apenas por nome, uma workspace já apelidada era tratada como
    // desconhecida e recriada como cliente novo a cada sincronização — o que
    // desfazia o merge silenciosamente. Pior: com o registro recriado, o nome
    // próprio passa a vencer o apelido no índice e as horas voltavam para ele,
    // separadas do fee. É o caso EIVA (workspace) x FT Containers (cadastro).
    const indiceNomes = buildClientNameIndex(clients);
    const newClientsList: ClientConfig[] = [];
    uniqueWorkspaces.forEach(name => {
         const canonico = resolveClientName(name, indiceNomes);
         // resolveClientName devolve o próprio nome quando não conhece a
         // workspace; conhecer significa ter voltado outro nome, ou o mesmo
         // por já estar cadastrado.
         if (indiceNomes.has(name.trim().toLowerCase())) return;
         if (newClientsList.some(c => c.name === canonico)) return;
         newClientsList.push({
             name,
             // Só vale para clientes novos: o isActive de quem já está
             // cadastrado é decisão comercial e não é sobrescrito pelo eKyte.
             isActive: workspaceStatus?.get(name) ?? true,
             category: 'Executar',
             defaultFee: 0,
             history: {}
         });
    });
    const updatedClients = [...clients, ...newClientsList];

    setEntries(entriesCanon);
    setEmployees(updatedEmps);
    setClients(updatedClients);

    const added = { newEmps: newEmps.length, newClients: newClientsList.length };
    saveToCloud(entriesCanon, updatedEmps, updatedClients, options?.buildMessage?.(added));

    return added;
  };

  // -- CSV Import Logic (Merge) --
  const handleDataLoaded = (csvContent: string) => {
    const newEntries = parseCSV(csvContent);
    if (newEntries.length === 0) {
        setStatusMsg("Nenhum dado encontrado no CSV.");
        setTimeout(() => setStatusMsg(null), 3000);
        return;
    }

    const newDates = newEntries.map(e => e.date.getTime());
    const minNewDate = Math.min(...newDates);
    const maxNewDate = Math.max(...newDates);

    ingestEntries(newEntries, minNewDate, maxNewDate);

    setStartDate(new Date(minNewDate).toISOString().split('T')[0]);
    setEndDate(new Date(maxNewDate).toISOString().split('T')[0]);
  };

  // -- Sincronização direta com o eKyte --
  const handleEkyteSynced = (result: EkyteSyncResult) => {
    const rangeStart = new Date(startDate + 'T00:00:00').getTime();
    const rangeEnd = new Date(endDate + 'T23:59:59').getTime();

    if (result.stats.imported === 0) {
        setStatusMsg("eKyte: nenhum apontamento encontrado no período selecionado.");
        setTimeout(() => setStatusMsg(null), 5000);
        return;
    }

    ingestEntries(result.entries, rangeStart, rangeEnd, {
        workspaceStatus: new Map(result.workspaces.map(w => [w.name, w.isActive])),
        emailsByExecutor: result.emailsByExecutor,
        buildMessage: ({ newEmps, newClients }) => {
            const extras: string[] = [];
            if (newEmps > 0) extras.push(`${newEmps} novo(s) colaborador(es)`);
            if (newClients > 0) extras.push(`${newClients} novo(s) cliente(s)`);

            // Apontamento sem executor some do custo; sem workspace não casa com
            // cliente nenhum. Avisar é essencial: da primeira vez isso passou
            // despercebido e 118h foram parar numa linha "Sem executor".
            const alertas: string[] = [];
            if (result.stats.semExecutor > 0) alertas.push(`${result.stats.semExecutor} sem executor`);
            if (result.stats.semWorkspace > 0) alertas.push(`${result.stats.semWorkspace} sem workspace`);
            // Período incompleto é pior que erro: os números parecem plausíveis
            // e ninguém desconfia. Precisa gritar.
            if (result.stats.truncated) alertas.push('PERÍODO INCOMPLETO — reduza o intervalo e sincronize por partes');

            return `eKyte: ${result.stats.imported} apontamento(s) importado(s)` +
                (extras.length > 0 ? ` — ${extras.join(', ')}` : '') +
                (alertas.length > 0 ? ` ⚠️ Atenção: ${alertas.join(', ')}` : '');
        }
    });
  };

  // -- Backup Import Logic (Replace All) --
  const handleBackupLoaded = (backup: SystemBackup) => {
      const msg = isOfflineMode 
        ? "Importar backup? (Modo Offline: dados não serão salvos na nuvem)" 
        : "Atenção: Importar um backup substituirá TODOS os dados na nuvem. Deseja continuar?";

      if (window.confirm(msg)) {
          setEntries(backup.entries);
          setEmployees(backup.employees);
          setClients(backup.clients);
          
          if (backup.entries.length > 0) {
            const dates = backup.entries.map((e: TimeEntry) => e.date.getTime());
            setStartDate(new Date(Math.min(...dates)).toISOString().split('T')[0]);
            setEndDate(new Date(Math.max(...dates)).toISOString().split('T')[0]);
          }

          saveToCloud(backup.entries, backup.employees, backup.clients);
      }
  };

  const handleUpdateEmployees = (newEmps: EmployeeConfig[]) => {
    setEmployees(newEmps);
    saveToCloud(entries, newEmps, clients);
  };

  const handleUpdateClients = (newClients: ClientConfig[]) => {
    setClients(newClients);
    saveToCloud(entries, employees, newClients);
  };

  const filteredEntries = useMemo(() => {
    if (!startDate || !endDate) return entries;
    const start = new Date(startDate + 'T00:00:00');
    const end = new Date(endDate + 'T23:59:59');
    return entries.filter(e => e.date >= start && e.date <= end);
  }, [entries, startDate, endDate]);

  const summary = useMemo(() => {
    //  completo vai junto: o mês de faturamento dos clientes de Saber
    // não pode depender do recorte que está na tela.
    return calculateSummary(filteredEntries, employees, clients, startDate, endDate, entries);
  }, [filteredEntries, entries, employees, clients, startDate, endDate]);

  if (isRestoringSession) {
      return (
          <div className="min-h-screen flex items-center justify-center bg-gray-50">
              <Loader className="h-6 w-6 text-gray-400 animate-spin" />
          </div>
      );
  }

  if (accessDenied) {
      return (
          <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
              <div className="max-w-md w-full bg-white p-10 rounded-xl shadow-lg border border-gray-100 text-center space-y-4">
                  <div className="mx-auto h-12 w-12 bg-amber-100 flex items-center justify-center rounded-full">
                      <ShieldAlert className="h-6 w-6 text-amber-700" />
                  </div>
                  <h2 className="text-2xl font-bold text-gray-900">Acesso não liberado</h2>
                  <p className="text-sm text-gray-600 leading-relaxed">
                      Seu login funcionou, mas este e-mail ainda não está na lista de
                      pessoas autorizadas a ver os dados da operação.
                  </p>
                  <p className="text-xs text-gray-400">
                      Peça a liberação ao administrador da ferramenta.
                  </p>
                  <button
                      onClick={handleLogout}
                      className="text-sm text-red-700 hover:text-red-800 font-medium"
                  >
                      Sair e tentar outro e-mail
                  </button>
              </div>
          </div>
      );
  }

  if (!session?.isAuthenticated) {
      return <Login onLogin={setSession} />;
  }

  // Module Selection Screen (leitor do Health Score não escolhe módulo)
  if (currentModule === 'none' && !session.healthOnly) {
    return (
      <div className="min-h-screen bg-gray-50 flex flex-col items-center justify-center p-4 animate-fade-in">
        <div className="max-w-4xl w-full space-y-8">
          <div className="text-center">
            <h1 className="text-3xl font-bold text-gray-900">Bem-vindo ao Sistema de Governança</h1>
            <p className="mt-2 text-gray-600">Selecione o módulo que deseja acessar</p>
          </div>
          
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-8">
            {/* Productivity Module Card */}
            <button 
              onClick={() => setCurrentModule('productivity')}
              className="bg-white p-8 rounded-xl shadow-sm border border-gray-200 hover:shadow-md hover:border-blue-300 transition-all group text-left"
            >
              <div className="h-12 w-12 bg-blue-100 rounded-lg flex items-center justify-center mb-6 group-hover:bg-blue-600 transition-colors">
                <BarChart2 className="text-blue-600 group-hover:text-white transition-colors" size={24} />
              </div>
              <h2 className="text-xl font-bold text-gray-900 mb-2">Produtividade & Ocupação</h2>
              <p className="text-gray-500">
                Análise de timesheet, ocupação produtiva, horas extras e gestão de alocação de equipe.
              </p>
            </button>

            {/* Health Score Module Card */}
            <button 
              onClick={() => setCurrentModule('health')}
              className="bg-white p-8 rounded-xl shadow-sm border border-gray-200 hover:shadow-md hover:border-red-300 transition-all group text-left"
            >
              <div className="h-12 w-12 bg-red-100 rounded-lg flex items-center justify-center mb-6 group-hover:bg-red-600 transition-colors">
                <HeartPulse className="text-red-600 group-hover:text-white transition-colors" size={24} />
              </div>
              <h2 className="text-xl font-bold text-gray-900 mb-2">Health Score & Churn</h2>
              <p className="text-gray-500">
                Monitoramento de saúde da carteira, indicadores de risco, engajamento e NPS.
              </p>
            </button>
          </div>
          
          <div className="text-center mt-8">
             <button onClick={handleLogout} className="text-gray-400 hover:text-red-600 transition-colors flex items-center gap-2 mx-auto">
                <LogOut size={16} /> Sair
             </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col font-sans text-gray-900">
      <header className="bg-white border-b border-gray-200 sticky top-0 z-10 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between h-14 items-center">
            
            <div className="flex items-center gap-3 cursor-pointer" onClick={() => { if (!session.healthOnly) setCurrentModule('none'); }}>
              <div className={`p-1.5 rounded-lg ${currentModule === 'productivity' ? 'bg-blue-600' : 'bg-red-600'}`}>
                {currentModule === 'productivity' ? <BarChart2 className="text-white" size={18} /> : <HeartPulse className="text-white" size={18} />}
              </div>
              <h1 className="text-base font-bold text-gray-900 tracking-tight hidden sm:block border-l border-gray-300 pl-3 whitespace-nowrap">
                {currentModule === 'productivity' ? 'Prates Hanzava - Produtividade' : 'Prates Hanzava - Health Score'}
              </h1>
            </div>
            
            <div className="flex items-center space-x-4">
                {/* Status Indicator */}
                <div 
                    className={`flex items-center gap-1.5 text-xs mr-2 px-2 py-1 rounded border ${
                        isOfflineMode 
                        ? 'bg-orange-50 text-orange-700 border-orange-100' 
                        : 'bg-gray-50 text-gray-500 border-gray-100'
                    }`} 
                    title={isOfflineMode ? "Modo Offline (Sem conexão com banco)" : "Conectado à Nuvem"}
                >
                    {isSyncing ? (
                        <RefreshCw className="h-3 w-3 animate-spin text-blue-500" />
                    ) : isOfflineMode ? (
                        <CloudOff className="h-3 w-3 text-orange-500" />
                    ) : (
                        <Cloud className={`h-3 w-3 ${session.isMaster ? 'text-green-500' : 'text-blue-500'}`} />
                    )}
                    <span className="hidden lg:inline">
                        {isSyncing ? 'Sincronizando...' : isOfflineMode ? 'Modo Offline' : lastSync ? `Sinc: ${lastSync}` : 'Conectado'}
                    </span>
                    {!session.isMaster && <span className="ml-1 text-[10px] bg-blue-100 text-blue-700 px-1 rounded">Leitor</span>}
                </div>

                {currentModule === 'productivity' && (entries.length > 0 || clients.length > 0) && (
                    <>
                        <div className="flex space-x-1 bg-gray-100 p-1 rounded-md">
                            <button
                                onClick={() => setActiveTab('dashboard')}
                                className={`flex items-center gap-1 px-3 py-1 rounded text-sm font-medium transition-all ${
                                    activeTab === 'dashboard' ? 'bg-white shadow-sm text-blue-700' : 'text-gray-500 hover:text-gray-700'
                                }`}
                            >
                                <LayoutDashboard className="h-4 w-4" />
                                <span className="hidden md:inline">Dashboard</span>
                            </button>
                            {session.isMaster && (
                                <button
                                    onClick={() => setActiveTab('settings')}
                                    className={`flex items-center gap-1 px-3 py-1 rounded text-sm font-medium transition-all ${
                                        activeTab === 'settings' ? 'bg-white shadow-sm text-blue-700' : 'text-gray-500 hover:text-gray-700'
                                    }`}
                                >
                                    <SettingsIcon className="h-4 w-4" />
                                    <span className="hidden md:inline">Configurações</span>
                                </button>
                            )}
                        </div>
                        <div className="hidden md:flex items-center gap-2 border-l pl-4 ml-2 border-gray-200">
                             <input type="date" className={DATE_INPUT_STYLE} value={startDate} onChange={e => setStartDate(e.target.value)} />
                             <span className="text-gray-400 text-xs">até</span>
                             <input type="date" className={DATE_INPUT_STYLE} value={endDate} onChange={e => setEndDate(e.target.value)} />
                             
                             {session.isMaster && (
                                 <div className="ml-2 flex items-center gap-2">
                                    <EkyteSync startDate={startDate} endDate={endDate} onSynced={handleEkyteSynced} />
                                    <FileUpload onDataLoaded={handleDataLoaded} onBackupLoaded={handleBackupLoaded} />
                                 </div>
                             )}
                        </div>
                    </>
                )}

                <div className="border-l pl-4 ml-2 border-gray-200 flex items-center gap-3">
                    <span className="text-xs text-gray-500 hidden lg:block">{session.email}</span>
                    <button onClick={handleLogout} className="text-gray-400 hover:text-red-600 transition-colors" title="Sair">
                        <LogOut size={18} />
                    </button>
                </div>
            </div>
          </div>
        </div>
        {statusMsg && (
            <div className={`text-white text-xs text-center py-1 absolute w-full top-14 left-0 animate-fade-in z-20 ${statusMsg.includes('Erro') ? 'bg-red-600' : statusMsg.includes('Offline') || statusMsg.includes('Teste') ? 'bg-orange-500' : 'bg-green-600'}`}>
                {statusMsg}
            </div>
        )}
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6">
        {currentModule === 'productivity' && !session.healthOnly ? (
             entries.length === 0 && clients.length === 0 ? (
              <div className="flex flex-col items-center justify-center min-h-[50vh] animate-fade-in-up">
                <div className="bg-white p-8 rounded-2xl shadow-sm border border-gray-100 text-center max-w-lg">
                    <div className={`${isOfflineMode ? 'bg-orange-50' : 'bg-blue-50'} p-3 rounded-full w-16 h-16 flex items-center justify-center mx-auto mb-4`}>
                        {isOfflineMode ? <CloudOff className="text-orange-500 h-8 w-8" /> : <Cloud className="text-blue-600 h-8 w-8" />}
                    </div>
                    <h2 className="text-2xl font-bold text-gray-900">
                        {isOfflineMode ? 'Modo de Teste (Offline)' : 'Base de Dados na Nuvem'}
                    </h2>
                    
                    {session.isMaster || isOfflineMode ? (
                        <>
                            <p className="mt-2 text-gray-500 mb-6 text-sm leading-relaxed">
                                {isOfflineMode
                                 ? "Este ambiente não possui conexão com banco de dados. Sincronize com o eKyte ou importe seus dados para testar a interface localmente."
                                 : "O banco de dados está vazio ou não conectado. Puxe os apontamentos direto do eKyte ou importe uma planilha/backup para iniciar."}
                            </p>
                            <div className="flex items-center justify-center gap-2 mb-4">
                                <input type="date" className={DATE_INPUT_STYLE_LIGHT} value={startDate} onChange={e => setStartDate(e.target.value)} />
                                <span className="text-gray-400 text-xs">até</span>
                                <input type="date" className={DATE_INPUT_STYLE_LIGHT} value={endDate} onChange={e => setEndDate(e.target.value)} />
                            </div>
                            <div className="flex flex-wrap justify-center items-center gap-3">
                                <EkyteSync startDate={startDate} endDate={endDate} onSynced={handleEkyteSynced} />
                                <FileUpload onDataLoaded={handleDataLoaded} onBackupLoaded={handleBackupLoaded} />
                            </div>
                        </>
                    ) : (
                        <>
                            <p className="mt-2 text-gray-500 mb-6 text-sm leading-relaxed">
                                Nenhum dado encontrado no servidor.<br/>
                                Aguarde o administrador (Vinicius) carregar a base de dados.
                            </p>
                            <button 
                                onClick={fetchCloudData} 
                                className="inline-flex items-center gap-2 text-blue-600 bg-blue-50 px-4 py-2 rounded-md hover:bg-blue-100 transition-colors"
                            >
                                <RefreshCw size={16} /> Tentar recarregar
                            </button>
                        </>
                    )}
                </div>
              </div>
            ) : (
              activeTab === 'dashboard' ? (
                <Dashboard summary={summary} canViewCost={session.isMaster} /> 
              ) : (
                <Settings 
                  employees={employees} 
                  clients={clients} 
                  onUpdateEmployees={handleUpdateEmployees} 
                  onUpdateClients={handleUpdateClients} 
                  canEdit={session.permissions?.canEditProductivity ?? session.isMaster}
                />
              )
            )
        ) : (
            <HealthDashboard
              clients={clients}
              savedInputs={healthInputs}
              allHealthInputs={allHealthInputs}
              healthHistory={healthHistory}
              onSaveInput={saveHealthInput}
              canEdit={session.permissions?.canEditHealthScore ?? session.isMaster}
            />
        )}
      </main>
    </div>
  );
};

export default App;
