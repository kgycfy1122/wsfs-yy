export interface InventoryStructureItem {
  label: string
  value: number
}

export interface InventoryStructureDimension {
  key: string
  label: string
  items: InventoryStructureItem[]
  version: number
}

// 页签与下单看板的既有筛选名称；结构图的名称和数量从设置接口读取。
export const inventoryStructureDimensions: Array<Pick<InventoryStructureDimension, 'key' | 'label'> & { items: Pick<InventoryStructureItem, 'label'>[] }> = [
  {
    key: 'sales-level', label: '销售层级',
    items: ['滞销款', '零动销款', '平销款', '潜力款', '热卖款'].map(label => ({ label })),
  },
  {
    key: 'category', label: '产品分类',
    items: ['T恤', '毛针织衫', '毛衣', '', '其他'].map(label => ({ label })),
  },
  {
    key: 'new-old', label: '新老品',
    items: ['老品', '新品'].map(label => ({ label })),
  },
  {
    key: 'current-year', label: '本年新款',
    items: ['本年新款', '往年老款'].map(label => ({ label })),
  },
  {
    key: 'season', label: '季节',
    items: ['仲秋', '盛夏', '初夏', '初冬', '其他'].map(label => ({ label })),
  },
  {
    key: 'source', label: '款式来源',
    items: ['自研款', '外采款', '未标注', '跟卖款'].map(label => ({ label })),
  },
]
