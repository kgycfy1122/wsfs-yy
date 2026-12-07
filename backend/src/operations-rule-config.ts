import { RuleSettingsError } from './promotion-rule-config.js'

export interface OperationsRuleConfig {
  productLevel: { low: number; middle: number; high: number }
}

export const defaultOperationsRules: OperationsRuleConfig = {
  productLevel: { low: 5, middle: 10, high: 20 },
}

export function validateOperationsRules(input: unknown): OperationsRuleConfig {
  const invalid = () => new RuleSettingsError(400, 'INVALID_OPERATIONS_RULES', '商品等级分界值须为非负数 且低档小于中档 中档小于高档')
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).length !== 1 || !('productLevel' in input)) throw invalid()
  const level = input.productLevel
  if (!level || typeof level !== 'object' || Array.isArray(level)
    || Object.keys(level).length !== 3 || !['low', 'middle', 'high'].every(key => key in level)) throw invalid()
  const { low, middle, high } = level as Record<string, unknown>
  if (![low, middle, high].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1000000)
    || !(Number(low) < Number(middle) && Number(middle) < Number(high))) throw invalid()
  return { productLevel: { low: low as number, middle: middle as number, high: high as number } }
}

export function productLevel(coefficient: number | null, rules: OperationsRuleConfig = defaultOperationsRules): string | null {
  if (coefficient === null || !Number.isFinite(coefficient)) return null
  const { low, middle, high } = rules.productLevel
  // Preserve the supplied IFS order and strict comparisons, including the gap at low.
  return coefficient < low ? 'D滞销款' : coefficient > high ? 'A优质款'
    : coefficient > middle ? 'B潜力款' : coefficient > low ? 'C慢销款' : null
}
