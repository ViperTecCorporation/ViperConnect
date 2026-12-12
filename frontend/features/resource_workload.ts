import { escapeHtml as e } from '../core/html.js'
import { t } from '../core/i18n.js'

interface Operation { operation: string; count: number; maxMs: number; p95Ms: number; averageWaitMs?: number; maxWaitMs?: number }
export interface WorkloadView {
  rpc?: { pending: number; pendingBytes: number; oldestPendingMs: number; replyConsumers: number; rejected: number; timedOut: number; replyQueuesCreated: number }
  storage: { count: number; active: number; errors: number; operations: Operation[] }
  sql: { count: number; active: number; errors: number; operations: Operation[] }
  coalescedReads: number
}
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? String(Math.round(value * 100) / 100) : '—'
export function renderResourceWorkload(value: WorkloadView): string {
  const fact = (name: string, n: unknown) => `<div><dt>${e(name)}</dt><dd>${e(number(n))}</dd></div>`
  const operations = (label: string, rows: Operation[]) => `<h4>${e(label)}</h4><div class="table-wrap"><table><thead><tr><th>${t('Operação')}</th><th>${t('Chamadas')}</th><th>${t('Espera média (ms)')}</th><th>${t('Execução p95 (ms)')}</th><th>${t('Execução máxima (ms)')}</th></tr></thead><tbody>${(Array.isArray(rows) ? rows : []).slice(0, 8).map(row => `<tr><td>${e(row.operation)}</td><td>${number(row.count)}</td><td>${number(row.averageWaitMs)}</td><td>${number(row.p95Ms)}</td><td>${number(row.maxMs)}</td></tr>`).join('') || `<tr><td colspan="5">${t('Sem operações observadas.')}</td></tr>`}</tbody></table></div>`
  return `<section class="resource-workload" aria-label="${t('Diagnóstico de armazenamento/RPC')}"><h3>${t('Diagnóstico de armazenamento/RPC')}</h3><p class="storage-caption">${t('Contadores desde o início do processo. Espera inclui transporte; p95 aproximado por faixas. SQL cobre somente consultas da Uno, não o interior do SDK.')}</p><dl class="resource-facts">${fact(t('RPC pendentes'), value.rpc?.pending)}${fact(t('Espera RPC mais antiga (ms)'), value.rpc?.oldestPendingMs)}${fact(t('RPC recusados por limite'), value.rpc?.rejected)}${fact(t('Timeouts RPC'), value.rpc?.timedOut)}${fact(t('Consumidores de resposta RPC'), value.rpc?.replyConsumers)}${fact(t('Filas de resposta criadas'), value.rpc?.replyQueuesCreated)}${fact(t('Leituras compartilhadas'), value.coalescedReads)}${fact(t('Operações de armazenamento ativas'), value.storage?.active)}</dl>${operations(t('Operações de armazenamento'), value.storage?.operations)}${operations('SQL · fingerprints', value.sql?.operations)}</section>`
}
