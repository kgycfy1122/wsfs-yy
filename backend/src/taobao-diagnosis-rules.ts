import { divide, shiftDate } from './taobao-data.js'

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
  growthRate?: number | null
  launchDate?: string | null
  preheatStart?: string | null
  consumptionDifference?: number | null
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
  metrics: { sales: number | null, spend: number | null, directRoi: number | null, directCartCost: number | null }
  groups: Array<{ plan: string, action: DiagnosisAction | null, reason: string | null }>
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

function blocked(status: 'missing-data' | 'pending-rule', reason: string): DiagnosisDecision {
  return { status, action: null, targetBag: null, reason, message: `暂未诊断：${reason}` }
}
function notApplicable(): DiagnosisDecision {
  return { status: 'not-applicable', action: null, targetBag: null, reason: null, message: null }
}
function completed(input: DiagnosisInput, action: DiagnosisAction | null, targetBag: Bag | null = null, detail = ''): DiagnosisDecision {
  const roi = divide(input.directRevenue, input.spend)
  const show = (value: number | null) => value === null ? '缺失' : value.toFixed(2)
  return { status: 'completed', action, targetBag, reason: null,
    message: `截至${input.asOf}，近7天支付金额${show(input.sales)}元，推广花费${show(input.spend)}元，直接ROI ${show(roi)}${detail ? `，${detail}` : ''}${action ? `，建议${action}` : ''}${targetBag ? `，建议调整至钱袋${targetBag}` : ''}` }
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

function preheat(input: DiagnosisInput): DiagnosisDecision {
  if (!input.preheatStart || !input.launchDate) return blocked('missing-data', '缺少实际预热开始日期、开售日期')
  if (input.asOf < shiftDate(input.preheatStart, 3)) return notApplicable()
  if (input.consumptionDifference == null) return blocked('missing-data', '缺少基础日预算、计划组日预算，无法计算消耗偏差')
  if (!input.preheatQuality) return blocked('pending-rule', '预热加购排名比、上新期分组及并列算法待确认')
  const cost = divide(input.spend, input.directCarts)
  if (cost === null) return blocked('missing-data', '直购成本缺少花费或有效的直接购物车数')
  if (cost === 7) return blocked('pending-rule', '预热直购成本等于7时的档位待确认')
  const spendTier = input.consumptionDifference < -.03 ? 0 : input.consumptionDifference > .03 ? 2 : 1
  const efficiency = cost >= 7 ? 0 : cost < 4 ? (spendTier === 2 ? 4 : spendTier === 1 ? 3 : 1) : spendTier === 2 ? 3 : spendTier === 1 ? 2 : 1
  const quality = ['优质', '潜力', '常规', '一般', '低质'].indexOf(input.preheatQuality)
  const action = preheatMatrix[efficiency]![quality]!
  if (action === consume) return blocked('pending-rule', '提升消耗是否为正式输出标签待确认')
  if (action === inc) return blocked('pending-rule', '预热总加量字段与升袋2条件待确认')
  return completed(input, action, null, `预热直购成本${cost.toFixed(1)}元，${input.preheatQuality}款`)
}

function earlyBag(input: DiagnosisInput): DiagnosisDecision {
  if (!input.launchDate || !input.preheatStart) return blocked('missing-data', '缺少实际预热开始日期、开售日期，不能以上新日期代替')
  if (input.asOf < input.launchDate) return input.channel === 'crowd' ? preheat(input) : notApplicable()
  if (input.asOf === input.launchDate && input.channel === 'crowd') return blocked('pending-rule', '开售第1天预热与成交阶段重叠，优先级待确认')
  if (input.asOf > shiftDate(input.launchDate, input.channel === 'crowd' ? 2 : 6)) return notApplicable()
  if (input.new7Sales === null) return blocked('missing-data', '缺少上新7天销售额')
  const roi = input.channel === 'crowd' ? divide(input.sales, input.spend) : divide(input.directRevenue, input.spend)
  if (roi === null) return blocked('missing-data', '缺少成交金额或有效推广花费')
  if (input.channel === 'keyword' && roi === 10) return blocked('pending-rule', '关键词直接ROI等于10的处理待确认')
  const limits = input.channel === 'crowd' ? [4, 5, 6] : [6, 8, 10]
  const action = roi < limits[0]! ? stop : roi < limits[1]! ? down : roi < limits[2]! ? keep : inc
  const lower = input.channel === 'crowd' ? 3 : 6, upper = input.channel === 'crowd' ? 4 : 10
  if (input.new7Sales > 10000 && roi > upper) return blocked('pending-rule', '同时满足升袋3和袋4，升袋优先级待确认')
  return completed(input, action, input.new7Sales > 3000 && roi > lower ? 4 : null)
}

export function evaluateDiagnosis(input: DiagnosisInput): DiagnosisDecision {
  const bag = bagOf(input.plans)
  const seasonal = canPromote(input.category, input.season, input.asOf)
  if (bag === null) {
    if (input.plans.length) return blocked('pending-rule', '计划名称未识别到钱袋，无袋范围待确认')
    if (!input.arrivalDate || input.sales === null || input.visitors === null || seasonal === null) return blocked('missing-data', '潜力挖掘缺少上新日期、销售、访客或品类季节资料')
    if (input.arrivalDate > input.asOf || input.arrivalDate < shiftDate(input.asOf, -365) || !seasonal || (divide(input.sales, input.visitors) ?? 0) <= 1 || input.sales <= 3000) return notApplicable()
    if (input.arrivalDate === shiftDate(input.asOf, -365)) return blocked('pending-rule', '上新恰好365天的入袋边界待确认')
    return completed(input, null, input.sales > 15000 ? 5 : 4, `潜力挖掘，UV价值${divide(input.sales, input.visitors)!.toFixed(2)}`)
  }
  if (bag === 1 && input.channel === 'keyword') return notApplicable()
  if (bag === 1 || bag === 2) return earlyBag(input)
  if (bag === 4 || bag === 5) {
    if (seasonal === null) return blocked('missing-data', '缺少可匹配的品类与季节')
    if (!seasonal) return completed(input, bag === 4 ? stop : down, bag === 5 ? 4 : null, '超出品类可推月份')
  }
  if (bag === 5) {
    if (input.sales === null || input.spend === null) return blocked('missing-data', '品类主推红线缺少近7天支付金额或推广花费')
    if (input.sales < 10000 || input.spend / 7 < (input.channel === 'crowd' ? 200 : 100)) {
      return completed(input, null, 4, '触发品类主推降级红线；预算调整标签尚未定义')
    }
  }
  const roi = divide(input.directRevenue, input.spend)
  if (roi === null) return blocked('missing-data', '缺少直接成交金额或有效推广花费，无法计算直接ROI')
  if (bag === 4) {
    const [low, middle, high] = input.channel === 'crowd' ? [1, 3, 7] : [5, 8, 15]
    if (roi === middle) return blocked('pending-rule', `直接ROI等于${middle}时常规动销区间重叠，待确认`)
    const action = roi >= high! ? inc : roi > middle! ? keep : roi >= low! ? down : stop
    if (action === inc && input.sales === null) return blocked('missing-data', '缺少近7天支付金额，不能判断是否升袋5')
    return completed(input, action, action === inc && input.sales! > 10000 ? 5 : null)
  }
  if (bag === 3) {
    if (!input.arrivalDate) return blocked('missing-data', '新品主推缺少上新日期')
    if (input.arrivalDate > input.asOf || input.asOf > shiftDate(input.arrivalDate, 29)) return notApplicable()
    if (input.sales === null) return blocked('missing-data', '缺少近7天支付金额')
    if (input.sales >= 30000) return blocked('pending-rule', '近7天支付金额达到3万元后的销售档位待确认')
  }
  const tier = roiTier(roi, input.channel)
  if (tier === null) return blocked('pending-rule', `直接ROI等于${roi}时主推档位缺失，待确认`)
  if (input.growthRate == null) return blocked('pending-rule', '增长率公式及比较7天区间待确认')
  const growth = growthTier(input.growthRate)
  if (growth === null) return blocked('pending-rule', '增长率恰好50%的档位待确认')
  if (bag === 3) {
    const salesTier = input.sales! < 10000 ? 0 : input.sales! < 20000 ? 1 : 2
    const action = mainMatrix[growth * 3 + salesTier]![tier]!
    return completed(input, action, action === stop ? 4 : action === inc ? 5 : null)
  }
  const tables = { growth: [inc, inc, price, down], flat: [inc, keep, price, down], decline: [keep, price, down, down] }
  const trend = growth >= 3 ? 'growth' : growth === 2 ? 'flat' : 'decline'
  let action = tables[trend][3 - tier]!
  if (action === down) return completed(input, down, 4)
  return blocked('pending-rule', '品类主推总加购成本汇总公式待确认')
}

export function diagnoseOnImport(input: DiagnosisInput, previous?: DiagnosisState): DiagnosisState {
  const bag = bagOf(input.plans)
  const unchanged = previous && previous.actualBag === bag
  if (unchanged && previous.nextDueOn && input.asOf < previous.nextDueOn) {
    return { ...previous, decision: { ...previous.decision }, groups: [...previous.groups], observedOn: input.asOf, plans: input.plans }
  }
  const decision = evaluateDiagnosis(input)
  const diagnosedOn = decision.status === 'completed' ? input.asOf : unchanged ? previous.diagnosedOn : null
  const interval = bag === 4 ? 7 : bag === 5 || bag === 3 ? 3 : bag === 1 || bag === 2 ? 1 : null
  return { actualBag: bag, enteredOn: unchanged ? previous.enteredOn : input.asOf, observedOn: input.asOf,
    diagnosedOn, nextDueOn: decision.status === 'completed' && interval ? shiftDate(input.asOf, interval) : null,
    plans: input.plans, decision,
    metrics: { sales: input.sales, spend: input.spend, directRoi: divide(input.directRevenue, input.spend),
      directCartCost: divide(input.spend, input.directCarts) }, groups: [] }
}

export function groupAction(stopShare: number, decreaseShare: number, increaseShare: number): DiagnosisAction {
  return stopShare > .8 ? stop : stopShare + decreaseShare >= .5 ? down : increaseShare >= .6 ? inc : keep
}
