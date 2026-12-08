import React, { useState, useRef } from 'react';
import { EmployeeConfig, ClientConfig, DepartmentType, ClientCategory, ClientCategory as Vertical } from '../types';
import { Save, User, Briefcase, Plus, Archive, RefreshCw, Calendar, FileText, Loader, Upload, UserX } from 'lucide-react';
import { extractContractData } from '../services/contractParser';
import { mergeEmployees } from '../services/employeeMerge';
import { getEmployeeMonthCost } from '../services/employeeCost';
import {
  DEFAULT_IMPLEMENTATION_MONTHS,
  DEFAULT_IMPLEMENTATION_TYPE,
  IMPLEMENTATION_TYPES,
  getClientCategories,
} from '../services/dataProcessor';
import {
  applyClientImport,
  parseClientImportPayload,
  BulkImportResult,
} from '../services/clientBulkImport';

/** Valores do diff do import em massa, legíveis na tela. */
const formatBulkValue = (value: unknown): string => {
  if (value === undefined || value === null || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'sim' : 'não';
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'number') return value.toLocaleString('pt-BR');
  return String(value);
};

interface SettingsProps {
  employees: EmployeeConfig[];
  clients: ClientConfig[];
  onUpdateEmployees: (emps: EmployeeConfig[]) => void;
  onUpdateClients: (clients: ClientConfig[]) => void;
  canEdit?: boolean;
}

const DEPARTMENTS: DepartmentType[] = ['Criação', 'Atendimento', 'Gestão de Tráfego', 'Gestão', 'Outros'];
const CATEGORIES: ClientCategory[] = ['Saber', 'Ter', 'Executar'];

const generateMonthOptions = () => {
    const options = [{ label: 'Padrão (Geral)', value: 'default' }];
    const today = new Date();
    for (let i = -6; i <= 6; i++) {
        const d = new Date(today.getFullYear(), today.getMonth() + i, 1);
        const val = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        const label = d.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
        options.push({ label: label.charAt(0).toUpperCase() + label.slice(1), value: val });
    }
    return options;
};

const monthOptions = generateMonthOptions();
// Campos claros. Antes eram bg-gray-700 com texto branco dentro de tabelas de
// fundo branco: cada input virava um bloco escuro isolado, competindo com o
// dado da linha em vez de acompanhá-lo.
const INPUT_STYLE = "bg-white text-gray-900 border-gray-300 rounded-md focus:ring-2 focus:ring-brand-600/20 focus:border-brand-600 block w-full sm:text-sm p-1.5 border tnum";

const Settings: React.FC<SettingsProps> = ({ employees, clients, onUpdateEmployees, onUpdateClients, canEdit = true }) => {
  const [activeTab, setActiveTab] = useState<'employees' | 'clients'>('employees');
  const [selectedMonth, setSelectedMonth] = useState<string>('default');

  const [localEmps, setLocalEmps] = useState(employees);
  // Identidades da mesma pessoa no eKyte (nome x e-mail) que ainda estão
  // separadas no cadastro.
  const duplicadosEmp = mergeEmployees(localEmps).merged.filter(m => m.from.includes('@') || localEmps.some(e => e.name === m.to));
  const [localClients, setLocalClients] = useState(clients);
  const [isSaved, setIsSaved] = useState(false);

  // Churn flow
  const [showInactive, setShowInactive] = useState(false);
  // Clientes churnados ficam fora da tabela por padrão: são consulta
  // eventual, e misturados aos ativos dobravam o tamanho da lista que se edita
  // todo mês.
  const [showChurnedClients, setShowChurnedClients] = useState(false);

  // Reajustes de custo "a partir de" por colaborador.
  const [reajustesAbertos, setReajustesAbertos] = useState<Record<number, boolean>>({});
  const proximoMes = () => {
    const d = new Date(); d.setMonth(d.getMonth() + 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  };
  const addReajuste = (idx: number) => {
    const novos = [...localEmps];
    const emp = novos[idx];
    const de = proximoMes();
    emp.costChanges = [...(emp.costChanges || []), { from: de, cost: getEmployeeMonthCost(emp, de).cost }];
    setLocalEmps(novos); setIsSaved(false);
  };
  const updateReajuste = (idx: number, pos: number, campo: 'from' | 'cost', valor: string) => {
    const novos = [...localEmps];
    const lista = [...(novos[idx].costChanges || [])];
    lista[pos] = { ...lista[pos], [campo]: campo === 'cost' ? (parseFloat(valor) || 0) : valor };
    novos[idx].costChanges = lista;
    setLocalEmps(novos); setIsSaved(false);
  };
  const removeReajuste = (idx: number, pos: number) => {
    const novos = [...localEmps];
    novos[idx].costChanges = (novos[idx].costChanges || []).filter((_, i) => i !== pos);
    setLocalEmps(novos); setIsSaved(false);
  };
  const [churnTarget, setChurnTarget] = useState<number | null>(null); // index being churned
  const [churnDate, setChurnDate] = useState<string>(new Date().toISOString().slice(0, 10));

  const isChurned = (emp: EmployeeConfig): boolean => {
    if (!emp.endDate) return false;
    return new Date(emp.endDate + 'T00:00:00') <= new Date();
  };

  // Opções de Account: só quem está no time hoje, uma vez por pessoa, sem
  // marcadores técnicos. Antes listava todo colaborador já cadastrado —
  // desligados, duplicatas (Cristianomachado / Cristiano Machado) e o
  // fallback "Sem executor" da sincronização.
  const accountOptions = mergeEmployees(localEmps).employees
    .filter(e => !isChurned(e) && e.name !== 'Sem executor')
    .map(e => e.name)
    .sort((a, b) => a.localeCompare(b, 'pt-BR'));

  const handleChurnConfirm = (idx: number) => {
    const newEmps = [...localEmps];
    newEmps[idx] = { ...newEmps[idx], endDate: churnDate };
    setLocalEmps(newEmps);
    setChurnTarget(null);
    setIsSaved(false);
  };

  const handleReativar = (idx: number) => {
    const newEmps = [...localEmps];
    newEmps[idx] = { ...newEmps[idx], endDate: '' };
    setLocalEmps(newEmps);
    setIsSaved(false);
  };

  // Loading state for PDF parsing
  const [processingClientIndex, setProcessingClientIndex] = useState<number | null>(null);

  // Import em massa
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkResult, setBulkResult] = useState<BulkImportResult | null>(null);

  const handleBulkPreview = () => {
    setBulkResult(null);
    const parsed = parseClientImportPayload(bulkText);
    // Checa `rows` e não `error`: uma string vazia em `error` seria falsy e o
    // TypeScript não conseguiria estreitar a união pelo campo de erro.
    if (parsed.rows === null) {
      setBulkError(parsed.error);
      return;
    }
    setBulkError(null);
    // Pré-visualização roda sobre uma cópia; nada é alterado até "Aplicar".
    setBulkResult(applyClientImport(localClients, parsed.rows));
  };

  const handleBulkApply = () => {
    if (!bulkResult) return;
    setLocalClients(bulkResult.clients);
    setIsSaved(false);
    setBulkResult(null);
    setBulkText('');
    setBulkOpen(false);
  };

  // Faturamentos pontuais: comissões, bônus, extras combinados.
  const [extrasAbertos, setExtrasAbertos] = useState<Record<number, boolean>>({});

  const addExtra = (index: number) => {
    const novos = [...localClients];
    const cliente = novos[index];
    cliente.extraRevenues = [
      ...(cliente.extraRevenues || []),
      {
        // Date.now sozinho colide quando se adiciona duas linhas no mesmo ms.
        id: `x${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        date: new Date().toISOString().slice(0, 10),
        amount: 0,
        label: '',
      },
    ];
    setLocalClients(novos);
    setIsSaved(false);
  };

  const updateExtra = (index: number, id: string, campo: string, valor: any) => {
    const novos = [...localClients];
    const cliente = novos[index];
    cliente.extraRevenues = (cliente.extraRevenues || []).map(e =>
      e.id !== id ? e : { ...e, [campo]: campo === 'amount' ? (parseFloat(valor) || 0) : valor }
    );
    setLocalClients(novos);
    setIsSaved(false);
  };

  const removeExtra = (index: number, id: string) => {
    const novos = [...localClients];
    novos[index].extraRevenues = (novos[index].extraRevenues || []).filter(e => e.id !== id);
    setLocalClients(novos);
    setIsSaved(false);
  };

  const [newClientName, setNewClientName] = useState('');
  const [newClientFee, setNewClientFee] = useState('');
  const [newClientCategory, setNewClientCategory] = useState<ClientCategory>('Executar');
  
  // Ref for hidden file input used for contract uploads
  const fileInputRefs = useRef<{[key: number]: HTMLInputElement | null}>({});

  if (!canEdit) {
    return (
      <div className="bg-white rounded-xl border border-gray-200 shadow-card p-8 text-center">
        <UserX className="mx-auto h-12 w-12 text-gray-400 mb-4" />
        <h3 className="text-lg font-medium text-gray-900">Acesso Restrito</h3>
        <p className="text-gray-500 mt-2">Você não tem permissão para editar as configurações de produtividade.</p>
      </div>
    );
  }

  const handleEmpVerticalToggle = (index: number, vertical: Vertical) => {
    const newEmps = [...localEmps];
    const emp = newEmps[index];
    const current: Vertical[] = emp.verticals || ['Executar'];
    const hasVertical = current.includes(vertical);
    if (hasVertical && current.length === 1) return; // mínimo 1 vertical
    if (hasVertical) {
        emp.verticals = current.filter(v => v !== vertical);
        // Remove as horas configuradas para a vertical removida
        if (emp.verticalHours) delete emp.verticalHours[vertical];
    } else {
        emp.verticals = [...current, vertical];
    }
    setLocalEmps(newEmps);
    setIsSaved(false);
  };

  const handleEmpVerticalHours = (index: number, vertical: Vertical, value: string) => {
    const newEmps = [...localEmps];
    const emp = newEmps[index];
    if (!emp.verticalHours) emp.verticalHours = {};
    const parsed = parseFloat(value);
    emp.verticalHours[vertical] = isNaN(parsed) || parsed < 0 ? 0 : parsed;
    setLocalEmps(newEmps);
    setIsSaved(false);
  };

  const handleEmpChange = (index: number, field: string, value: string) => {
    const newEmps = [...localEmps];
    const emp = newEmps[index];

    if (field === 'email') {
        emp.email = value.trim().toLowerCase() || undefined;
    } else if (field === 'department' || field === 'name' || field === 'startDate' || field === 'endDate') {
        // @ts-ignore
        emp[field] = value;
    } else {
        const numValue = parseFloat(value) || 0;
        
        if (selectedMonth === 'default') {
            if (field === 'monthlyCost') emp.defaultCost = numValue;
            if (field === 'monthlyHours') emp.defaultHours = numValue;
        } else {
            if (!emp.history) emp.history = {};
            if (!emp.history[selectedMonth]) {
                emp.history[selectedMonth] = getEmployeeMonthCost(emp, selectedMonth);
            }
            if (field === 'monthlyCost') emp.history[selectedMonth].cost = numValue;
            if (field === 'monthlyHours') emp.history[selectedMonth].hours = numValue;
        }
    }
    setLocalEmps(newEmps);
    setIsSaved(false);
  };

  const handleClientChange = (index: number, field: string, value: any) => {
    const newClients = [...localClients];
    const client = newClients[index];

    if (field === 'monthlyFee') {
        const numValue = parseFloat(value) || 0;
        if (selectedMonth === 'default') {
            client.defaultFee = numValue;
        } else {
            if (!client.history) client.history = {};
            client.history[selectedMonth] = numValue;
        }
    } else if (field === 'oneTimeFee') {
         client.oneTimeFee = parseFloat(value) || 0;
    } else if (field === 'repassePercent') {
         const pct = parseFloat(value);
         client.repassePercent = Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 100;
    } else if (field === 'implementationMonths') {
         // Mínimo 1: zero meses dividiria o setup por zero.
         const months = Math.round(parseFloat(value));
         client.implementationMonths = Number.isFinite(months) && months >= 1 ? months : DEFAULT_IMPLEMENTATION_MONTHS;
    } else {
        // @ts-ignore
        client[field] = value;
    }
    setLocalClients(newClients);
    setIsSaved(false);
  };

  const handleAddClient = () => {
      if (!newClientName) return;
      const fee = parseFloat(newClientFee) || 0;
      const newClient: ClientConfig = {
          name: newClientName,
          isActive: true,
          category: newClientCategory,
          defaultFee: selectedMonth === 'default' ? fee : 0,
          history: selectedMonth !== 'default' ? { [selectedMonth]: fee } : {}
      };
      setLocalClients([...localClients, newClient]);
      setNewClientName('');
      setNewClientFee('');
      setIsSaved(false);
  };

  const handleSave = () => {
    onUpdateEmployees(localEmps);
    onUpdateClients(localClients);
    setIsSaved(true);
    setTimeout(() => setIsSaved(false), 3000);
  };

  const handleContractUpload = async (e: React.ChangeEvent<HTMLInputElement>, index: number) => {
      const file = e.target.files?.[0];
      if (!file) return;

      setProcessingClientIndex(index);
      try {
          const data = await extractContractData(file);
          
          const newClients = [...localClients];
          const client = newClients[index];

          // Considera-se lido o contrato do qual saiu ao menos um dos campos.
          // Sem isso não dá para distinguir "contrato sem recorrência" de
          // "não consegui ler o PDF", e o segundo caso não pode zerar cadastro.
          const parsedOk = data.recurringFee > 0 || data.oneTimeFee > 0 || !!data.startDate;
          if (!parsedOk) {
              alert('Não foi possível extrair os valores deste PDF. Confira se é o contrato (SOW) e preencha manualmente.');
              return;
          }

          // Aplicado mesmo quando zero: contrato só de implementação NÃO tem
          // recorrência, e deixar o valor antigo era justamente o que fazia o
          // valor do setup ficar cobrado todo mês para sempre.
          if (selectedMonth === 'default') {
              client.defaultFee = data.recurringFee;
          } else {
              if (!client.history) client.history = {};
              client.history[selectedMonth] = data.recurringFee;
          }

          client.oneTimeFee = data.oneTimeFee;

          if (data.startDate) {
              client.contractStartDate = data.startDate;
          }

          if (!client.name && data.clientName) {
              client.name = data.clientName;
          }

          setLocalClients(newClients);
          setIsSaved(false);

          const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
          const linhas = [
              'Contrato processado!',
              '',
              `Fee recorrente: ${brl(data.recurringFee)}${data.recurringFee === 0 ? '  (contrato sem recorrência)' : ''}`,
              `Implementação:  ${brl(data.oneTimeFee)}`,
              `Início:         ${data.startDate || 'não detectado'}`,
          ];
          if (data.installments) {
              // Parcelas são prazo de COBRANÇA. "Meses impl." é prazo de ENTREGA,
              // e nos contratos V4 os dois quase nunca coincidem.
              linhas.push(
                  `Parcelas:       ${data.installments}x`,
                  '',
                  'Atenção: parcelas são o prazo de pagamento, não o de entrega.',
                  'Ajuste "Meses impl." conforme a duração real do escopo.',
              );
          }
          if (!data.startDate) {
              linhas.push('', 'Sem data de início o valor de implementação não é reconhecido. Preencha na tabela.');
          }
          alert(linhas.join('\n'));

      } catch (err: any) {
          console.error("PDF Error:", err);
          // Mensagem de erro mais detalhada para facilitar debug
          alert(`Erro ao ler o PDF: ${err.message || err}`);
      } finally {
          setProcessingClientIndex(null);
          // Clear input
          if (e.target) e.target.value = '';
      }
  };

  const getEmpValue = (emp: EmployeeConfig, type: 'cost' | 'hours') => {
      if (selectedMonth === 'default') {
          return type === 'cost' ? emp.defaultCost : emp.defaultHours;
      }
      // Mês específico: mostra o custo que de fato vale naquele mês, já com
      // reajustes aplicados — não o base, que pode estar desatualizado.
      const efetivo = getEmployeeMonthCost(emp, selectedMonth);
      return type === 'cost' ? efetivo.cost : efetivo.hours;
  };

  const getClientFee = (client: ClientConfig) => {
      if (selectedMonth === 'default') return client.defaultFee;
      return client.history && client.history[selectedMonth] !== undefined ? client.history[selectedMonth] : client.defaultFee;
  };

  const sortedClients = [...localClients].sort((a, b) => {
      if (a.isActive === b.isActive) return a.name.localeCompare(b.name);
      return a.isActive ? -1 : 1;
  });
  const totalChurnados = sortedClients.filter(c => !c.isActive).length;
  const primeiroChurnado = sortedClients.findIndex(c => !c.isActive);

  return (
    <div className="bg-white rounded-xl border border-gray-200 shadow-card overflow-hidden">
      <div className="border-b border-gray-200 flex flex-col md:flex-row justify-between items-center bg-gray-50 px-6 py-4 gap-4">
        <div className="flex space-x-4">
          <button
            onClick={() => setActiveTab('employees')}
            className={`flex items-center space-x-2 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
              activeTab === 'employees' ? 'bg-white text-red-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            <User size={16} />
            <span>Colaboradores</span>
          </button>
          <button
            onClick={() => setActiveTab('clients')}
            className={`flex items-center space-x-2 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
              activeTab === 'clients' ? 'bg-white text-red-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            <Briefcase size={16} />
            <span>Clientes</span>
          </button>
        </div>

        <div className="flex items-center space-x-2 bg-white px-3 py-1.5 rounded-md border border-gray-300">
            <Calendar size={16} className="text-gray-500" />
            <span className="text-xs font-medium text-gray-500">Mês de Competência:</span>
            <select 
                value={selectedMonth} 
                onChange={(e) => setSelectedMonth(e.target.value)}
                className="text-sm border-none focus:ring-0 text-gray-700 font-medium bg-transparent cursor-pointer"
            >
                {monthOptions.map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
            </select>
        </div>

        <button
          onClick={handleSave}
          className="flex items-center space-x-2 bg-red-700 hover:bg-red-800 text-white px-4 py-2 rounded-md text-sm transition-colors"
        >
          <Save size={16} />
          <span>{isSaved ? 'Salvo!' : 'Salvar Alterações'}</span>
        </button>
      </div>

      <div className="p-6">
        {selectedMonth !== 'default' && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 mb-6">
                <p className="text-sm text-amber-800">
                    <strong>Atenção:</strong> Você está editando valores específicos para <strong>{monthOptions.find(o => o.value === selectedMonth)?.label}</strong>. 
                </p>
            </div>
        )}

        {activeTab === 'employees' ? (
          <div className="overflow-x-auto">
            {duplicadosEmp.length > 0 && (
              <div className="mx-2 mb-4 flex items-start justify-between gap-4 bg-amber-50 border border-amber-200 rounded-lg p-3">
                <div className="text-sm text-amber-900">
                  <p className="font-semibold">{duplicadosEmp.length} cadastro(s) para unificar (mesma pessoa ou nome em formato de e-mail)</p>
                  <p className="mt-1 text-amber-800 text-xs leading-relaxed">
                    {duplicadosEmp.map(d => `${d.from} → ${d.to}`).join(' · ')}
                  </p>
                  <p className="mt-1 text-amber-800 text-xs">
                    Já são tratados como uma pessoa só no painel. Fundir aqui limpa o cadastro de vez.
                  </p>
                </div>
                <button
                  onClick={() => { setLocalEmps(mergeEmployees(localEmps).employees); setIsSaved(false); }}
                  className="shrink-0 text-xs px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 font-medium"
                >
                  Fundir agora
                </button>
              </div>
            )}

            {/* Filtro: ativos / todos */}
            <div className="flex items-center justify-between px-2 pb-3">
              <div className="flex items-center gap-2">
                <span className="text-xs text-gray-500 font-medium">
                  {localEmps.filter(e => !isChurned(e)).length} ativo(s)
                  {localEmps.filter(e => isChurned(e)).length > 0 && (
                    <> · <span className="text-red-500">{localEmps.filter(e => isChurned(e)).length} desligado(s)</span></>
                  )}
                </span>
              </div>
              {localEmps.some(e => isChurned(e)) && (
                <button
                  onClick={() => setShowInactive(v => !v)}
                  className={`text-xs px-2 py-1 rounded border transition-colors ${showInactive ? 'bg-gray-700 text-white border-gray-700' : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'}`}
                >
                  {showInactive ? 'Ocultar desligados' : 'Mostrar desligados'}
                </button>
              )}
            </div>
            <table className="min-w-full divide-y divide-gray-200">
              <thead>
                <tr>
                  <th className="col-fixa px-6 py-3 text-left text-[13px] font-semibold text-gray-500">Nome</th>
                  <th className="px-6 py-3 text-left text-[13px] font-semibold text-gray-500">Departamento</th>
                  <th className="px-6 py-3 text-left text-[13px] font-semibold text-gray-500">Verticais</th>
                  <th className="px-6 py-3 text-left text-[13px] font-semibold text-gray-500">Início</th>
                  <th className="px-6 py-3 text-left text-[13px] font-semibold text-gray-500">Saída</th>
                  <th className="px-6 py-3 text-left text-[13px] font-semibold text-gray-500">
                      Custo Mensal {selectedMonth !== 'default' && '(Exceção)'}
                  </th>
                  <th className="px-6 py-3 text-left text-[13px] font-semibold text-gray-500">
                      Capacidade (Auto)
                  </th>
                  <th className="px-6 py-3 text-left text-[13px] font-semibold text-gray-500">Ação</th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {localEmps.map((emp, idx) => {
                  const churned = isChurned(emp);
                  if (churned && !showInactive) return null;
                  return (
                  <React.Fragment key={idx}>
                  <tr className={churned ? 'linha-inativa bg-gray-50 opacity-70' : ''}>
                    <td className="col-fixa px-6 py-3.5 whitespace-nowrap text-sm font-medium text-gray-900">
                      <div className="flex flex-col gap-1">
                        <span>{emp.name}</span>
                        {/* O e-mail liga o cadastro ao acesso: ativo com e-mail
                            vê o Health Score; com data de saída, perde o acesso. */}
                        <input
                          type="email"
                          placeholder="e-mail de login"
                          title="Colaborador ativo com e-mail entra na ferramenta para ver o Health Score. Ao dar saída, o acesso cai sozinho."
                          className="text-xs font-normal text-gray-600 bg-transparent border-0 border-b border-dashed border-gray-300 focus:border-brand-600 focus:ring-0 px-0 py-0.5 w-52"
                          value={emp.email || ''}
                          onChange={(e) => handleEmpChange(idx, 'email', e.target.value)}
                        />
                        {churned && emp.endDate && (
                          <span className="text-[10px] bg-gray-200 text-gray-600 px-1.5 py-0.5 rounded w-fit font-medium">
                            Saiu em {new Date(emp.endDate + 'T00:00:00').toLocaleDateString('pt-BR')}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-3.5 whitespace-nowrap text-sm text-gray-500">
                        <select
                            className={INPUT_STYLE}
                            value={emp.department || 'Outros'}
                            onChange={(e) => handleEmpChange(idx, 'department', e.target.value)}
                        >
                            {DEPARTMENTS.map(d => <option key={d} value={d}>{d}</option>)}
                        </select>
                    </td>
                    <td className="px-4 py-3" style={{minWidth: '220px'}}>
                      {/* Por vertical ativa: badge toggle + input de horas mensais */}
                      <div className="space-y-1.5">
                        {(['Executar', 'Saber', 'Ter'] as Vertical[]).map(v => {
                          const active = (emp.verticals || ['Executar']).includes(v);
                          const vh = emp.verticalHours?.[v] ?? '';
                          const palette = {
                            Executar: { on: 'bg-gray-800 text-white', off: 'bg-gray-100 text-gray-500', ring: 'focus:ring-gray-400', border: 'border-gray-300' },
                            Saber:    { on: 'bg-amber-500 text-white', off: 'bg-gray-100 text-gray-500', ring: 'focus:ring-amber-400', border: 'border-amber-200' },
                            Ter:      { on: 'bg-teal-600 text-white', off: 'bg-gray-100 text-gray-500', ring: 'focus:ring-teal-400', border: 'border-teal-200' },
                          }[v];
                          return (
                            <div key={v} className="flex items-center gap-2">
                              {/* Toggle */}
                              <button
                                onClick={() => handleEmpVerticalToggle(idx, v)}
                                className={`w-16 text-[10px] font-bold py-0.5 rounded border transition-colors ${active ? palette.on + ' border-transparent' : palette.off + ' border-gray-200 hover:bg-gray-200'}`}
                                title={active ? `Remover ${v}` : `Adicionar ${v}`}
                              >{v}</button>
                              {/* Input de horas — só aparece quando a vertical está ativa */}
                              {active && (
                                <div className="flex items-center gap-1">
                                  <input
                                    type="number"
                                    min="0"
                                    step="0.5"
                                    placeholder="8"
                                    value={vh}
                                    onChange={e => handleEmpVerticalHours(idx, v, e.target.value)}
                                    className={`w-14 text-xs text-center border rounded px-1 py-0.5 bg-white focus:outline-none focus:ring-1 ${palette.ring} ${palette.border}`}
                                  />
                                  <span className="text-[11px] text-gray-500">h/dia útil</span>
                                </div>
                              )}
                              {active && !vh && (
                                <span className="text-[11px] text-gray-500">padrão 8h</span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </td>
                    <td className="px-6 py-3.5 whitespace-nowrap text-sm text-gray-500">
                        <input
                            type="date"
                            className={INPUT_STYLE}
                            value={emp.startDate || ''}
                            onChange={(e) => handleEmpChange(idx, 'startDate', e.target.value)}
                        />
                    </td>
                    <td className="px-6 py-3.5 whitespace-nowrap text-sm text-gray-500">
                      {churned && emp.endDate
                        ? <span className="text-xs text-gray-500">{new Date(emp.endDate + 'T00:00:00').toLocaleDateString('pt-BR')}</span>
                        : <input
                            type="date"
                            className={INPUT_STYLE}
                            value={emp.endDate || ''}
                            onChange={(e) => handleEmpChange(idx, 'endDate', e.target.value)}
                          />
                      }
                    </td>
                    <td className="px-6 py-3.5 whitespace-nowrap text-sm text-gray-500">
                      <input
                        type="number"
                        className={INPUT_STYLE}
                        value={getEmpValue(emp, 'cost')}
                        onChange={(e) => handleEmpChange(idx, 'monthlyCost', e.target.value)}
                      />
                      <button
                        type="button"
                        onClick={() => setReajustesAbertos(a => ({ ...a, [idx]: !a[idx] }))}
                        className={`mt-1 text-[11px] ${(emp.costChanges?.length || 0) > 0 ? 'text-teal-700 font-medium' : 'text-gray-500'} hover:underline`}
                        title="Mudança de custo a partir de um mês, preservando o valor anterior nos meses de antes"
                      >
                        {(emp.costChanges?.length || 0) > 0 ? `Reajustes (${emp.costChanges!.length})` : '+ Reajuste'}
                      </button>
                    </td>
                    <td className="px-6 py-3.5 whitespace-nowrap text-sm text-gray-500">
                      8h/dia úteis
                    </td>
                    {/* Ação: Dar Saída / Reativar */}
                    <td className="px-6 py-3.5 whitespace-nowrap">
                      {churned ? (
                        <button
                          onClick={() => handleReativar(idx)}
                          className="text-xs px-2 py-1 rounded border border-green-300 text-green-700 bg-green-50 hover:bg-green-100 transition-colors"
                        >
                          Reativar
                        </button>
                      ) : churnTarget === idx ? (
                        <div className="flex items-center gap-1 bg-red-50 border border-red-200 rounded p-2">
                          <input
                            type="date"
                            className="text-xs border border-red-300 rounded px-1 py-0.5 bg-white focus:outline-none"
                            value={churnDate}
                            onChange={e => setChurnDate(e.target.value)}
                          />
                          <button
                            onClick={() => handleChurnConfirm(idx)}
                            className="text-xs px-2 py-0.5 rounded bg-red-600 text-white hover:bg-red-700"
                          >
                            Confirmar
                          </button>
                          <button
                            onClick={() => setChurnTarget(null)}
                            className="text-xs px-1.5 py-0.5 rounded border border-gray-300 text-gray-500 hover:bg-gray-100"
                          >
                            ✕
                          </button>
                        </div>
                      ) : (
                        <button
                          onClick={() => { setChurnTarget(idx); setChurnDate(new Date().toISOString().slice(0, 10)); }}
                          className="text-xs px-2 py-1 rounded border border-red-200 text-red-600 bg-red-50 hover:bg-red-100 transition-colors flex items-center gap-1"
                        >
                          <UserX size={12} /> Dar Saída
                        </button>
                      )}
                    </td>
                  </tr>
                  {reajustesAbertos[idx] && (
                    <tr className="bg-gray-50">
                      <td colSpan={8} className="px-6 py-4">
                        <div className="max-w-xl">
                          <p className="text-xs text-gray-500 mb-3">
                            Cada reajuste vale do mês indicado em diante, até o próximo. Os meses anteriores
                            continuam com o custo de antes. Custo base (antes de qualquer reajuste):{' '}
                            <strong className="tnum">{emp.defaultCost.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</strong>.
                          </p>
                          <div className="space-y-2">
                            {[...(emp.costChanges || [])].map((c, pos) => (
                              <div key={pos} className="flex items-center gap-2">
                                <span className="text-xs text-gray-600 w-12">A partir de</span>
                                <input type="month" className={`${INPUT_STYLE} w-40`} value={c.from}
                                  onChange={e => updateReajuste(idx, pos, 'from', e.target.value)} />
                                <span className="text-xs text-gray-600">custo mensal</span>
                                <input type="number" className={`${INPUT_STYLE} w-32 text-right`} value={c.cost}
                                  onChange={e => updateReajuste(idx, pos, 'cost', e.target.value)} />
                                <button onClick={() => removeReajuste(idx, pos)} className="text-xs text-gray-400 hover:text-neg-600 px-1" title="Remover">✕</button>
                              </div>
                            ))}
                          </div>
                          <button onClick={() => addReajuste(idx)}
                            className="mt-3 text-xs px-2.5 py-1.5 rounded border border-gray-300 text-gray-700 hover:bg-white transition-colors">
                            + Adicionar reajuste
                          </button>
                        </div>
                      </td>
                    </tr>
                  )}
                  </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="space-y-6">
             {/* Import em massa: corrigir 30 clientes campo a campo na tabela é
                 inviável, e foi o cadastro manual que colocou valor de
                 implementação no campo de fee recorrente. */}
             <div className="bg-blue-50 border border-blue-200 rounded-md">
                <button
                    onClick={() => setBulkOpen(!bulkOpen)}
                    className="w-full flex items-center justify-between px-4 py-2 text-sm font-medium text-blue-800 hover:bg-blue-100 transition-colors rounded-md"
                >
                    <span className="flex items-center gap-2">
                        <Upload size={14} /> Importar correções em massa (JSON)
                    </span>
                    <span className="text-xs text-blue-600">{bulkOpen ? 'fechar' : 'abrir'}</span>
                </button>

                {bulkOpen && (
                    <div className="px-4 pb-4 space-y-3">
                        <p className="text-xs text-blue-700 leading-relaxed">
                            Cole a lista de clientes. Campos ausentes são preservados — o payload
                            descreve só o que muda. O cliente é encontrado pelo nome ou por um apelido
                            já cadastrado. <strong>Fee e implementação usam o valor cheio do contrato</strong>;
                            o repasse é aplicado depois.
                        </p>
                        <textarea
                            className="w-full h-48 font-mono text-xs p-3 rounded border border-blue-200 focus:ring-blue-500 focus:border-blue-500"
                            placeholder={'[\n  {\n    "name": "FT Containers",\n    "aliases": ["EIVA"],\n    "defaultFee": 6039.34,\n    "oneTimeFee": 17107.01,\n    "implementationType": "estruturacao",\n    "implementationMonths": 3,\n    "contractStartDate": "2026-07-02"\n  }\n]'}
                            value={bulkText}
                            onChange={e => { setBulkText(e.target.value); setBulkResult(null); setBulkError(null); }}
                        />

                        {bulkError && (
                            <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded p-2">
                                {bulkError}
                            </div>
                        )}

                        {bulkResult && (
                            <div className="text-xs bg-white border border-blue-200 rounded p-3 space-y-2">
                                <p className="font-medium text-gray-800">
                                    {bulkResult.changes.length} alteração(ões) em {bulkResult.updated.length} cliente(s)
                                    {bulkResult.created.length > 0 && `, ${bulkResult.created.length} novo(s)`}
                                </p>
                                {bulkResult.changes.length > 0 && (
                                    <div className="max-h-48 overflow-y-auto border-t border-gray-100 pt-2">
                                        {bulkResult.changes.map((c, i) => (
                                            <div key={i} className="flex gap-2 py-0.5 text-[11px]">
                                                <span className="font-medium text-gray-700 w-40 truncate">{c.clientName}</span>
                                                <span className="text-gray-500 w-36">{c.field}</span>
                                                <span className="text-red-600 line-through">{formatBulkValue(c.from)}</span>
                                                <span className="text-gray-400">→</span>
                                                <span className="text-green-700 font-medium">{formatBulkValue(c.to)}</span>
                                            </div>
                                        ))}
                                    </div>
                                )}
                                {bulkResult.created.length > 0 && (
                                    <p className="text-gray-600 border-t border-gray-100 pt-2">
                                        Novos: {bulkResult.created.join(', ')}
                                    </p>
                                )}
                                {bulkResult.merged.length > 0 && (
                                    <p className="text-amber-700 bg-amber-50 border border-amber-200 rounded p-2">
                                        Cadastros duplicados absorvidos por apelido: {bulkResult.merged.join(' · ')}
                                    </p>
                                )}
                            </div>
                        )}

                        <div className="flex gap-2">
                            <button
                                onClick={handleBulkPreview}
                                disabled={!bulkText.trim()}
                                className="text-xs px-3 py-1.5 rounded border border-blue-300 text-blue-700 bg-white hover:bg-blue-50 disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                                Pré-visualizar
                            </button>
                            <button
                                onClick={handleBulkApply}
                                disabled={!bulkResult || bulkResult.changes.length + bulkResult.created.length + bulkResult.merged.length === 0}
                                className="text-xs px-3 py-1.5 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                                Aplicar
                            </button>
                        </div>
                        <p className="text-[11px] text-blue-600">
                            Aplicar só altera a tabela abaixo. Nada vai para a nuvem até você clicar em Salvar Alterações.
                        </p>
                    </div>
                )}
             </div>

             <div className="bg-gray-50 p-4 rounded-md border border-gray-200 flex flex-wrap items-end gap-4">
                <div className="flex-1 min-w-[200px]">
                    <label className="block text-xs font-medium text-gray-500 mb-1">Nome do Cliente/Projeto</label>
                    <input 
                        type="text" 
                        className={INPUT_STYLE}
                        placeholder="Nome do Cliente"
                        value={newClientName}
                        onChange={e => setNewClientName(e.target.value)}
                    />
                </div>
                <div className="w-32">
                    <label className="block text-xs font-medium text-gray-500 mb-1">Categoria</label>
                    <select 
                        className={INPUT_STYLE}
                        value={newClientCategory}
                        onChange={e => setNewClientCategory(e.target.value as ClientCategory)}
                    >
                        {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                </div>
                <div className="w-40">
                    <label className="block text-xs font-medium text-gray-500 mb-1">Fee {selectedMonth !== 'default' ? 'Mês' : 'Padrão'}</label>
                    <input 
                        type="number" 
                        className={INPUT_STYLE}
                        placeholder="0.00"
                        value={newClientFee}
                        onChange={e => setNewClientFee(e.target.value)}
                    />
                </div>
                <div className="w-40">
                    <label className="block text-xs font-medium text-gray-500 mb-1">Account Manager</label>
                    <select 
                        className={INPUT_STYLE}
                        value={(localClients.find(c => c.name === newClientName)?.accountManager) || ''}
                        onChange={e => {
                            // This is tricky because we are adding a new client. 
                            // We need a state for newClientAccountManager.
                            // But for now let's just add it to the table row editing.
                        }}
                        disabled
                    >
                        <option value="">(Adicionar na tabela)</option>
                    </select>
                </div>
                <button 
                    onClick={handleAddClient}
                    disabled={!newClientName}
                    className="bg-green-600 text-white px-4 py-2 rounded-md text-sm hover:bg-green-700 disabled:opacity-50 flex items-center gap-1 h-9"
                >
                    <Plus size={16} /> Adicionar
                </button>
             </div>

             <div className="flex items-center justify-between px-2">
               <span className="text-xs text-gray-500 font-medium tnum">
                 {sortedClients.length - totalChurnados} ativo(s)
                 {totalChurnados > 0 && <> · <span className="text-gray-400">{totalChurnados} churnado(s)</span></>}
               </span>
               {totalChurnados > 0 && (
                 <button
                   onClick={() => setShowChurnedClients(v => !v)}
                   className={`text-xs px-2 py-1 rounded border transition-colors ${showChurnedClients ? 'bg-gray-700 text-white border-gray-700' : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'}`}
                   aria-expanded={showChurnedClients}
                 >
                   {showChurnedClients ? 'Ocultar churnados' : `Mostrar churnados (${totalChurnados})`}
                 </button>
               )}
             </div>

             <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200">
                <thead>
                    <tr>
                    <th className="col-fixa px-3 py-3 text-left text-[13px] font-semibold text-gray-500">Nome</th>
                    <th className="px-3 py-3 text-left text-[13px] font-semibold text-gray-500 w-10">Contrato</th>
                    <th className="px-3 py-3 text-left text-[13px] font-semibold text-gray-500">Início</th>
                    <th className="px-3 py-3 text-left text-[13px] font-semibold text-gray-500">Status</th>
                    <th className="px-3 py-3 text-left text-[13px] font-semibold text-gray-500">Categoria</th>
                    <th className="px-3 py-3 text-left text-[13px] font-semibold text-gray-500">Account</th>
                    <th className="px-3 py-3 text-left text-[13px] font-semibold text-gray-500">
                        Fee Recorrente {selectedMonth !== 'default' && '(Mês)'}
                    </th>
                    <th className="px-3 py-3 text-left text-[13px] font-semibold text-gray-500" title="Percentual do valor de contrato que fica com esta unidade. Contrato originado pela matriz ou por outra unidade repassa 30%. Deixe 100 para contrato próprio.">
                        Repasse %
                    </th>
                    <th className="px-3 py-3 text-left text-[13px] font-semibold text-gray-500" title="O que foi implementado no contrato. Estruturação e Destrava Receita contam como Saber; setups, implementações e ferramental (site, CRM, landing page) contam como Ter.">
                        Tipo de impl.
                    </th>
                    <th className="px-3 py-3 text-left text-[13px] font-semibold text-gray-500" title="Em quantos meses a implementação é entregue. O valor de setup é reconhecido diluído nessa janela, a partir da data de início do contrato.">
                        Meses impl.
                    </th>
                    <th className="px-3 py-3 text-left text-[13px] font-semibold text-gray-500">
                        Setup (One-Time)
                    </th>
                    <th className="px-3 py-3 text-center text-[13px] font-semibold text-gray-500">
                        Inadimplente
                    </th>
                    <th className="px-3 py-3 text-center text-[13px] font-semibold text-gray-500" title="Comissões, bônus e outros faturamentos pontuais deste cliente">
                        Extras
                    </th>
                    </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-200">
                    {sortedClients.map((client, idx) => {
                        const realIndex = localClients.findIndex(c => c.name === client.name);
                        if (!client.isActive && !showChurnedClients) return null;
                        return (
                        <React.Fragment key={realIndex}>
                        {idx === primeiroChurnado && (
                          <tr className="bg-gray-100">
                            <td colSpan={13} className="col-fixa bg-gray-100 px-3 py-2 text-xs font-semibold text-gray-600">
                              Churnados — {totalChurnados} cliente(s) que não fazem mais parte da carteira
                            </td>
                          </tr>
                        )}
                        <tr className={client.isActive ? '' : 'linha-inativa bg-gray-50 opacity-75'}>
                            <td className="col-fixa px-3 py-3 whitespace-nowrap text-sm font-medium text-gray-900 min-w-[200px]">
                                {client.name}
                                {/* Categorias efetivas: a do recorrente mais a da implementação,
                                    quando há setup. Um cliente raramente pertence a uma só. */}
                                <div className="flex flex-wrap gap-1 mt-1">
                                    {getClientCategories(client).map(cat => (
                                        <span
                                            key={cat}
                                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                                                cat === 'Saber' ? 'bg-amber-50 text-amber-800 border-amber-200' :
                                                cat === 'Ter' ? 'bg-teal-50 text-teal-800 border-teal-200' :
                                                'bg-gray-100 text-gray-800 border-gray-300'
                                            }`}
                                        >
                                            {cat}
                                        </span>
                                    ))}
                                </div>
                            </td>
                             <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-500">
                                <button
                                    onClick={() => fileInputRefs.current[realIndex]?.click()}
                                    className="text-red-600 hover:text-red-800 transition-colors p-1 rounded hover:bg-red-50"
                                    title="Carregar PDF do Contrato"
                                    disabled={processingClientIndex === realIndex}
                                >
                                    {processingClientIndex === realIndex ? (
                                        <Loader size={18} className="animate-spin" />
                                    ) : (
                                        <FileText size={18} />
                                    )}
                                </button>
                                <input 
                                    type="file" 
                                    className="hidden" 
                                    accept="application/pdf"
                                    ref={el => fileInputRefs.current[realIndex] = el}
                                    onChange={(e) => handleContractUpload(e, realIndex)}
                                />
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-500">
                                <input
                                    type="date"
                                    className={`${INPUT_STYLE.replace('w-full', '')} w-36`}
                                    value={client.contractStartDate || ''}
                                    onChange={(e) => handleClientChange(realIndex, 'contractStartDate', e.target.value)}
                                />
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-500">
                                <select
                                    value={client.isActive ? 'true' : 'false'}
                                    onChange={(e) => handleClientChange(realIndex, 'isActive', e.target.value === 'true')}
                                    className={`block w-full pl-2 pr-8 py-1 text-xs font-medium border-gray-300 focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm rounded-md ${client.isActive ? 'text-green-800 bg-green-50 border-green-200' : 'text-red-800 bg-red-50 border-red-200'}`}
                                >
                                    <option value="true">Ativo</option>
                                    <option value="false">Churned</option>
                                </select>
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-500">
                                <select
                                    className={`${INPUT_STYLE.replace('w-full', '')} w-28`}
                                    value={client.category || 'Executar'}
                                    onChange={(e) => handleClientChange(realIndex, 'category', e.target.value)}
                                    title="Categoria do fee recorrente. A implementação é classificada separadamente em 'Tipo de impl.'."
                                >
                                    {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                                </select>
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-500">
                                <select 
                                    className={`${INPUT_STYLE.replace('w-full', '')} w-44`}
                                    value={client.accountManager || ''}
                                    onChange={(e) => handleClientChange(realIndex, 'accountManager', e.target.value)}
                                >
                                    <option value="">Selecione...</option>
                                    {accountOptions.map(nome => (
                                        <option key={nome} value={nome}>{nome}</option>
                                    ))}
                                    {/* Quem já saiu do time não aparece para nova escolha, mas o
                                        valor gravado continua visível em vez de sumir sem aviso. */}
                                    {client.accountManager && !accountOptions.includes(client.accountManager) && (
                                        <option value={client.accountManager}>{client.accountManager} (fora do time)</option>
                                    )}
                                </select>
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-500">
                                <input
                                    type="number"
                                    className={`${INPUT_STYLE.replace('w-full', '')} w-32 text-right`}
                                    value={getClientFee(client)}
                                    onChange={(e) => handleClientChange(realIndex, 'monthlyFee', e.target.value)}
                                />
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-500">
                                <input
                                    type="number"
                                    min={0}
                                    max={100}
                                    step={1}
                                    className={`${INPUT_STYLE.replace('w-full', '')} w-20 text-right`}
                                    value={client.repassePercent ?? 100}
                                    onChange={(e) => handleClientChange(realIndex, 'repassePercent', e.target.value)}
                                    title="Fee e setup guardam o valor CHEIO do contrato; a receita reconhecida é esse valor vezes este percentual."
                                />
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-500">
                                <select
                                    className={`${INPUT_STYLE.replace('w-full', '')} w-56`}
                                    value={client.implementationType || DEFAULT_IMPLEMENTATION_TYPE}
                                    onChange={(e) => handleClientChange(realIndex, 'implementationType', e.target.value)}
                                    disabled={!client.oneTimeFee}
                                    title={client.oneTimeFee
                                        ? 'Define se a receita de implementação entra em Saber ou em Ter.'
                                        : 'Sem valor de setup, não há receita de implementação para classificar.'}
                                >
                                    {IMPLEMENTATION_TYPES.map(t => (
                                        <option key={t.value} value={t.value}>{t.label} → {t.category}</option>
                                    ))}
                                </select>
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-500">
                                <input
                                    type="number"
                                    min={1}
                                    step={1}
                                    className={`${INPUT_STYLE.replace('w-full', '')} w-16 text-right`}
                                    value={client.implementationMonths ?? DEFAULT_IMPLEMENTATION_MONTHS}
                                    onChange={(e) => handleClientChange(realIndex, 'implementationMonths', e.target.value)}
                                    title="Use 1 para reconhecer o setup integralmente no mês de início do contrato."
                                />
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-500">
                                <input
                                    type="number"
                                    className={`${INPUT_STYLE.replace('w-full', '')} w-32 text-right`}
                                    value={client.oneTimeFee || 0}
                                    onChange={(e) => handleClientChange(realIndex, 'oneTimeFee', e.target.value)}
                                    placeholder="0.00"
                                />
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap text-center">
                                {/* Receita excluída do lucro real quando marcado */}
                                <button
                                    onClick={() => handleClientChange(realIndex, 'is_inadimplente', !client.is_inadimplente)}
                                    title={client.is_inadimplente ? 'Inadimplente: receita excluída do lucro' : 'Adimplente'}
                                    className={`px-2 py-1 rounded text-xs font-semibold border transition-colors ${
                                        client.is_inadimplente
                                            ? 'bg-red-100 text-red-700 border-red-300 hover:bg-red-200'
                                            : 'bg-green-50 text-green-700 border-green-200 hover:bg-green-100'
                                    }`}
                                >
                                    {client.is_inadimplente ? 'Inadimplente' : 'Adimplente'}
                                </button>
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap text-center">
                                <button
                                    onClick={() => setExtrasAbertos(a => ({ ...a, [realIndex]: !a[realIndex] }))
                                    }
                                    className={`text-xs px-2 py-1 rounded border transition-colors ${
                                        (client.extraRevenues?.length || 0) > 0
                                            ? 'bg-teal-50 text-teal-800 border-teal-200 hover:bg-teal-100'
                                            : 'text-gray-500 border-gray-300 hover:bg-gray-50'
                                    }`}
                                    title="Comissões, bônus e outros faturamentos pontuais"
                                >
                                    + Extras{(client.extraRevenues?.length || 0) > 0 ? ` (${client.extraRevenues!.length})` : ''}
                                </button>
                            </td>
                        </tr>
                        {extrasAbertos[realIndex] && (
                          <tr className="bg-gray-50">
                            <td colSpan={13} className="px-6 py-4">
                              <div className="max-w-3xl">
                                <p className="text-xs text-gray-500 mb-3">
                                  Faturamento pontual — comissão, bônus, um extra combinado. Entra apenas no período
                                  que contém a data e não se repete nos meses seguintes.
                                </p>
                                <div className="space-y-2">
                                  {(client.extraRevenues || []).map(extra => (
                                    <div key={extra.id} className="flex flex-wrap items-center gap-2">
                                      <input
                                        type="date"
                                        className={`${INPUT_STYLE} w-36`}
                                        value={extra.date}
                                        onChange={e => updateExtra(realIndex, extra.id, 'date', e.target.value)}
                                      />
                                      <input
                                        type="text"
                                        placeholder="Do que se trata"
                                        className={`${INPUT_STYLE} flex-1 min-w-[180px]`}
                                        value={extra.label}
                                        onChange={e => updateExtra(realIndex, extra.id, 'label', e.target.value)}
                                      />
                                      <input
                                        type="number"
                                        placeholder="0,00"
                                        className={`${INPUT_STYLE} w-32`}
                                        value={extra.amount}
                                        onChange={e => updateExtra(realIndex, extra.id, 'amount', e.target.value)}
                                      />
                                      <label className="flex items-center gap-1.5 text-xs text-gray-600 whitespace-nowrap" title="Marque quando o valor já chega líquido, sem matriz nem imposto a descontar.">
                                        <input
                                          type="checkbox"
                                          checked={!!extra.liquido}
                                          onChange={e => updateExtra(realIndex, extra.id, 'liquido', e.target.checked)}
                                        />
                                        já líquido
                                      </label>
                                      <select
                                        className={`${INPUT_STYLE} w-28`}
                                        value={extra.category || client.category}
                                        onChange={e => updateExtra(realIndex, extra.id, 'category', e.target.value)}
                                        title="Categoria em que este valor entra"
                                      >
                                        {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                                      </select>
                                      <button
                                        onClick={() => removeExtra(realIndex, extra.id)}
                                        className="text-xs text-gray-400 hover:text-neg-600 px-1"
                                        title="Remover"
                                      >✕</button>
                                    </div>
                                  ))}
                                </div>
                                <button
                                  onClick={() => addExtra(realIndex)}
                                  className="mt-3 text-xs px-2.5 py-1.5 rounded border border-gray-300 text-gray-700 hover:bg-white transition-colors"
                                >
                                  + Adicionar faturamento pontual
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                        </React.Fragment>
                    )})}
                </tbody>
                </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default Settings;
