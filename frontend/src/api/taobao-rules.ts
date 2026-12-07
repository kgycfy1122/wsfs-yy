import { apiRequest } from './client'
export interface PromotionRules {
  values: Record<string, number>
  preheatMatrix: string[][]
  mainMatrix: string[][]
  categoryMatrix: string[][]
  categoryMonths: Record<string, number[]>
  seasonalMonths: Record<string, number[]>
}
export interface RuleSettings {
  version: number
  rules: PromotionRules
  updatedAt: string | null
  defaults: PromotionRules
  parameters: Array<{ key: string; section: string; label: string; value: number; unit: string; min: number; max: number }>
  actions: string[]
  source: { filename: string; sections: Array<{ key: string; label: string; cells: Array<{ cell: string; text: string }> }> }
}
export const getRuleSettings = () => apiRequest<RuleSettings>('taobao/rules')
export const saveRuleSettings = (version: number, rules: PromotionRules) => apiRequest<{ version: number; rules: PromotionRules; updatedAt: string | null; recalculating: boolean }>('taobao/rules', { method: 'PUT', body: JSON.stringify({ version, rules }) })
export const getRuleStatus = () => apiRequest<{ version: number; status: string; pending: boolean }>('taobao/rules/status')

export interface OperationsRules { productLevel: { low: number; middle: number; high: number } }
export interface OperationsSettings { version: number; rules: OperationsRules; updatedAt: string | null }
export const getOperationsSettings = () => apiRequest<OperationsSettings>('taobao/rules/operations')
export const saveOperationsSettings = (version: number, rules: OperationsRules) => apiRequest<OperationsSettings & { refreshed: boolean }>('taobao/rules/operations', { method: 'PUT', body: JSON.stringify({ version, rules }) })
