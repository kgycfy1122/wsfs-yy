import { apiRequest } from './client'
import type { InventoryStructureDimension, InventoryStructureItem } from '../data/inventory-structure'

export const fetchInventoryStructure = (signal?: AbortSignal) => apiRequest<{ dimensions: InventoryStructureDimension[] }>('inventory/structure-settings', { signal })
export const saveInventoryStructure = (key: string, version: number, items: InventoryStructureItem[]) => apiRequest<InventoryStructureDimension>(`inventory/structure-settings/${encodeURIComponent(key)}`, { method: 'PUT', body: JSON.stringify({ version, items }) })

export interface InventoryMetric {
  value: number | null
  populatedRows: number
  reason: string | null
}
export type InventoryBasis = 'daily' | 'promotion'

export interface InventoryOverview {
  replenishmentBasis: InventoryBasis
  replenishmentByBasis: Record<InventoryBasis, Record<'replenishmentStyles' | 'replenishmentUnits', InventoryMetric>>
  taobaoSalesAsOf: string | null
  returnRateWindow: { from: string; to: string } | null
  source: {
    table: '商品库存'
    skuCount: number
    styleCount: number
    inventorySkuCount: number
    stockUpdatedAt: string | null
    updatedAt: string | null
  }
  stock: Record<'actualStock' | 'orderOccupied' | 'purchaseInTransit' | 'returnInTransit' | 'incomingStock' | 'theoreticalStock', InventoryMetric>
  replenishment: Record<'matchedStyles' | 'replenishmentStyles' | 'replenishmentUnits' | 'outOfStockStyles' | 'salesLast7Days', InventoryMetric>
}

export function fetchInventoryOverview(signal?: AbortSignal, basis: InventoryBasis = 'daily', refresh = false) {
  return apiRequest<InventoryOverview>('inventory/overview?basis=' + basis + (refresh ? '&refresh=1' : ''), { signal })
}

export interface InventoryDetails {
  basis?: InventoryBasis
  mode: 'spu' | 'sku'
  rows: { id: string; [key: string]: string | number | null | Array<number | null> }[]
  total: number
  page: number
  pageSize: number
  pages: number
  categories: string[]
  seasons?: string[]
  dates?: string[]
  trendDates?: string[]
  trendAsOf?: string | null
  otherSalesDate?: string
  asOf?: string | null
  notes?: Record<string, string>
  sortableKeys: string[]
  summary: { styleCount: number; theoreticalStock: string | null; replenishmentUnits: string | null;
    orderStyles?: number | null; outOfStockStyles?: number | null; promotionSpend?: string | null }
}
export function fetchInventoryDetails(query: { mode: 'spu' | 'sku'; search: string; category: string; sort: string; order: string; page: number; pageSize: number;
  basis?: InventoryBasis; level?: string; stockStatus?: string; season?: string; arrivalFrom?: string; arrivalTo?: string }, signal?: AbortSignal) {
  return apiRequest<InventoryDetails>('inventory/details?' + new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)])), { signal })
}

export type InventoryOrderField = 'minimumOrder' | 'orderQuantity' | 'remark'
export interface InventoryOrderEntry { styleCode: string; field: InventoryOrderField; value: string | number | null; token?: string }
export const fetchInventoryOrderVersion = (signal?: AbortSignal) => apiRequest<{ version: string }>('inventory/order-version', { signal })
export function saveInventoryOrderEntry(input: InventoryOrderEntry & { previous: string | number | null }) {
  return apiRequest<InventoryOrderEntry>('inventory/order-entry', { method: 'PATCH', body: JSON.stringify(input) })
}

export interface InventoryWorkflowSku { sku: string; color: string | null; size: string | null; theoreticalStock: number | null; gap: number | null; quantity: number | null; finalQuantity: number | null; ordered: boolean }
export interface InventoryWorkflowStyle { styleCode: string; name: string | null; orderQuantity: number; replenishmentUnits: number | null; fingerprint: string; status: string; skus: InventoryWorkflowSku[]; unallocated: number; difference: number }
export interface InventoryWorkflow { batchKey: string; basis: InventoryBasis; rows: InventoryWorkflowStyle[]; total: number; page: number; pages: number }
export const fetchInventoryWorkflow = (basis: InventoryBasis, search: string, page: number, signal?: AbortSignal) => apiRequest<InventoryWorkflow>('inventory/order-workflow?' + new URLSearchParams({ basis, search, page: String(page) }), { signal })
export const saveInventoryReview = (input: { batchKey: string; styleCode: string; fingerprint: string; action: string; sku?: string }) => apiRequest<{ saved: boolean }>('inventory/order-review', { method: 'POST', body: JSON.stringify(input) })
export interface InventoryPurchase { batchKey: string; styleCode: string; sku: string; color: string | null; size: string | null; quantity: string; approvedAt: string; orderedAt: string | null }
export const fetchInventoryPurchases = (signal?: AbortSignal) => apiRequest<{ rows: InventoryPurchase[] }>('inventory/purchases', { signal })
export const inventoryPurchaseExportUrl = (format: 'csv' | 'xlsx') => (import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '') || '/api') + '/inventory/purchases/export?format=' + format
