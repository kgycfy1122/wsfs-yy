import { apiRequest } from './client'

export interface InventoryMetric {
  value: number | null
  populatedRows: number
  reason: string | null
}

export interface InventoryOverview {
  source: {
    table: '商品库存表'
    skuCount: number
    styleCount: number
    inventorySkuCount: number
    stockUpdatedAt: string | null
    updatedAt: string | null
  }
  stock: Record<'actualStock' | 'orderOccupied' | 'purchaseInTransit' | 'returnInTransit' | 'incomingStock' | 'theoreticalStock', InventoryMetric>
  replenishment: Record<'matchedStyles' | 'replenishmentStyles' | 'replenishmentUnits' | 'outOfStockStyles' | 'salesLast7Days', InventoryMetric>
}

export function fetchInventoryOverview(signal?: AbortSignal) {
  return apiRequest<InventoryOverview>('inventory/overview', { signal })
}
