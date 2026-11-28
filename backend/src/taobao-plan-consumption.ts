export interface PlanSpend {
  id: string
  scene: string
  plan: string
  spend: number | null
}

export interface PlanConsumption {
  scene: string
  plan: string
  productSpend: number | null
  groupSpend: number | null
  productCount: number
  consumptionShare: number | null
  budgetShare: number
  difference: number | null
  reason: string | null
}

export const planConsumptionKey = (id: string, scene: string, plan: string) => JSON.stringify([id, scene, plan])

export function buildPlanConsumptions(rows: PlanSpend[]) {
  const groups = new Map<string, Map<string, number | null>>()
  for (const row of rows) {
    const key = JSON.stringify([row.scene, row.plan])
    const members = groups.get(key) ?? new Map<string, number | null>()
    const value = row.spend !== null && Number.isFinite(row.spend) && row.spend >= 0 ? row.spend : null
    const previous = members.get(row.id)
    members.set(row.id, value === null || previous === null ? null : (previous ?? 0) + value)
    groups.set(key, members)
  }
  const result = new Map<string, PlanConsumption>()
  for (const [key, members] of groups) {
    const [scene, plan] = JSON.parse(key) as [string, string]
    const incomplete = [...members.values()].some(value => value === null)
    const groupSpend = incomplete ? null : [...members.values()].reduce<number>((total, value) => total + value!, 0)
    const reason = incomplete ? '计划组近7天花费存在缺失或无效值' : groupSpend === null || groupSpend <= 0 ? '计划组近7天总花费必须大于0' : null
    const budgetShare = 1 / members.size
    for (const [id, productSpend] of members) {
      const consumptionShare = !reason && productSpend !== null ? productSpend / groupSpend! : null
      result.set(planConsumptionKey(id, scene, plan), { scene, plan, productSpend, groupSpend,
        productCount: members.size, consumptionShare, budgetShare,
        difference: consumptionShare === null ? null : consumptionShare - budgetShare, reason })
    }
  }
  return result
}
