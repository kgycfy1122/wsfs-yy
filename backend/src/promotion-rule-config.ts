import { AsyncLocalStorage } from 'node:async_hooks'

export const ruleActions = ['💚增加预算', '💛维持预算', '❤️下调预算', '🤎优化价格', '🚫停止推广', '💙提升消耗'] as const
const [inc, keep, down, price, stop, consume] = ruleActions
const parameter = (key: string, section: string, label: string, value: number, unit = '', min = 0, max = 100000000) => ({ key, section, label, value, unit, min, max })
export const ruleParameters = [
  ...[1,1,3,7,3].map((value, i) => parameter('interval' + (i + 1), 'general', `钱袋${i + 1}诊断间隔`, value, '天', 1, 365)),
  parameter('preheatDays', 'general', '上新日期前的预热天数', 7, '天', 1, 90),
  parameter('preheatWait', 'general', '预热累计数据等待天数', 3, '天', 1, 90),
  parameter('crowdSaleDays', 'general', '人群成交阶段持续天数', 3, '天', 1, 90),
  parameter('keywordSaleDays', 'general', '关键词放量成交阶段持续天数', 7, '天', 1, 90),
  parameter('planWait', 'general', '钱袋2放量与钱袋3主推首次数据等待天数', 3, '天', 1, 90),
  parameter('mainDays', 'general', '新品主推的上新诊断窗口', 30, '天', 1, 365),
  parameter('deviation', 'early', '消耗偏差上下界', 3, '%', 0, 100),
  parameter('cartLow', 'early', '直购低成本上界', 4, '元'), parameter('cartHigh', 'early', '直购中成本上界', 7, '元'),
  ...[5, 10, 30, 70].map((v, i) => parameter('quality' + i, 'early', ['优质排名比上界', '潜力排名比上界', '常规排名比上界', '一般排名比上界'][i]!, v, '%', 0, 100)),
  parameter('preheatCarts', 'early', '增加预算时升钱袋2的加购量下限（大于）', 100, '件'),
  ...[4, 5, 6].map((v, i) => parameter('crowdEarlyRoi' + i, 'early', ['人群停止推广ROI上界', '人群下调预算ROI上界', '人群维持预算ROI上界'][i]!, v)),
  ...[6, 8, 10].map((v, i) => parameter('keywordEarlyRoi' + i, 'keyword', ['关键词停止推广ROI上界', '关键词下调预算ROI上界', '关键词维持预算ROI上界'][i]!, v)),
  parameter('advanceSales4', 'early', '成交阶段升钱袋4销售额下限（大于）', 3000, '元'), parameter('advanceSales3', 'early', '成交阶段升钱袋3销售额下限（大于）', 10000, '元'),
  parameter('crowdAdvance4', 'early', '人群升钱袋4 ROI下限（大于）', 3), parameter('crowdAdvance3', 'early', '人群升钱袋3 ROI下限（大于）', 4),
  parameter('keywordAdvance4', 'keyword', '关键词升钱袋4 ROI下限（大于）', 6), parameter('keywordAdvance3', 'keyword', '关键词升钱袋3 ROI下限（大于）', 10),
  ...[-50, -10, 10, 50].map((v, i) => parameter('growth' + i, 'main', ['急降增长率上界', '下坡增长率上界', '平滑增长率上界', '爬坡增长率上界'][i]!, v, '%', -100, 10000)),
  ...[10000, 20000, 30000].map((v, i) => parameter('mainSales' + i, 'main', ['普通销售额上界', '潜力销售额上界', '爆款销售额上界'][i]!, v, '元')),
  ...(['crowd', 'keyword'] as const).flatMap(channel => (channel === 'crowd' ? [1, 2, 3] : [6, 8, 10]).map((v, i) => parameter(channel + 'MainRoi' + i, 'main', `${channel === 'crowd' ? '人群' : '关键词'}直接ROI${['差档上界', '中档上界', '高档上界'][i]}`, v))),
  ...(['crowd', 'keyword'] as const).flatMap(channel => (channel === 'crowd' ? [1, 3, 7] : [5, 8, 15]).map((v, i) => parameter(channel + 'RegularRoi' + i, 'regular', `${channel === 'crowd' ? '人群' : '关键词'}${['停止推广ROI上界', '下调预算ROI上界', '维持预算ROI上界'][i]}`, v))),
  parameter('regularAdvance', 'regular', '增加预算时升钱袋5销售额下限（大于）', 10000, '元'),
  parameter('groupStop', 'regular', '群组停止推广消耗占比下限（大于）', 80, '%', 0, 100),
  parameter('groupDecrease', 'regular', '群组停止加下调预算消耗占比（达到）', 50, '%', 0, 100),
  parameter('groupIncrease', 'regular', '群组增加预算消耗占比（达到）', 60, '%', 0, 100),
  parameter('categorySales', 'category', '降级红线：实际支付金额下限', 10000, '元'),
  parameter('crowdDailySpend', 'category', '降级红线：人群实际日耗下限', 200, '元'), parameter('keywordDailySpend', 'category', '降级红线：关键词实际日耗下限', 100, '元'),
  parameter('crowdCartCap', 'category', '人群总加购成本上限', 5, '元'), parameter('keywordCartCap', 'category', '关键词总加购成本上限', 1.5, '元'),
  parameter('potentialAge', 'potential', '上新时间最多', 365, '天', 1, 3650), parameter('potentialUv', 'potential', 'UV价值下限（大于）', 1, '元'),
  parameter('potentialSales4', 'potential', '挖掘进入钱袋4销售额下限（大于）', 3000, '元'), parameter('potentialSales5', 'potential', '挖掘进入钱袋5销售额下限（大于）', 15000, '元'),
] as const

export interface PromotionRuleConfig {
  values: Record<string, number>
  preheatMatrix: string[][]
  mainMatrix: string[][]
  categoryMatrix: string[][]
  categoryMonths: Record<string, number[]>
  seasonalMonths: Record<string, number[]>
}
const all = Array.from({ length: 12 }, (_, i) => i + 1)
export const defaultPromotionRules: PromotionRuleConfig = {
  values: Object.fromEntries(ruleParameters.map(p => [p.key, p.value])),
  preheatMatrix: [[price,price,price,down,stop],[consume,consume,keep,keep,stop],[consume,consume,keep,down,stop],[inc,inc,keep,down,stop],[inc,inc,keep,down,stop]],
  mainMatrix: [[stop,stop,stop,stop],[stop,down,down,price],[stop,down,price,price],[stop,stop,price,price],[stop,down,price,price],[stop,down,price,price],[stop,down,keep,keep],[stop,keep,keep,inc],[stop,keep,keep,inc],[price,keep,inc,inc],[price,keep,inc,inc],[price,inc,inc,inc],[price,keep,inc,inc],[price,inc,inc,inc],[price,inc,inc,inc]],
  categoryMatrix: [[inc,inc,price,down],[inc,keep,price,down],[keep,price,down,down]],
  categoryMonths: { 毛衣:[1,2,10,11,12],休闲裤:all,半身裙:[1,2,3,4,5,6,7,8,9],毛针织衫:[1,2,3,8,9,10,11,12],衬衫:[2,3,4,5,8,9,10,11],T恤:all,牛仔裤:all,马夹:[1,2,8,9,10,11,12],连衣裙:all,羽绒服:[1,2,10,11,12],'棉衣/棉服':[1,2,10,11,12],'卫衣/绒衫':[1,2,8,9,10,11,12],短外套:[1,2,3,4,8,9,10,11,12],时尚套装:all,背心吊带:[4,5,6,7,8],毛呢外套:[1,2,11,12],'蕾丝衫/雪纺衫':[4,5,6,7,8],风衣:[2,3,4,8,9,10,11],西装:[2,3,4,8,9,10,11],短裤:[4,5,6,7,8],休闲运动套装:all,皮衣:[1,2,3,8,9,10,11],皮草:[1,2,10,11,12] },
  seasonalMonths: { 春:[2,3,4],夏:[4,5,6,7,8],秋:[8,9,10,11],冬:[11,12,1,2],四季:all },
}
const context = new AsyncLocalStorage<PromotionRuleConfig>()
export const promotionRules = () => context.getStore() ?? defaultPromotionRules
export const ruleValue = (key: string) => promotionRules().values[key]!
export const withPromotionRules = <T>(rules: PromotionRuleConfig, action: () => T): T => context.run(rules, action)

export class RuleSettingsError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message) }
}
export function validatePromotionRules(input: unknown): PromotionRuleConfig {
  const invalid = (message: string): never => { throw new RuleSettingsError(400, 'INVALID_RULES', message) }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid('规则格式无效')
  const r = input as PromotionRuleConfig
  if (Object.keys(r).sort().join() !== Object.keys(defaultPromotionRules).sort().join()) return invalid('规则字段不完整或含未知字段')
  if (!r.values || Object.keys(r.values).length !== ruleParameters.length) return invalid('诊断参数不完整')
  for (const p of ruleParameters) {
    const value = r.values[p.key]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < p.min || value > p.max || (p.unit === '天' && !Number.isInteger(value))) return invalid(`${p.label}数值无效`)
  }
  for (const keys of [ ['cartLow','cartHigh'], ['quality0','quality1','quality2','quality3'], ['growth0','growth1','growth2','growth3'], ['mainSales0','mainSales1','mainSales2'], ['advanceSales4','advanceSales3'], ['potentialSales4','potentialSales5'], ...['crowdEarlyRoi','keywordEarlyRoi','crowdMainRoi','keywordMainRoi','crowdRegularRoi','keywordRegularRoi'].map(k=>[k+'0',k+'1',k+'2']), ['crowdAdvance4','crowdAdvance3'], ['keywordAdvance4','keywordAdvance3'] ]) {
    if (keys.some((key,i)=>i>0 && r.values[key]! <= r.values[keys[i-1]!]!)) return invalid('相邻档位阈值必须从小到大')
  }
  if (r.values.preheatWait! > r.values.preheatDays!) return invalid('预热等待天数不能超过预热天数')
  for (const [key, rows, cols] of [['preheatMatrix',5,5], ['mainMatrix',15,4], ['categoryMatrix',3,4]] as const) {
    const m = r[key]
    const allowed: readonly string[] = key === 'preheatMatrix' ? ruleActions : key === 'categoryMatrix' ? [inc,keep,down,price] : [inc,keep,down,price,stop]
    if (!Array.isArray(m) || m.length !== rows || m.some(row=>!Array.isArray(row)||row.length!==cols||row.some(a=>!allowed.includes(a)))) return invalid('诊断矩阵行列或建议类型无效')
  }
  for (const key of ['categoryMonths','seasonalMonths'] as const) {
    const months = r[key]
    if (!months || typeof months !== 'object' || Array.isArray(months) || Object.keys(months).sort().join() !== Object.keys(defaultPromotionRules[key]).sort().join()) return invalid('品类或季节列表无效')
    for (const list of Object.values(months)) if (!Array.isArray(list)||list.some(m=>!Number.isInteger(m)||m<1||m>12)||new Set(list).size!==list.length) return invalid('可推月份必须是1至12之间的不重复月份')
  }
  return structuredClone(r)
}
