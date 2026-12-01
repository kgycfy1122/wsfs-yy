export interface InventoryStructureItem {
  label: string
  value: number
}

export interface InventoryStructureDimension {
  key: string
  label: string
  items: InventoryStructureItem[]
}

// 用户提供的固定结构数据，独立于尚未接入的库存实时统计。
export const inventoryStructureDimensions: InventoryStructureDimension[] = [
  {
    key: 'sales-level', label: '销售层级',
    items: [
      { label: '滞销款', value: 67331 },
      { label: '零动销款', value: 31343 },
      { label: '平销款', value: 27717 },
      { label: '潜力款', value: 16658 },
      { label: '热卖款', value: 999 },
    ],
  },
  {
    key: 'category', label: '产品分类',
    items: [
      { label: 'T恤', value: 26069 },
      { label: '毛针织衫', value: 25987 },
      { label: '毛衣', value: 16289 },
      { label: '', value: 15574 },
      { label: '其他', value: 60129 },
    ],
  },
  {
    key: 'new-old', label: '新老品',
    items: [
      { label: '老品', value: 129028 },
      { label: '新品', value: 15020 },
    ],
  },
  {
    key: 'current-year', label: '本年新款',
    items: [
      { label: '本年新款', value: 84345 },
      { label: '往年老款', value: 59703 },
    ],
  },
  {
    key: 'season', label: '季节',
    items: [
      { label: '仲秋', value: 43705 },
      { label: '盛夏', value: 31637 },
      { label: '初夏', value: 16162 },
      { label: '初冬', value: 15831 },
      { label: '其他', value: 36713 },
    ],
  },
  {
    key: 'source', label: '款式来源',
    items: [
      { label: '自研款', value: 82063 },
      { label: '外采款', value: 37569 },
      { label: '未标注', value: 15574 },
      { label: '跟卖款', value: 8842 },
    ],
  },
]
