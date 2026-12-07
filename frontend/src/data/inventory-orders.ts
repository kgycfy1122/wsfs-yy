export const orderTabs = [
  { key: 'spu', label: 'SPU明细' },
  { key: 'sku', label: 'SKU明细' },
  { key: 'spu-review', label: 'SPU审核' },
  { key: 'sku-review', label: 'SKU审核' },
  { key: 'purchase', label: '采购单' },
] as const

export type OrderTab = (typeof orderTabs)[number]['key']

export interface OrderColumn {
  key: string
  label: string
  width: number
  note?: string
  compact?: boolean
  sortable?: boolean
}

const stockColumns: OrderColumn[] = [
  { key: 'actualStock', label: '实际库存', width: 100, compact: true, sortable: true },
  { key: 'orderLocked', label: '订单占有', width: 100, sortable: true },
  { key: 'purchaseTransit', label: '采购在途', width: 100, sortable: true },
  { key: 'lockedReturn', label: '销退仓', width: 92, sortable: true },
  { key: 'incomingStock', label: '进货仓', width: 92, sortable: true },
  { key: 'returnTransit', label: '销退在途', width: 100, sortable: true },
  { key: 'theoreticalStock', label: '理论库存', width: 108, compact: true, sortable: true },
]

const detailColumns: OrderColumn[] = [
  { key: 'image', label: '图片', width: 64, compact: true },
  { key: 'product', label: '品类 / 款号', width: 220, compact: true, sortable: true },
  { key: 'trend', label: '7天趋势', note: '淘宝渠道', width: 112, compact: true },
  { key: 'totalSales', label: '累计销量', note: '净销', width: 106, sortable: true },
  { key: 'taobaoSales', label: '淘宝近7天销量', width: 132, compact: true, sortable: true },
  { key: 'otherSales', label: '其他昨日销量', width: 124, sortable: true },
  { key: 'dailySales', label: '淘宝日均', note: '净销/7', width: 104, compact: true, sortable: true },
  { key: 'returnRate', label: '退货率', width: 92, sortable: true },
  { key: 'level', label: '层级', width: 100, compact: true },
  { key: 'safeDays', label: '安全周转天数', width: 124, sortable: true },
  { key: 'actualDays', label: '实际周转天数', width: 124, sortable: true },
  ...stockColumns,
]

const spuOrderColumns: OrderColumn[] = [
  { key: 'promotionSpend', label: '推广花费', width: 112, sortable: true },
  { key: 'safetyDemand', label: '安全需求', width: 112, sortable: true },
  { key: 'replenishmentUnits', label: '需补件数', width: 112, compact: true, sortable: true },
  { key: 'minimumOrder', label: '起订量', width: 124 },
  { key: 'orderQuantity', label: '整款下单数', width: 124 },
  { key: 'remark', label: '备注', width: 160 },
  { key: 'status', label: '状态', width: 108 },
]

export function columnsForOrderTab(tab: OrderTab): OrderColumn[] {
  if (tab === 'sku-review') return [
    { key: 'color', label: '颜色', width: 120 },
    { key: 'size', label: '尺码', width: 104 },
    { key: 'level', label: '层级', width: 104 },
    { key: 'returnRate', label: '退货率', width: 108 },
    { key: 'actualDays', label: '实际周转天数', width: 136 },
    { key: 'orderedDays', label: '下单后周转天数', width: 140 },
    { key: 'theoreticalStock', label: '理论库存', width: 124 },
    { key: 'salesShare', label: '近30天占比', width: 124 },
    { key: 'orderQuantity', label: '下单明细', width: 112 },
    { key: 'reviewStatus', label: '审核状态', width: 108 },
  ]
  if (tab === 'spu-review') return [
    { key: 'image', label: '图片', width: 64 },
    { key: 'product', label: '款式 / 名称', width: 360 },
    { key: 'level', label: '层级', width: 92 },
    { key: 'returnRate', label: '退货率', width: 100, sortable: true },
    { key: 'actualDays', label: '实际周转天数', width: 124, sortable: true },
    { key: 'theoreticalStock', label: '理论库存', width: 112, sortable: true },
    { key: 'replenishmentQuantity', label: '需补件数', width: 112, sortable: true },
    { key: 'orderQuantity', label: '整款下单数', width: 124, sortable: true },
    { key: 'reviewStatus', label: '审核状态', width: 108 },
  ]
  if (tab === 'purchase') return [
    { key: 'color', label: '颜色', width: 240 },
    { key: 'size', label: '尺码', width: 340 },
    { key: 'orderQuantity', label: '下单数量', width: 160 },
  ]
  const columns = [...detailColumns]
  if (tab === 'spu') columns.push(...spuOrderColumns)
  if (tab.startsWith('sku')) columns.splice(2, 0, { key: 'sku', label: 'SKU / 规格', width: 180, compact: true })
  return columns
}
