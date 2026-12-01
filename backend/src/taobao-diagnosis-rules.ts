import { divide, shiftDate } from './taobao-data.js'
import type { PlanConsumption } from './taobao-plan-consumption.js'

export type DiagnosisChannel = 'crowd' | 'keyword'
export type Bag = 1 | 2 | 3 | 4 | 5
export type DiagnosisStatus = 'completed' | 'missing-data' | 'pending-rule' | 'not-applicable'
export const diagnosisActions = {
  increase: '💚增加预算', maintain: '💛维持预算', decrease: '❤️下调预算',
  price: '🤎优化价格', stop: '🚫停止推广', consume: '💙提升消耗',
} as const
export type DiagnosisAction = typeof diagnosisActions[keyof typeof diagnosisActions]

export interface DiagnosisInput {
  channel: DiagnosisChannel
  asOf: string
  plans: string[]
  otherActualBag?: Bag | null
  category: string | null
  season: string | null
  arrivalDate: string | null
  sales: number | null
  visitors: number | null
  spend: number | null
  directRevenue: number | null
  directCarts: number | null
  carts: number | null
  new7Sales: number | null
  keywordDataStart?: string | null
  planDataStart?: string | null
  previousSales?: number | null
  growthRate?: number | null
  totalCartCost?: number | null
  launchDate?: string | null
  preheatStart?: string | null
  consumptionDifference?: number | null
  consumptionPendingReason?: string
  consumptionMissingReason?: string
  consumptionGroups?: PlanConsumption[]
  directCartCost?: number | null
  preheatCarts?: number | null
  preheatRank?: number | null
  preheatRankRatio?: number | null
  preheatQuality?: '优质' | '潜力' | '常规' | '一般' | '低质'
}

export interface DiagnosisDecision {
  status: DiagnosisStatus
  action: DiagnosisAction | null
  targetBag: Bag | null
  reason: string | null
  message: string | null
}

export interface DiagnosisState {
  actualBag: Bag | null
  enteredOn: string
  observedOn: string
  diagnosedOn: string | null
  nextDueOn: string | null
  decision: DiagnosisDecision
  plans: string[]
  metrics: { sales: number | null, spend: number | null, directRoi: number | null, directCartCost: number | null,
    consumptionGroups?: PlanConsumption[], keywordDataStart?: string | null,
    planDataStart?: string | null, previousSales?: number | null, growthRate?: number | null,
    seasonallyPromotable?: boolean | null, totalCartCost?: number | null,
    uvValue?: number | null, listingAgeDays?: number | null, otherActualBag?: Bag | null }
  groups: Array<{ plan: string, action: DiagnosisAction | null, reason: string | null,
    metrics?: { productCount: number, totalSpend: number, stopCount: number, decreaseCount: number, increaseCount: number,
      stopShare: number, decreaseShare: number, increaseShare: number, maintainCount?: number, maintainShare?: number } }>
}

const allMonths = Array.from({ length: 12 }, (_, index) => index + 1)
const categoryMonths: Record<string, number[]> = {
  毛衣: [1, 2, 10, 11, 12], 休闲裤: allMonths, 半身裙: [1, 2, 3, 4, 5, 6, 7, 8, 9],
  毛针织衫: [1, 2, 3, 8, 9, 10, 11, 12], 衬衫: [2, 3, 4, 5, 8, 9, 10, 11],
  T恤: allMonths, 牛仔裤: allMonths, 马夹: [1, 2, 8, 9, 10, 11, 12], 连衣裙: allMonths,
  羽绒服: [1, 2, 10, 11, 12], '棉衣/棉服': [1, 2, 10, 11, 12],
  '卫衣/绒衫': [1, 2, 8, 9, 10, 11, 12], 短外套: [1, 2, 3, 4, 8, 9, 10, 11, 12],
  时尚套装: allMonths, 背心吊带: [4, 5, 6, 7, 8], 毛呢外套: [1, 2, 11, 12],
  '蕾丝衫/雪纺衫': [4, 5, 6, 7, 8], 风衣: [2, 3, 4, 8, 9, 10, 11],
  西装: [2, 3, 4, 8, 9, 10, 11], 短裤: [4, 5, 6, 7, 8], 休闲运动套装: allMonths,
  皮衣: [1, 2, 3, 8, 9, 10, 11], 皮草: [1, 2, 10, 11, 12],
}
const seasonalMonths: Record<string, number[]> = {
  春: [2, 3, 4], 夏: [4, 5, 6, 7, 8], 秋: [8, 9, 10, 11], 冬: [11, 12, 1, 2], 四季: allMonths,
}

export function canPromote(category: string | null, season: string | null, asOf: string): boolean | null {
  const seasonKey = season?.includes('四季') ? '四季' : season?.match(/[春夏秋冬]/)?.[0]
  const months = (category ? categoryMonths[category] : undefined) ?? (seasonKey ? seasonalMonths[seasonKey] : undefined)
  return months ? months.includes(Number(asOf.slice(5, 7))) : null
}

export function bagOf(plans: string[]): Bag | null {
  const fragments: Record<Bag, string> = { 1: '测款', 2: '新品放量', 3: '新品主推', 4: '动销', 5: '品类主推' }
  return ([5, 3, 4, 2, 1] as Bag[]).find((bag) => plans.some((plan) => plan.includes(fragments[bag]))) ?? null
}

export function crowdBagLabel(bag: Bag | null): string | null {
  const names = { 1: '新品测款', 2: '新品放量', 3: '新品主推', 4: '常规动销', 5: '品类主推' }
  return bag === null ? null : `钱袋${bag}:${names[bag]}`
}

function isDate(value: string | null | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function crowdBagOneDates(arrivalDate: string | null) {
  if (!isDate(arrivalDate)) return null
  return { preheatStart: shiftDate(arrivalDate, -7), firstDiagnosis: shiftDate(arrivalDate, -4),
    preheatEnd: arrivalDate, launchDate: shiftDate(arrivalDate, 1), lastDiagnosis: shiftDate(arrivalDate, 3) }
}

export function preheatQualityOf(ratio: number | null | undefined): DiagnosisInput['preheatQuality'] | undefined {
  if (ratio == null || !Number.isFinite(ratio) || ratio < 0 || ratio > 1) return undefined
  return ratio <= .05 ? '优质' : ratio <= .1 ? '潜力' : ratio <= .3 ? '常规' : ratio <= .7 ? '一般' : '低质'
}

function roundCartCost(value: number | null): number | null {
  if (value === null || !Number.isFinite(value) || value < 0) return null
  return Math.round((value + Number.EPSILON * Math.max(1, value)) * 10) / 10
}

export function crowdDirectCartCost(spend: number | null, directCarts: number | null) {
  return roundCartCost(divide(spend, directCarts))
}

export function rankPreheatProducts(products: Array<{ id: string, arrivalDate: string | null, carts: number | null }>) {
  const groups = new Map<string, typeof products>()
  const result = new Map<string, { rank: number | null, ratio: number | null }>()
  for (const product of products) {
    if (!product.arrivalDate) continue
    const group = groups.get(product.arrivalDate) ?? []
    group.push(product); groups.set(product.arrivalDate, group)
  }
  for (const group of groups.values()) {
    if (group.some(product => product.carts === null || !Number.isFinite(product.carts))) {
      for (const product of group) result.set(product.id, { rank: null, ratio: null })
      continue
    }
    const ordered = [...group].sort((left, right) => right.carts! - left.carts!)
    let rank = 0, previous: number | null = null
    ordered.forEach((product, index) => {
      if (product.carts !== previous) rank = index + 1
      previous = product.carts
      result.set(product.id, { rank, ratio: rank / group.length })
    })
  }
  return result
}

function blocked(status: 'missing-data' | 'pending-rule', reason: string): DiagnosisDecision {
  return { status, action: null, targetBag: null, reason, message: `暂未诊断：${reason}` }
}
function notApplicable(): DiagnosisDecision {
  return { status: 'not-applicable', action: null, targetBag: null, reason: null, message: null }
}
function roiTier(value: number, channel: DiagnosisChannel): number | null {
  const [low, middle, high] = channel === 'crowd' ? [1, 2, 3] : [6, 8, 10]
  return value < low! ? 0 : value < middle! ? 1 : value < high! ? 2 : value > high! ? 3 : null
}
function growthTier(value: number): number | null {
  return value < -.5 ? 0 : value < -.1 ? 1 : value < .1 ? 2 : value < .5 ? 3 : value > .5 ? 4 : null
}

const { increase: inc, maintain: keep, decrease: down, price, stop, consume } = diagnosisActions
const mainMatrix: DiagnosisAction[][] = [
  [stop, stop, stop, stop], [stop, down, down, price], [stop, down, price, price],
  [stop, stop, price, price], [stop, down, price, price], [stop, down, price, price],
  [stop, down, keep, keep], [stop, keep, keep, inc], [stop, keep, keep, inc],
  [price, keep, inc, inc], [price, keep, inc, inc], [price, inc, inc, inc],
  [price, keep, inc, inc], [price, inc, inc, inc], [price, inc, inc, inc],
]
const preheatMatrix: DiagnosisAction[][] = [
  [price, price, price, down, stop], [consume, consume, keep, keep, stop],
  [consume, consume, keep, down, stop], [inc, inc, keep, down, stop], [inc, inc, keep, down, stop],
]

function crowdEarlyBag(input: DiagnosisInput, bag: 1 | 2): DiagnosisDecision {
  const dates = crowdBagOneDates(input.arrivalDate)
  if (!dates) return blocked('missing-data', '缺少有效上新日期，无法确定预热及开售阶段')
  if (input.asOf < dates.firstDiagnosis || input.asOf > dates.lastDiagnosis) return notApplicable()
  const show = (value: number) => Number(value.toFixed(2)).toString()
  if (input.asOf >= dates.launchDate) {
    const roi = divide(input.sales, input.spend)
    if (roi === null) return blocked('missing-data', '成交阶段缺少支付金额或有效人群计划推广花费')
    const action = roi < 4 ? stop : roi < 5 ? down : roi < 6 ? keep : inc
    const targetBag = input.new7Sales !== null && Number.isFinite(input.new7Sales)
      ? input.new7Sales > 10000 && roi > 4 ? 3 : input.new7Sales > 3000 && roi > 3 ? 4 : null
      : null
    return { status: 'completed', action, targetBag, reason: null,
      message: `推广总花费${show(input.spend!)}元，成交期间销售ROI为${show(roi)}，建议${action}` }
  }
  const difference = input.consumptionDifference ?? null
  if (difference === null || !Number.isFinite(difference)) return blocked(input.consumptionPendingReason ? 'pending-rule' : 'missing-data',
    input.consumptionPendingReason ?? input.consumptionMissingReason ?? '缺少有效商品花费、计划组花费或组内商品数，无法计算消耗偏差')
  const potential = preheatQualityOf(input.preheatRankRatio) ?? input.preheatQuality
  if (!potential && input.preheatRankRatio === null) return blocked('missing-data', '同上新日期组缺少完整预热总加购数据，无法计算排名比')
  if (!potential) return blocked('pending-rule', '预热加购排名比、上新期分组及并列算法待确认')
  if (input.preheatRank == null || !Number.isSafeInteger(input.preheatRank) || input.preheatRank < 1) return blocked('missing-data', '缺少预热总加购排名，无法生成诊断报告')
  const cost = input.directCartCost === undefined ? crowdDirectCartCost(input.spend, input.directCarts) : roundCartCost(input.directCartCost)
  if (input.spend === null || cost === null || !Number.isFinite(cost) || cost < 0) return blocked('missing-data', '缺少人群近7天花费或有效直购成本')
  // Ratios exactly at +/-3 percentage points belong to the middle tier.
  const spendTier = difference < -.03 - 1e-12 ? 0 : difference > .03 + 1e-12 ? 2 : 1
  const efficiency = cost >= 7 ? 0 : cost < 4 ? (spendTier === 2 ? 4 : spendTier === 1 ? 3 : 1) : spendTier === 2 ? 3 : spendTier === 1 ? 2 : 1
  const quality = ['优质', '潜力', '常规', '一般', '低质'].indexOf(potential)
  if (quality < 0) return blocked('missing-data', '预热潜力诊断结果无效')
  const action = preheatMatrix[efficiency]![quality]!
  const efficiencyName = ['低效', '慢速', '中速', '快速', '高效'][efficiency]!
  const targetBag = bag === 1 && action === inc && input.preheatCarts != null && Number.isFinite(input.preheatCarts) && input.preheatCarts > 100 ? 2 : null
  return { status: 'completed', action, targetBag, reason: null,
    message: `近7天花费${show(input.spend)}元直购成本${cost.toFixed(1)}元${efficiencyName}，预热总加购排名${input.preheatRank}${potential}款，建议${action}` }
}

function keywordBagTwo(input: DiagnosisInput): DiagnosisDecision {
  const dates = crowdBagOneDates(input.arrivalDate)
  if (!dates) return blocked('missing-data', '缺少有效上新日期，无法确定关键词成交阶段')
  if (input.asOf < dates.launchDate || input.asOf > shiftDate(dates.launchDate, 6)) return notApplicable()
  if (!isDate(input.keywordDataStart)) return blocked('missing-data', '缺少当前钱袋2关键词计划首次产生数据的日期')
  if (input.asOf < shiftDate(input.keywordDataStart, 3)) return notApplicable()
  const roi = divide(input.directRevenue, input.spend)
  if (roi === null || !Number.isFinite(roi)) return blocked('missing-data', '成交阶段缺少关键词直接成交金额或有效推广花费')
  const targetBag = input.new7Sales !== null && Number.isFinite(input.new7Sales)
    ? input.new7Sales > 10000 && roi > 10 ? 3 : input.new7Sales > 3000 && roi > 6 ? 4 : null
    : null
  if (roi === 10) return { ...blocked('pending-rule', '关键词直接ROI等于10的预算调整待确认'), targetBag }
  const action = roi < 6 ? stop : roi < 8 ? down : roi < 10 ? keep : inc
  const show = (value: number) => Number(value.toFixed(2)).toString()
  return { status: 'completed', action, targetBag, reason: null,
    message: `关键词推广总花费${show(input.spend!)}元，成交阶段直接ROI为${show(roi)}，建议${action}` }
}

function mainBagThree(input: DiagnosisInput): DiagnosisDecision {
  if (!isDate(input.arrivalDate)) return blocked('missing-data', '新品主推缺少有效上新日期')
  if (input.asOf < input.arrivalDate || input.asOf > shiftDate(input.arrivalDate, 29)) return notApplicable()
  if (!isDate(input.planDataStart)) return blocked('missing-data', '缺少当前渠道钱袋3计划首次产生数据的日期')
  if (input.asOf < shiftDate(input.planDataStart, 3)) return notApplicable()
  if (input.sales === null || !Number.isFinite(input.sales)) return blocked('missing-data', '缺少近7天支付金额')
  if (input.sales >= 30000) return blocked('pending-rule', '近7天支付金额达到3万元后的销售档位待确认')
  const roi = divide(input.directRevenue, input.spend)
  if (roi === null || !Number.isFinite(roi)) return blocked('missing-data', '缺少当前渠道近7天直接成交金额或有效推广花费')
  const tier = roiTier(roi, input.channel)
  if (tier === null) return blocked('pending-rule', `直接ROI等于${roi}时主推档位缺失，待确认`)
  if (input.growthRate == null || !Number.isFinite(input.growthRate)) return blocked('missing-data', '缺少有效对比7天支付金额，无法计算本期除以上期减1的增长率')
  const growth = growthTier(input.growthRate)
  if (growth === null) return blocked('pending-rule', '增长率恰好50%的档位待确认')
  const salesTier = input.sales < 10000 ? 0 : input.sales < 20000 ? 1 : 2
  const action = mainMatrix[growth * 3 + salesTier]![tier]!
  const show = (value: number) => Number(value.toFixed(2)).toString()
  return { status: 'completed', action, targetBag: action === stop ? 4 : action === inc ? 5 : null, reason: null,
    message: `近7天支付金额${show(input.sales)}元，同比${show(input.growthRate * 100)}%，直接ROI为${show(roi)}，建议${action}` }
}

function potentialMining(input: DiagnosisInput): DiagnosisDecision {
  if (!isDate(input.arrivalDate)) return blocked('missing-data', '潜力挖掘缺少有效上新日期')
  const age = listingAgeDays(input)
  if (age === null) return blocked('missing-data', '潜力挖掘缺少有效统计日期')
  if (age < 0 || age > 365) return notApplicable()
  const seasonal = canPromote(input.category, input.season, input.asOf)
  if (seasonal === null) return blocked('missing-data', '潜力挖掘缺少可匹配的品类与季节')
  if (!seasonal) return notApplicable()
  if (input.sales === null || !Number.isFinite(input.sales)) return blocked('missing-data', '潜力挖掘缺少近7日支付金额')
  if (input.sales <= 3000) return notApplicable()
  const uv = potentialUvValue(input)
  if (uv === null) return blocked('missing-data', '潜力挖掘缺少有效的近7日商品访客数，无法计算UV价值')
  if (uv <= 1) return notApplicable()
  const targetBag = input.sales > 15000 ? 5 : 4
  const show = (value: number) => Number(value.toFixed(2)).toString()
  const uvText = Number(uv.toFixed(2)) === 1 ? uv.toString() : show(uv)
  return { status: 'completed', action: null, targetBag, reason: null,
    message: `近7天支付金额${show(input.sales)}元，UV价值${uvText}，上新${age}天，季节可推，建议入钱袋${targetBag}` }
}

function listingAgeDays(input: DiagnosisInput): number | null {
  if (!isDate(input.arrivalDate) || !isDate(input.asOf)) return null
  return Math.round((Date.parse(input.asOf + 'T00:00:00Z') - Date.parse(input.arrivalDate + 'T00:00:00Z')) / 86400000)
}

function potentialUvValue(input: DiagnosisInput): number | null {
  if (input.sales === null || !Number.isFinite(input.sales) || input.visitors === null || !Number.isFinite(input.visitors)) return null
  const uv = divide(input.sales, input.visitors)
  return uv !== null && Number.isFinite(uv) ? uv : null
}

function bagFiveResult(input: DiagnosisInput, action: DiagnosisAction, targetBag: Bag | null = null, detail = ''): DiagnosisDecision {
  const show = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? '缺失' : Number(value.toFixed(2)).toString()
  return { status: 'completed', action, targetBag, reason: detail || null,
    message: `近7天支付金额${show(input.sales)}元，同比${show(input.growthRate == null ? null : input.growthRate * 100)}%，直接ROI ${show(divide(input.directRevenue, input.spend))}，总加购成本${show(input.totalCartCost)}，建议${action}${targetBag === 4 ? '，降级至钱袋4:常规动销' : ''}` }
}

function categoryBagFive(input: DiagnosisInput): DiagnosisDecision {
  const seasonal = canPromote(input.category, input.season, input.asOf)
  if (seasonal === null) return blocked('missing-data', '缺少可匹配的品类与季节')
  if (!seasonal) return bagFiveResult(input, down, 4, '超出品类可推月份')
  const validSales = input.sales !== null && Number.isFinite(input.sales)
  const validSpend = input.spend !== null && Number.isFinite(input.spend)
  if (validSales && input.sales! < 10000) return bagFiveResult(input, down, 4, '近7日实际支付金额低于10000元，触发降级红线')
  const dailyLimit = input.channel === 'crowd' ? 200 : 100
  if (validSpend && input.spend! / 7 < dailyLimit) return bagFiveResult(input, down, 4, `近7日实际日耗低于${dailyLimit}元，触发降级红线`)
  if (!validSales || !validSpend) return blocked('missing-data', '品类主推红线缺少近7天实际支付金额或推广花费')
  const roi = divide(input.directRevenue, input.spend)
  if (roi === null || !Number.isFinite(roi)) return blocked('missing-data', '缺少当前渠道近7天直接成交金额或有效推广花费')
  const [low, middle, high] = input.channel === 'crowd' ? [1, 2, 3] : [6, 8, 10]
  const tier = roi < low! ? 0 : roi < middle! ? 1 : roi < high! ? 2 : 3
  if (input.growthRate == null || !Number.isFinite(input.growthRate)) return blocked('missing-data', '缺少有效对比7天支付金额，无法计算本期除以上期减1的增长率')
  const growth = growthTier(input.growthRate)
  if (growth === null) return blocked('pending-rule', '增长率恰好50%的档位待确认')
  const tables = { growth: [inc, inc, price, down], flat: [inc, keep, price, down], decline: [keep, price, down, down] }
  const trend = growth >= 3 ? 'growth' : growth === 2 ? 'flat' : 'decline'
  const action = tables[trend][3 - tier]!
  if (action === down) return bagFiveResult(input, down, 4, '触发品类主推矩阵降级')
  if (input.totalCartCost == null || !Number.isFinite(input.totalCartCost) || input.totalCartCost < 0) return blocked('missing-data', '缺少当前渠道有效的近7日总加购成本')
  const limited = input.totalCartCost > (input.channel === 'crowd' ? 5 : 1.5) && (action === inc || action === keep)
  return bagFiveResult(input, limited ? price : action, null, limited ? '总加购成本超出上限，预算建议调整为优化价格' : '')
}

export function evaluateDiagnosis(input: DiagnosisInput): DiagnosisDecision {
  const bag = bagOf(input.plans)
  const seasonal = canPromote(input.category, input.season, input.asOf)
  if (bag === null) {
    if (input.otherActualBag != null) return notApplicable()
    return potentialMining(input)
  }
  if (bag === 1 && input.channel === 'keyword') return notApplicable()
  if ((bag === 1 || bag === 2) && input.channel === 'crowd') return crowdEarlyBag(input, bag)
  if (bag === 2) return keywordBagTwo(input)
  if (bag === 3) return mainBagThree(input)
  if (bag === 5) return categoryBagFive(input)
  if (bag === 4) {
    if (seasonal === null) return blocked('missing-data', '缺少可匹配的品类与季节')
    if (!seasonal) return { status: 'completed', action: stop, targetBag: null, reason: null, message: '超出品类可推月份，建议🚫停止推广退出' }
  }
  const roi = divide(input.directRevenue, input.spend)
  if (roi === null) return blocked('missing-data', '缺少直接成交金额或有效推广花费，无法计算直接ROI')
  if (bag === 4) {
    const [low, middle, high] = input.channel === 'crowd' ? [1, 3, 7] : [5, 8, 15]
    const action = roi >= high! ? inc : roi >= middle! ? keep : roi >= low! ? down : stop
    if (action === inc && (input.sales === null || !Number.isFinite(input.sales))) return blocked('missing-data', '缺少近7天支付金额，不能判断是否升袋5')
    const show = (value: number | null) => value === null ? '缺失' : Number(value.toFixed(2)).toString()
    return { status: 'completed', action, targetBag: action === inc && input.sales! > 10000 ? 5 : null, reason: null,
      message: `近7日ROI ${show(roi)}，近7日支付金额为${show(input.sales)}元，建议${action}` }
  }
  return notApplicable()
}

export function diagnoseOnImport(input: DiagnosisInput, previous?: DiagnosisState, regenerate = false): DiagnosisState {
  const bag = bagOf(input.plans)
  const unchanged = previous && previous.actualBag === bag
  const keywordTwo = input.channel === 'keyword' && bag === 2
  const timedPlans = keywordTwo || bag === 3
  const samePlans = !timedPlans || JSON.stringify([...new Set(input.plans.filter(plan => bagOf([plan]) === bag))].sort())
    === JSON.stringify([...new Set((previous?.plans ?? []).filter(plan => bagOf([plan]) === bag))].sort())
  const activeMainWindow = bag !== 3 || isDate(input.arrivalDate) && isDate(input.planDataStart)
    && input.asOf >= input.arrivalDate && input.asOf <= shiftDate(input.arrivalDate, 29)
    && input.asOf >= shiftDate(input.planDataStart, 3)
    && previous?.metrics.planDataStart === input.planDataStart
  if (!regenerate && unchanged && samePlans && activeMainWindow && previous.nextDueOn && input.asOf < previous.nextDueOn) {
    return { ...previous, decision: { ...previous.decision }, groups: [...previous.groups], observedOn: input.asOf, plans: input.plans }
  }
  const decision = evaluateDiagnosis(input)
  const diagnosedOn = decision.status === 'completed' ? input.asOf : unchanged && samePlans ? previous.diagnosedOn : null
  const interval = bag === 4 ? 7 : bag === 5 || bag === 3 ? 3 : bag === 1 || bag === 2 ? 1 : null
  return { actualBag: bag, enteredOn: unchanged ? previous.enteredOn : input.asOf, observedOn: input.asOf,
    diagnosedOn, nextDueOn: decision.status === 'completed' && interval ? shiftDate(input.asOf, interval) : null,
    plans: input.plans, decision,
    metrics: { sales: input.sales, spend: input.spend, directRoi: divide(input.directRevenue, input.spend),
      directCartCost: input.channel === 'crowd' && (bag === 1 || bag === 2)
        ? input.directCartCost === undefined ? crowdDirectCartCost(input.spend, input.directCarts) : roundCartCost(input.directCartCost)
        : divide(input.spend, input.directCarts),
      ...(input.consumptionGroups ? { consumptionGroups: input.consumptionGroups } : {}),
      ...(keywordTwo ? { keywordDataStart: input.keywordDataStart ?? null } : {}),
      ...(bag === null ? { uvValue: potentialUvValue(input), listingAgeDays: listingAgeDays(input),
        seasonallyPromotable: canPromote(input.category, input.season, input.asOf), otherActualBag: input.otherActualBag ?? null } : {}),
      ...(bag === 4 || bag === 5 ? { planDataStart: input.planDataStart ?? null,
        seasonallyPromotable: canPromote(input.category, input.season, input.asOf) } : {}),
      ...(bag === 5 ? { totalCartCost: input.totalCartCost ?? null } : {}),
      ...(bag === 3 || bag === 5 ? { planDataStart: input.planDataStart ?? null, previousSales: input.previousSales ?? null,
        growthRate: input.growthRate ?? null } : {}) }, groups: [] }
}

export function groupAction(stopShare: number, decreaseShare: number, increaseShare: number): DiagnosisAction {
  return stopShare > .8 ? stop : stopShare + decreaseShare >= .5 ? down : increaseShare >= .6 ? inc : keep
}
