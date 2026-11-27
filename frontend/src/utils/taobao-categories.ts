const categoryOrder = [
  'T恤', '背心吊带', '毛针织衫', '衬衫', '蕾丝衫/雪纺衫',
  '毛衣', '马夹', '卫衣/绒衫', '短外套', '风衣',
  '西装', '皮衣', '毛呢外套', '皮草', '棉衣/棉服',
  '羽绒服', '半身裙', '休闲裤', '短裤', '打底裤',
  '牛仔裤', '连衣裙', '时尚套装', '休闲运动套装', '无效商品',
]

const categoryRanks = new Map(categoryOrder.map((category, index) => [category, index]))

export function compareTaobaoCategories(left: string, right: string) {
  const leftRank = categoryRanks.get(left) ?? Number.MAX_SAFE_INTEGER
  const rightRank = categoryRanks.get(right) ?? Number.MAX_SAFE_INTEGER
  return leftRank - rightRank || left.localeCompare(right, 'zh-CN')
}
