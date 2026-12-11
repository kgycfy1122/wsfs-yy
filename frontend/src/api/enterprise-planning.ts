import { apiRequest, uploadFile } from './client'

export interface PlanningImportResult { addedRows: number; emptyRows: number; readRows: number }
export function uploadPlanningFile(file: File, onProgress: (percent: number) => void, signal: AbortSignal) {
  return uploadFile<PlanningImportResult>('enterprise-planning/import', file, onProgress, signal)
}

export interface PlanInput {
  warmupOverride: string | null
  launchDate: string | null
  launchTotal: number | null
  seasons: string[]
  marketingFocus: string
  categoryPlans: Record<string, string>
  trendDemands: { tops: string; bottoms: string; outerwear: string }
  trendNotes: string
  notes: string
  rowFill: string | null
}
export interface EnterprisePlan extends PlanInput {
  id: string
  warmupDate: string | null
  categoryCount: number
  version: number
  pinned: boolean
  createdAt: string
  updatedAt: string
}
export interface PlanningResult {
  plans: EnterprisePlan[]
  total: number
  years: string[]
  seasons: string[]
  categoryGroups: { label: string; categories: string[] }[]
  categoryOrder: string[]
  launchTotalCategories: string[]
  categoryVersion: number
  columnFills: Record<string, string>
  fillVersion: number
  fillPalette: { value: string; label: string }[]
}
export function calculateLaunchTotal(input: Pick<PlanInput, 'launchDate' | 'categoryPlans'>, categoryOrder: readonly string[]) {
  if (!input.launchDate) return null
  return categoryOrder.reduce((total, category) => {
    const firstLine = (input.categoryPlans[category] ?? '').split(/\r?\n/, 1)[0]!.trim()
    const quantity = /^(\d+)(?:\s*[款件])?$/.exec(firstLine)
    return total + (quantity ? Number(quantity[1]) : 0)
  }, 0)
}
export function fetchPlans(filters: { search: string; year: string; season: string }, signal?: AbortSignal) {
  return apiRequest<PlanningResult>('enterprise-planning?' + new URLSearchParams(filters), { signal })
}
export function savePlan(input: PlanInput, existing: EnterprisePlan | null) {
  return apiRequest<{ plan: EnterprisePlan }>('enterprise-planning' + (existing ? '/' + existing.id : ''), {
    method: existing ? 'PATCH' : 'POST', body: JSON.stringify({ ...input, ...(existing ? { version: existing.version } : {}) }),
  })
}
export function savePlans(plans: (PlanInput & { id: string; version: number })[], fills?: { columnFills: Record<string, string>; fillVersion: number }) {
  return apiRequest<{ plans: EnterprisePlan[]; columnFills: Record<string, string>; fillVersion: number }>('enterprise-planning/batch', {
    method: 'PATCH', body: JSON.stringify({ plans, ...fills }),
  })
}
export function deletePlan(plan: EnterprisePlan) {
  return apiRequest<void>('enterprise-planning/' + plan.id, {
    method: 'DELETE', body: JSON.stringify({ version: plan.version }),
  })
}
export function saveCategoryColumns(categories: string[], launchTotalCategories: string[], renames: Record<string, string>, version: number) {
  return apiRequest<Pick<PlanningResult, 'categoryOrder' | 'categoryVersion'>>('enterprise-planning/columns', {
    method: 'PATCH', body: JSON.stringify({ categories, launchTotalCategories, renames, version }),
  })
}
export function setPlanPinned(plan: EnterprisePlan, pinned: boolean) {
  return apiRequest<{ plan: EnterprisePlan }>('enterprise-planning/' + plan.id + '/pin', {
    method: 'PATCH', body: JSON.stringify({ version: plan.version, pinned }),
  })
}
export function uploadTrendAttachment(plan: EnterprisePlan, field: 'tops' | 'bottoms' | 'outerwear', file: File) {
  return apiRequest<{ plan: EnterprisePlan }>(`enterprise-planning/${plan.id}/attachments/${field}`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), 'X-Plan-Version': String(plan.version) }, body: file,
  })
}
