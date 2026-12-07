import { ref } from 'vue'
import type { InventoryBasis } from '../api/inventory'

// Share the current calculation basis between the inventory overview and order details.
export const replenishmentBasis = ref<InventoryBasis>('daily')
