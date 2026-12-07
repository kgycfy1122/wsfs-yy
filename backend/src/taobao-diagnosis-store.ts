import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { isDeepStrictEqual } from 'node:util'
import { onOperationsImported, notifyTaobaoSourceChanged } from './taobao-source-events.js'
import { shouldDeferOperationsDiagnosis } from './operations-import-workload.js'
import { database } from './db.js'
import { loadTaobaoDiagnosisRows } from './taobao-diagnosis-data.js'
import { buildTaobaoProducts, numberValue, shiftDate, divide } from './taobao-data.js'
import { readOperationsSettings } from './operations-rule-store.js'
import { bagOf, crowdBagLabel, crowdBagOneDates, crowdDirectCartCost, rankPreheatProducts, diagnoseOnImport, groupAction, diagnosisActions, type DiagnosisChannel, type DiagnosisInput, type DiagnosisState } from './taobao-diagnosis-rules.js'
import { buildPlanConsumptions, planConsumptionKey } from './taobao-plan-consumption.js'
import { withPromotionRules, ruleValue } from './promotion-rule-config.js'
import { readPromotionSettings } from './promotion-rule-store.js'
import { prepareDiagnosisReplay } from './taobao-diagnosis-replay.js'
import { setDiagnosisReplayPending } from './diagnosis-workload.js'
import { acquireDiagnosisLock, releaseDiagnosisLock, appendDiagnosisJob, readDiagnosisJobs,
  updateDiagnosisJob, type DiagnosisJob } from './taobao-diagnosis-journal.js'

interface Plan extends RowDataPacket { id: string, scene: string, plan: string, spend: unknown, spend_missing?: number, direct_revenue_missing?: number,
  cart_cost?: unknown,
  cost_spend?: unknown, cost_direct_carts?: unknown, direct_revenue: unknown, direct_carts: unknown, carts: unknown, active: number }
type Product = ReturnType<typeof buildTaobaoProducts>[number]
const arrivalMetadataSql = "JSON_TABLE(?, '$[*]' COLUMNS (`商品ID` VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci PATH '$.id', `上新日期` DATE PATH '$.date')) m"
const inputArrivalMetadata = (items: Array<[string, DiagnosisInput]>) => JSON.stringify(items.map(([key, input]) => ({ id: (JSON.parse(key) as [string, DiagnosisChannel])[0], date: input.arrivalDate })))
const channels: DiagnosisChannel[] = ['crowd', 'keyword']
const keyOf = (id: string, channel: DiagnosisChannel) => JSON.stringify([id, channel])
const asState = (value: DiagnosisState | string): DiagnosisState => typeof value === 'string' ? JSON.parse(value) as DiagnosisState : value
const quote = (name: string) => '`' + name + '`'
const summaryFields = ['关键词计划', '人群计划', '关键词钱袋', '人群钱袋', '关键词调整', '人群调整',
  '关键词诊断', '人群诊断', '关键词钱袋调整', '人群钱袋调整', '关键词诊断日', '人群诊断日',
  '关键词入袋日期', '人群入袋日期', '关键词下次诊断日期', '人群下次诊断日期', '关键词诊断状态', '人群诊断状态']
const bagNames = { 1: '新品测款', 2: '新品放量', 3: '新品主推', 4: '常规动销', 5: '品类主推' }
const bagLabel = (bag: DiagnosisState['actualBag']) => bag === null ? null : `${bag}：${bagNames[bag]}`
const planList = (plans: string[]) => [...new Set(plans)].sort().map((plan, index) => `${index + 1}.${plan}`).join('\n') || null
const sum = (values: Array<number | null>) => {
  const present = values.filter((value): value is number => value !== null)
  return present.length ? present.reduce((total, value) => total + value, 0) : null
}

export async function enqueueOperationsDiagnosis(connection: PoolConnection, uploadId?: string, dates?: string[]) {
  for (const date of dates?.length ? [...new Set(dates)].sort() : [undefined]) {
    await appendDiagnosisJob(connection, uploadId, 'import', undefined, date)
  }
}

export async function readDiagnosisStates(connection: PoolConnection) {
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT \`商品ID\` AS id, \`人群诊断状态\` AS crowd, \`关键词诊断状态\` AS keyword,
    CAST(\`人群入袋日期\` AS CHAR) AS crowd_entered, CAST(\`关键词入袋日期\` AS CHAR) AS keyword_entered,
    CAST(\`人群下次诊断日期\` AS CHAR) AS crowd_due, CAST(\`关键词下次诊断日期\` AS CHAR) AS keyword_due,
    CAST(\`人群诊断日\` AS CHAR) AS crowd_diagnosed, CAST(\`关键词诊断日\` AS CHAR) AS keyword_diagnosed FROM \`诊断数据\``)
  const states = new Map<string, DiagnosisState>()
  for (const row of rows) for (const channel of channels) {
    if (!row[channel]) continue
    const state = asState(row[channel] as DiagnosisState | string)
    if (!state) continue
    states.set(keyOf(String(row.id), channel), { ...state, enteredOn: row[channel + '_entered'] ?? state.enteredOn,
      nextDueOn: row[channel + '_due'] ?? null, diagnosedOn: row[channel + '_diagnosed'] ?? state.diagnosedOn })
  }
  return states
}

export async function attachDiagnosisResults(connection: PoolConnection, products: Product[]) {
  const states = await readDiagnosisStates(connection)
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT ${['商品ID', '合作等级', ...summaryFields.slice(0, 10)].map(quote).join(', ')},
    CAST(\`关键词诊断日\` AS CHAR) AS keyword_date, CAST(\`人群诊断日\` AS CHAR) AS crowd_date,
    CAST(\`人群入袋日期\` AS CHAR) AS crowd_entered, CAST(\`关键词入袋日期\` AS CHAR) AS keyword_entered,
    CAST(\`人群下次诊断日期\` AS CHAR) AS crowd_due, CAST(\`关键词下次诊断日期\` AS CHAR) AS keyword_due FROM \`诊断数据\``)
  const byId = new Map(rows.map((row) => [String(row['商品ID']), row]))
  for (const product of products) {
    const crowd = states.get(keyOf(product.id, 'crowd')), keyword = states.get(keyOf(product.id, 'keyword'))
    const row = byId.get(product.id)
    product.cooperationLevel = typeof row?.['合作等级'] === 'string' ? row['合作等级'].trim() || null : null
    product.operation.cooperationLevel = product.cooperationLevel
    if (row && (crowd || row['人群计划'] !== null)) product.crowdPlan = row['人群计划'] ?? null
    if (row && (keyword || row['关键词计划'] !== null)) product.keywordPlan = row['关键词计划'] ?? null
    product.crowdDiagnosis = row?.['人群诊断'] ?? null
    product.keywordDiagnosis = row?.['关键词诊断'] ?? null
    product.crowdAdjustment = row?.['人群调整'] ?? null
    product.keywordAdjustment = row?.['关键词调整'] ?? null
    Object.assign(product, {
      crowdBag: row?.['人群钱袋'] ?? null, keywordBag: row?.['关键词钱袋'] ?? null,
      crowdBagAdjustment: row?.['人群钱袋调整'] ?? null, keywordBagAdjustment: row?.['关键词钱袋调整'] ?? null,
      crowdDiagnosisDate: row?.crowd_date ?? null, keywordDiagnosisDate: row?.keyword_date ?? null,
      crowdBagEnteredOn: row?.crowd_entered ?? null, keywordBagEnteredOn: row?.keyword_entered ?? null,
      crowdNextDiagnosisDate: row?.crowd_due ?? null, keywordNextDiagnosisDate: row?.keyword_due ?? null,
      diagnosis: { crowd: crowd ?? null, keyword: keyword ?? null },
    })
  }
}

async function writeSummaryResults(connection: PoolConnection, states: Map<string, DiagnosisState>, previous?: Map<string, DiagnosisState>, reset = false, updateObservations = true) {
  const byId = new Map<string, Partial<Record<DiagnosisChannel, DiagnosisState>>>()
  for (const [key, state] of states) {
    const [id, channel] = JSON.parse(key) as [string, DiagnosisChannel]
    const product = byId.get(id) ?? {}
    product[channel] = state; byId.set(id, product)
  }
  const comparable = (state?: DiagnosisState) => {
    if (!state) return null
    const { observedOn: _observed, ...meaningful } = state
    return meaningful
  }
  const values = [...byId].filter(([id, { crowd, keyword }]) => reset || !previous
    || !isDeepStrictEqual(comparable(crowd), comparable(previous.get(keyOf(id, 'crowd'))))
    || !isDeepStrictEqual(comparable(keyword), comparable(previous.get(keyOf(id, 'keyword'))))).map(([id, { crowd, keyword }]) => {
    const message = (state?: DiagnosisState) => state?.decision.status === 'completed' ? state.decision.message : null
    return [id, planList(keyword?.plans ?? []), planList(crowd?.plans ?? []),
      bagLabel(keyword?.actualBag ?? null), crowdBagLabel(crowd?.actualBag ?? null),
      keyword?.decision.action ?? null, crowd?.decision.action ?? null, message(keyword), message(crowd),
      crowdBagLabel(keyword?.decision.targetBag ?? null), crowdBagLabel(crowd?.decision.targetBag ?? null),
      keyword?.diagnosedOn ?? null, crowd?.diagnosedOn ?? null,
      keyword?.actualBag != null ? keyword.enteredOn : null, crowd?.actualBag != null ? crowd.enteredOn : null,
      keyword?.nextDueOn ?? null, crowd?.nextDueOn ?? null,
      keyword ? JSON.stringify(keyword) : null, crowd ? JSON.stringify(crowd) : null]
  })
  // Plans and actual crowd bags persist; only a real plan change may reclassify a bag.
  const clearedFields = summaryFields.filter(field => field !== '人群计划' && field !== '人群钱袋')
  if (reset || !previous) await connection.query(`UPDATE \`诊断数据\` SET ${clearedFields.map((field) => `${quote(field)} = NULL`).join(', ')}, \`诊断更新时间\` = CURRENT_TIMESTAMP(3)`)
  else {
    const removed = [...new Set([...previous.keys()].map(key => (JSON.parse(key) as [string, DiagnosisChannel])[0]))].filter(id => !byId.has(id))
    if (removed.length) await connection.query(`UPDATE \`诊断数据\` SET ${clearedFields.map(field => `${quote(field)} = NULL`).join(', ')}, \`诊断更新时间\` = CURRENT_TIMESTAMP(3) WHERE \`商品ID\` IN (?)`, [removed])
  }
  const columns = ['商品ID', ...summaryFields]
  for (let offset = 0; offset < values.length; offset += 200) {
    const batch = values.slice(offset, offset + 200)
    const select = columns.map((column) => `? AS ${quote(column)}`).join(', ')
    await connection.query(`UPDATE \`诊断数据\` s JOIN (${batch.map(() => 'SELECT ' + select).join(' UNION ALL ')}) v
      ON v.\`商品ID\` = s.\`商品ID\` SET ${summaryFields.filter(field => field !== '人群钱袋').map((field) =>
        `s.${quote(field)} = ${field === '人群计划' ? `COALESCE(v.${quote(field)}, s.${quote(field)})` : `v.${quote(field)}`}`).join(', ')},
      s.\`诊断更新时间\` = CURRENT_TIMESTAMP(3)`, batch.flat())
  }
  // An interval carry-forward changes only the observation day. Patch the small JSON paths
  // in place instead of rewriting both full states and every summary field.
  if (previous && !reset && updateObservations) {
    const written = new Set(values.map(row => String(row[0])))
    const observed = new Map<string, string[]>()
    for (const [id, state] of byId) {
      if (written.has(id)) continue
      const date = state.crowd?.observedOn ?? state.keyword?.observedOn
      if (!date || state.crowd?.observedOn === previous.get(keyOf(id, 'crowd'))?.observedOn
        && state.keyword?.observedOn === previous.get(keyOf(id, 'keyword'))?.observedOn) continue
      const ids = observed.get(date) ?? []; ids.push(id); observed.set(date, ids)
    }
    for (const [date, ids] of observed) await connection.query(`UPDATE \`诊断数据\` SET
      \`人群诊断状态\` = JSON_SET(\`人群诊断状态\`, '$.observedOn', ?),
      \`关键词诊断状态\` = JSON_SET(\`关键词诊断状态\`, '$.observedOn', ?),
      \`诊断更新时间\` = CURRENT_TIMESTAMP(3) WHERE \`商品ID\` IN (?)`, [date, date, ids])
  }
}

function makeInput(product: Product, channel: DiagnosisChannel, asOf: string, rows: Plan[], savedCrowdPlan?: string | null): DiagnosisInput {
  const scene = channel === 'crowd' ? '人群推广' : '关键词推广'
  const channelRows = rows.filter((row) => row.scene === scene)
  let names = channelRows.filter((row) => row.active).map((row) => row.plan)
  if (channel === 'crowd' && !names.length && savedCrowdPlan) names = savedCrowdPlan.split(/\r?\n/).map(plan => plan.replace(/^\d+[.、]\s*/, '').trim()).filter(Boolean)
  const actualBag = bagOf(names)
  const selectedNames = new Set(names.filter((plan) => bagOf([plan]) === actualBag))
  const selected = channelRows.filter((row) => selectedNames.has(row.plan))
  const weeklySpend = sum(selected.map(row => numberValue(row.spend)))
  const earlyCrowd = channel === 'crowd' && (actualBag === 1 || actualBag === 2)
  const cartCost = actualBag === 5 ? sum(channelRows.map(row => numberValue(row.cart_cost))) : null
  return { channel, asOf, plans: names, category: product.category, season: product.season,
    arrivalDate: product.arrivalDate, sales: product.sales.d7.revenue, visitors: product.sales.d7.visitors,
    new7Sales: product.sales.new7.revenue,
    ...(actualBag === 5 ? { totalCartCost: cartCost === null ? null : Number(cartCost.toFixed(4)) } : {}),
    ...(earlyCrowd ? {
      directCartCost: (() => {
        const spend = sum(channelRows.map(row => numberValue(row.cost_spend)))
        const carts = sum(channelRows.map(row => numberValue(row.cost_direct_carts)))
        return crowdDirectCartCost(spend, carts)
      })(),
    } : {}),
    spend: [3, 4, 5].includes(actualBag ?? 0) && selected.some(row => Number(row.spend_missing) > 0) ? null : weeklySpend,
    directRevenue: [3, 4, 5].includes(actualBag ?? 0) && selected.some(row => Number(row.direct_revenue_missing) > 0)
      ? null : sum(selected.map((row) => numberValue(row.direct_revenue))),
    directCarts: sum(selected.map((row) => numberValue(row.direct_carts))),
    carts: sum(selected.map((row) => numberValue(row.carts))) }
}

function attachCrowdEarlyBagConsumption(inputs: Map<string, DiagnosisInput>, plans: Plan[], asOf: string) {
  const consumptions = buildPlanConsumptions(plans.filter(row => row.scene === '人群推广')
    .map(row => ({ id: row.id, scene: row.scene, plan: row.plan,
      spend: Number(row.spend_missing ?? 0) > 0 ? null : numberValue(row.spend) })))
  for (const [key, input] of inputs) {
    const bag = bagOf(input.plans)
    if (input.channel !== 'crowd' || (bag !== 1 && bag !== 2)) continue
    const dates = crowdBagOneDates(input.arrivalDate)
    if (!dates || asOf < dates.firstDiagnosis || asOf > dates.preheatEnd) continue
    const id = (JSON.parse(key) as [string, DiagnosisChannel])[0]
    const names = [...new Set(input.plans.filter(plan => bagOf([plan]) === bag))]
    input.consumptionGroups = names.flatMap(plan => {
      const group = consumptions.get(planConsumptionKey(id, '人群推广', plan))
      return group ? [group] : []
    })
    if (names.length !== 1) {
      input.consumptionPendingReason = `商品属于多个人群${bag === 1 ? '测款' : '新品放量'}计划组，组间消耗判断合并规则待确认`
      continue
    }
    const group = input.consumptionGroups[0]
    input.consumptionDifference = group?.difference ?? null
    input.consumptionMissingReason = group?.reason ?? '缺少当前人群计划组的近7天商品花费记录'
  }
}

async function attachCrowdEarlySalesMetrics(connection: PoolConnection, inputs: Map<string, DiagnosisInput>, asOf: string) {
  const selling = [...inputs].filter(([, input]) => {
    const bag = bagOf(input.plans)
    if (input.channel !== 'crowd' || (bag !== 1 && bag !== 2)) return false
    const dates = crowdBagOneDates(input.arrivalDate)
    return dates !== null && asOf >= dates.launchDate && asOf <= dates.lastDiagnosis
  })
  if (!selling.length) return
  const ids = selling.map(([key]) => (JSON.parse(key) as [string, DiagnosisChannel])[0])
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT p.\`商品ID\` AS id, p.\`计划名字\` AS plan,
    SUM(p.\`花费\`) AS spend, SUM(p.\`直接成交金额\`) AS direct_revenue
    FROM ${arrivalMetadataSql} JOIN \`推广数据\` p ON p.\`商品ID\` = m.\`商品ID\`
    WHERE p.\`商品ID\` IN (?) AND p.\`场景名字\` = '人群推广'
      AND p.\`日期\` BETWEEN DATE_ADD(m.\`上新日期\`, INTERVAL 1 DAY) AND ?
    GROUP BY p.\`商品ID\`, p.\`计划名字\`, CAST(p.\`计划名字\` AS BINARY)`, [inputArrivalMetadata(selling), ids, asOf])
  const [sales] = await connection.query<RowDataPacket[]>(`SELECT o.\`商品ID\` AS id, SUM(o.\`支付金额\`) AS revenue
    FROM ${arrivalMetadataSql} JOIN \`参谋数据\` o ON o.\`商品ID\` = m.\`商品ID\`
    WHERE o.\`商品ID\` IN (?) AND o.\`统计日期\` BETWEEN DATE_ADD(m.\`上新日期\`, INTERVAL 1 DAY) AND ?
    GROUP BY o.\`商品ID\``, [inputArrivalMetadata(selling), ids, asOf])
  const salesById = new Map(sales.map(row => [String(row.id), numberValue(row.revenue)]))
  const byId = new Map<string, RowDataPacket[]>()
  for (const row of rows) {
    const group = byId.get(String(row.id)) ?? []
    group.push(row); byId.set(String(row.id), group)
  }
  for (const [key, input] of selling) {
    const id = (JSON.parse(key) as [string, DiagnosisChannel])[0]
    const names = new Set(input.plans.filter(plan => bagOf([plan]) === bagOf(input.plans)))
    const selected = (byId.get(id) ?? []).filter(row => names.has(String(row.plan)))
    input.sales = salesById.get(id) ?? null
    input.spend = sum(selected.map(row => numberValue(row.spend)))
    input.directRevenue = sum(selected.map(row => numberValue(row.direct_revenue)))
  }
}

async function attachKeywordBagTwoMetrics(connection: PoolConnection, inputs: Map<string, DiagnosisInput>, asOf: string) {
  const selling = [...inputs].filter(([, input]) => {
    if (input.channel !== 'keyword' || bagOf(input.plans) !== 2) return false
    const dates = crowdBagOneDates(input.arrivalDate)
    return dates !== null && asOf >= dates.launchDate && asOf <= shiftDate(dates.launchDate, ruleValue('keywordSaleDays') - 1)
  })
  if (!selling.length) return
  const ids = selling.map(([key]) => (JSON.parse(key) as [string, DiagnosisChannel])[0])
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT p.\`商品ID\` AS id, p.\`计划名字\` AS plan,
    CAST(MIN(p.\`日期\`) AS CHAR) AS first_date,
    SUM(CASE WHEN p.\`日期\` >= DATE_ADD(m.\`上新日期\`, INTERVAL 1 DAY) THEN p.\`花费\` END) AS spend,
    SUM(CASE WHEN p.\`日期\` >= DATE_ADD(m.\`上新日期\`, INTERVAL 1 DAY) THEN p.\`直接成交金额\` END) AS direct_revenue,
    SUM(CASE WHEN p.\`日期\` >= DATE_ADD(m.\`上新日期\`, INTERVAL 1 DAY) AND p.\`花费\` IS NULL THEN 1 ELSE 0 END) AS spend_missing,
    SUM(CASE WHEN p.\`日期\` >= DATE_ADD(m.\`上新日期\`, INTERVAL 1 DAY) AND p.\`直接成交金额\` IS NULL THEN 1 ELSE 0 END) AS revenue_missing
    FROM ${arrivalMetadataSql} JOIN \`推广数据\` p ON p.\`商品ID\` = m.\`商品ID\`
    WHERE p.\`商品ID\` IN (?) AND p.\`场景名字\` = '关键词推广' AND p.\`日期\` <= ?
    GROUP BY p.\`商品ID\`, p.\`计划名字\`, CAST(p.\`计划名字\` AS BINARY)`, [inputArrivalMetadata(selling), ids, asOf])
  const byId = new Map<string, RowDataPacket[]>()
  for (const row of rows) {
    const group = byId.get(String(row.id)) ?? []
    group.push(row); byId.set(String(row.id), group)
  }
  for (const [key, input] of selling) {
    const id = (JSON.parse(key) as [string, DiagnosisChannel])[0]
    const names = new Set(input.plans.filter(plan => bagOf([plan]) === 2))
    const selected = (byId.get(id) ?? []).filter(row => names.has(String(row.plan)))
    input.keywordDataStart = selected.map(row => String(row.first_date)).sort()[0] ?? null
    input.spend = selected.some(row => Number(row.spend_missing) > 0) ? null : sum(selected.map(row => numberValue(row.spend)))
    input.directRevenue = selected.some(row => Number(row.revenue_missing) > 0) ? null : sum(selected.map(row => numberValue(row.direct_revenue)))
  }
}

async function attachTimedPlanMetrics(connection: PoolConnection, inputs: Map<string, DiagnosisInput>, previousSales: Map<string, number | null>, asOf: string) {
  const main = [...inputs].filter(([, input]) => [2, 3, 4, 5].includes(bagOf(input.plans) ?? 0))
  if (!main.length) return
  const ids = [...new Set(main.map(([key]) => (JSON.parse(key) as [string, DiagnosisChannel])[0]))]
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT \`商品ID\` AS id, \`场景名字\` AS scene, \`计划名字\` AS plan,
    CAST(MIN(\`日期\`) AS CHAR) AS first_date FROM \`推广数据\`
    WHERE \`商品ID\` IN (?) AND \`场景名字\` IN ('人群推广', '关键词推广') AND \`日期\` <= ?
    GROUP BY \`商品ID\`, \`场景名字\`, CAST(\`场景名字\` AS BINARY), \`计划名字\`, CAST(\`计划名字\` AS BINARY)`, [ids, asOf])
  const firstDates = new Map(rows.map(row => [JSON.stringify([String(row.id), row.scene, row.plan]), String(row.first_date)]))
  for (const [key, input] of main) {
    const id = (JSON.parse(key) as [string, DiagnosisChannel])[0]
    const scene = input.channel === 'crowd' ? '人群推广' : '关键词推广'
    const bag = bagOf(input.plans)
    input.planDataStart = input.plans.filter(plan => bagOf([plan]) === bag)
      .flatMap(plan => { const date = firstDates.get(JSON.stringify([id, scene, plan])); return date ? [date] : [] }).sort()[0] ?? null
    if (bag === 3 || bag === 5) {
      input.previousSales = previousSales.get(id) ?? null
      const salesRatio = divide(input.sales, input.previousSales)
      input.growthRate = salesRatio === null ? null : salesRatio - 1
    }
  }
}

async function loadPreheatRankings(connection: PoolConnection, products: Product[], inputs: Map<string, DiagnosisInput>, asOf: string) {
  const dates = [...new Set([...inputs.values()].filter(input => {
    const bag = bagOf(input.plans)
    if (input.channel !== 'crowd' || (bag !== 1 && bag !== 2)) return false
    const window = crowdBagOneDates(input.arrivalDate)
    return window !== null && asOf >= window.firstDiagnosis && asOf <= window.preheatEnd
  }).map(input => input.arrivalDate!))]
  if (!dates.length) return new Map<string, { rank: number | null, ratio: number | null, carts: number | null }>()
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT m.\`商品ID\` AS id, SUM(o.\`商品加购件数\`) AS carts
    FROM ${arrivalMetadataSql} LEFT JOIN \`参谋数据\` o ON o.\`商品ID\` = m.\`商品ID\`
      AND o.\`统计日期\` BETWEEN DATE_SUB(m.\`上新日期\`, INTERVAL ${ruleValue('preheatDays')} DAY) AND LEAST(m.\`上新日期\`, ?)
    WHERE m.\`上新日期\` IN (?) GROUP BY m.\`商品ID\``, [JSON.stringify(products.filter(product => product.arrivalDate && dates.includes(product.arrivalDate)).map(product => ({ id: product.id, date: product.arrivalDate }))), asOf, dates])
  const byId = new Map(rows.map(row => [String(row.id), numberValue(row.carts)]))
  const rankings = rankPreheatProducts(products.filter(product => product.arrivalDate !== null && dates.includes(product.arrivalDate))
    .map(product => ({ id: product.id, arrivalDate: product.arrivalDate, carts: byId.get(product.id) ?? null })))
  return new Map([...rankings].map(([id, ranking]) => [id, { ...ranking, carts: byId.get(id) ?? null }]))
}

export function addGroupDiagnoses(states: Map<string, DiagnosisState>, rows: Plan[], asOf: string, fresh?: Set<string>) {
  const groups = new Map<string, Plan[]>()
  for (const row of rows) {
    if (bagOf([row.plan]) !== 4 || !['人群推广', '关键词推广'].includes(row.scene)) continue
    const key = JSON.stringify([row.scene, row.plan])
    const group = groups.get(key) ?? []
    group.push(row); groups.set(key, group)
  }
  for (const group of groups.values()) {
    const channel = group[0]!.scene === '人群推广' ? 'crowd' : 'keyword'
    const participants = group.filter((row) => row.active).map((row) => ({ row, state: states.get(keyOf(row.id, channel)) }))
    const remaining = participants.filter(({ state }) => state?.decision.targetBag == null)
    let reason: string | null = null
    if (!remaining.length) reason = '剔除升袋商品后无剩余组内商品'
    if (remaining.some(({ state }) => !state || state.actualBag !== 4 || state.decision.status !== 'completed' || !state.decision.action)) reason ??= '组内有商品未完成有效单品诊断'
    const total = sum(remaining.map(({ row }) => numberValue(row.spend)))
    if (total === null || total <= 0 || remaining.some(({ row }) => Number(row.spend_missing ?? 0) > 0 || numberValue(row.spend) === null || Number(row.spend) < 0)) reason ??= '缺少组计划有效花费'
    const spend = (action: string) => remaining.filter(({ state }) => state?.decision.action === action).reduce((value, { row }) => value + (numberValue(row.spend) ?? 0), 0)
    const count = (action: string) => remaining.filter(({ state }) => state?.decision.action === action).length
    const action = reason ? null : groupAction(spend(diagnosisActions.stop) / total!, spend(diagnosisActions.decrease) / total!, spend(diagnosisActions.increase) / total!)
    const metrics = action ? { productCount: remaining.length, totalSpend: total!, stopCount: count(diagnosisActions.stop),
      decreaseCount: count(diagnosisActions.decrease), increaseCount: count(diagnosisActions.increase),
      stopShare: spend(diagnosisActions.stop) / total!, decreaseShare: spend(diagnosisActions.decrease) / total!,
      increaseShare: spend(diagnosisActions.increase) / total!, maintainCount: count(diagnosisActions.maintain),
      maintainShare: spend(diagnosisActions.maintain) / total! } : undefined
    const percent = (value: number) => `${Number((value * 100).toFixed(2))}%`
    let report: string | null = null
    if (action && metrics) {
      const label = action === diagnosisActions.decrease ? '停止推广或下调预算' : action
      const count = action === diagnosisActions.stop ? metrics.stopCount : action === diagnosisActions.decrease ? metrics.stopCount + metrics.decreaseCount
        : action === diagnosisActions.maintain ? metrics.maintainCount : metrics.increaseCount
      const share = action === diagnosisActions.stop ? metrics.stopShare : action === diagnosisActions.decrease ? metrics.stopShare + metrics.decreaseShare
        : action === diagnosisActions.maintain ? metrics.maintainShare : metrics.increaseShare
      report = `群组近7日需要${label}的单品共${count}个，占比群组消耗达到${percent(share)}，建议群组计划${action}`
    }
    for (const { row, state } of participants) {
      if (!state || state.actualBag !== 4 || state.decision.status !== 'completed' || state.metrics.seasonallyPromotable === false
        || state.diagnosedOn !== asOf || (fresh && !fresh.has(keyOf(row.id, channel)))) continue
      state.groups.push({ plan: group[0]!.plan, action, reason, ...(metrics ? { metrics } : {}) })
      if (report && state.decision.message) state.decision.message += `\n${report}`
    }
  }
}

async function calculateJob(connection: PoolConnection, job: DiagnosisJob) {
  const settings = await readPromotionSettings(connection, job.rule_version ?? undefined)
  return withPromotionRules(settings.rules, () => calculateConfiguredJob(connection, job))
}

async function calculateConfiguredJob(connection: PoolConnection, job: DiagnosisJob) {
  await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
  await connection.beginTransaction()
  try {
    const currentJobs = await readDiagnosisJobs(connection)
    const current = currentJobs.find(item => item.id === job.id)
    if (!current || current.status === 'invalidated') { await connection.rollback(); return false }
    const asOf = job.statistics_date
    const { rows, promotions } = await loadTaobaoDiagnosisRows(connection, asOf)
    const operations = await readOperationsSettings(connection)
    const products = buildTaobaoProducts(rows, promotions, asOf, operations.rules)
    const previous = job.reset_previous ? new Map<string, DiagnosisState>() : await readDiagnosisStates(connection)
    const [summaryPlans] = await connection.query<RowDataPacket[]>('SELECT `商品ID`, `人群计划` FROM `诊断数据`')
    const savedCrowdPlans = new Map(summaryPlans.map(row => [String(row['商品ID']), row['人群计划'] as string | null]))
    const [plans] = await connection.query<Plan[]>(`SELECT p.\`商品ID\` AS id, p.\`场景名字\` AS scene, p.\`计划名字\` AS plan,
      SUM(p.\`花费\`) AS spend, SUM(p.\`直接成交金额\`) AS direct_revenue,
      COUNT(*) - COUNT(p.\`花费\`) AS spend_missing,
      COUNT(*) - COUNT(p.\`直接成交金额\`) AS direct_revenue_missing,
      SUM(p.\`加购成本\`) AS cart_cost,
      SUM(p.\`直接购物车数\`) AS direct_carts, SUM(p.\`总购物车数\`) AS carts,
      SUM(CASE WHEN p.\`日期\` >= DATE_SUB(i.\`上新日期\`, INTERVAL ${ruleValue('preheatDays')} DAY) THEN p.\`花费\` END) AS cost_spend,
      SUM(CASE WHEN p.\`日期\` >= DATE_SUB(i.\`上新日期\`, INTERVAL ${ruleValue('preheatDays')} DAY) THEN p.\`直接购物车数\` END) AS cost_direct_carts,
      MAX(p.\`日期\` = ?) AS active
      FROM \`推广数据\` p LEFT JOIN \`运营商品信息\` i ON p.\`商品ID\` = i.\`商品ID\`
      WHERE p.\`日期\` BETWEEN ? AND ? AND p.\`场景名字\` IN ('人群推广', '关键词推广')
      GROUP BY p.\`商品ID\`, p.\`场景名字\`, CAST(p.\`场景名字\` AS BINARY),
        p.\`计划名字\`, CAST(p.\`计划名字\` AS BINARY)`, [asOf, shiftDate(asOf, -6), asOf])
    const byId = new Map<string, Plan[]>()
    for (const plan of plans) { const rows = byId.get(plan.id) ?? []; rows.push(plan); byId.set(plan.id, rows) }
    const inputs = new Map<string, DiagnosisInput>()
    for (const product of products) {
      for (const channel of channels) {
        const savedPlan = job.mode === 'replay' ? previous.get(keyOf(product.id, 'crowd'))?.plans.join('\n') : savedCrowdPlans.get(product.id)
        inputs.set(keyOf(product.id, channel), makeInput(product, channel, asOf, byId.get(product.id) ?? [], savedPlan))
      }
      const crowd = inputs.get(keyOf(product.id, 'crowd'))!, keyword = inputs.get(keyOf(product.id, 'keyword'))!
      crowd.otherActualBag = bagOf(keyword.plans)
      keyword.otherActualBag = bagOf(crowd.plans)
    }
    attachCrowdEarlyBagConsumption(inputs, plans, asOf)
    await attachCrowdEarlySalesMetrics(connection, inputs, asOf)
    await attachKeywordBagTwoMetrics(connection, inputs, asOf)
    await attachTimedPlanMetrics(connection, inputs, new Map(rows.map(row => [String(row.id), numberValue(row.previous7_revenue)])), asOf)
    const rankings = await loadPreheatRankings(connection, products, inputs, asOf)
    const states = new Map<string, DiagnosisState>()
    const fresh = new Set<string>()
    for (const product of products) {
      for (const channel of channels) {
        const key = keyOf(product.id, channel)
        const input = inputs.get(key)!
        if (channel === 'crowd' && [1, 2].includes(bagOf(input.plans) ?? 0)) {
          const ranking = rankings.get(product.id)
          input.preheatCarts = ranking?.carts ?? null
          input.preheatRank = ranking?.rank ?? null
          input.preheatRankRatio = ranking?.ratio ?? null
        }
        const old = previous.get(key)
        const state = diagnoseOnImport(input, old, job.mode === 'regenerate')
        if (state.diagnosedOn === asOf && (job.mode === 'regenerate' || !old || old.diagnosedOn !== asOf || old.nextDueOn !== state.nextDueOn)) fresh.add(key)
        states.set(key, state)
      }
    }
    addGroupDiagnoses(states, plans, asOf, fresh)
    // The daily job records every checked date. During a replay, defer unchanged observation-only
    // writes until its last date so thousands of large historical rows are not touched every day.
    const updateObservations = job.mode !== 'replay' || !currentJobs.some(item => item.mode === 'replay'
      && item.replay_id === job.replay_id && item.statistics_date > asOf)
    await writeSummaryResults(connection, states, previous, Boolean(job.reset_previous), updateObservations)
    const summary: Record<string, number> = {}
    for (const state of states.values()) summary[state.decision.status] = (summary[state.decision.status] ?? 0) + 1
    const diagnosedProducts = [...new Set([...states].filter(([key, state]) => fresh.has(key)
      && state.decision.status === 'completed' && state.diagnosedOn === asOf).map(([key]) => (JSON.parse(key) as [string, DiagnosisChannel])[0]))]
    await updateDiagnosisJob(connection, job.id, { status: 'completed', summary, error_message: null }, true,
      job.mode === 'replay' ? diagnosedProducts : undefined)
    await connection.commit()
    return true
  } catch (error) { await connection.rollback(); throw error }
}

export async function regenerateDiagnoses(beforeRun: (connection: PoolConnection) => Promise<void>) {
  const connection = await database.getConnection()
  let locked = false
  let jobId: string | undefined
  try {
    locked = await acquireDiagnosisLock(connection)
    if (!locked) throw new Error('诊断或运营导入正在运行，请稍后重新生成')
    const jobs = await readDiagnosisJobs(connection)
    if (jobs.some(job => ['pending', 'running', 'failed'].includes(job.status) && job.attempts < 3)) {
      throw new Error('存在尚未完成的诊断任务，请先完成后重新生成')
    }
    await beforeRun(connection)
    const created = await appendDiagnosisJob(connection, undefined, 'regenerate')
    if (!created) throw new Error('没有运营统计数据，无法重新生成')
    jobId = created.id
    await updateDiagnosisJob(connection, jobId, { status: 'running', attempts: 1 })
    const job = (await readDiagnosisJobs(connection)).find(item => item.id === jobId)!
    if (!await calculateJob(connection, job)) throw new Error('诊断任务已失效，未替换结果')
    notifyTaobaoSourceChanged()
    return { id: job.id, statisticsDate: job.statistics_date }
  } catch (error) {
    if (jobId) await updateDiagnosisJob(connection, jobId, { status: 'failed',
      error_message: (error instanceof Error ? error.message : 'Unknown diagnosis error').slice(0, 1000) })
    throw error
  } finally {
    if (locked) await releaseDiagnosisLock(connection).catch(() => {})
    connection.release()
  }
}

export async function runPendingDiagnoses(options: { yieldToUploads?: boolean, shouldStop?: () => boolean, maxJobs?: number } = {}) {
  const shouldYield = () => options.shouldStop?.() || shouldDeferOperationsDiagnosis(options.yieldToUploads)
  if (shouldYield()) return
  const connection = await database.getConnection()
  let changed = false
  let completed = 0
  try {
    for (;;) {
      if (shouldYield()) return
      const locked = await acquireDiagnosisLock(connection, 0)
      if (!locked) return
      try {
        if (shouldYield()) return
        const jobs = await readDiagnosisJobs(connection)
        setDiagnosisReplayPending(jobs.some(item => item.mode === 'replay' && ['pending', 'running', 'failed'].includes(item.status)))
        const first = jobs.find(item => ['pending', 'running', 'failed'].includes(item.status))
        const job = first?.mode === 'replay' ? jobs.find(item => item.mode === 'import'
          && item.statistics_date === first.statistics_date && ['pending', 'running', 'failed'].includes(item.status)) ?? first : first
        if (!job || job.attempts >= 3) return
        const coveringReplay = job.mode === 'import' ? jobs.find(item => item.mode === 'replay'
          && ['pending', 'running', 'failed'].includes(item.status) && item.statistics_date === job.statistics_date) : undefined
        if (coveringReplay) {
          await updateDiagnosisJob(connection, job.id, { status: 'superseded', superseded_by: coveringReplay.replay_id,
            error_message: '该日期将由进行中的历史补诊断读取最新数据' })
          continue
        }
        // A backdated or corrected import invalidates the future state used by interval checks.
        // Replay the full timeline once, coalescing all pending imports into the same run.
        if (job.mode === 'import' && jobs.some(item => item.status === 'completed' && item.statistics_date >= job.statistics_date)) {
          await connection.beginTransaction()
          try { await prepareDiagnosisReplay(connection, true); await connection.commit() }
          catch (error) { await connection.rollback(); throw error }
          continue
        }
        await updateDiagnosisJob(connection, job.id, { status: 'running', attempts: job.attempts + 1 })
        try {
          if (await calculateJob(connection, job)) { changed = true; completed++ }
        } catch (error) {
          await updateDiagnosisJob(connection, job.id, { status: 'failed', error_message: (error instanceof Error ? error.message : 'Unknown diagnosis error').slice(0, 1000) })
          throw error
        }
      } finally { await releaseDiagnosisLock(connection).catch(() => {}) }
      // Let uploads already waiting for the lock proceed before another job starts.
      await new Promise<void>(resolve => setImmediate(resolve))
      if (options.maxJobs !== undefined && completed >= options.maxJobs) return
    }
  } finally { connection.release(); if (changed) notifyTaobaoSourceChanged() }
}

export function startTaobaoDiagnoses() {
  let pending: Promise<void> | undefined
  let uploadTimer: ReturnType<typeof setTimeout> | undefined
  let dirty = false, stopped = false
  function kick() {
    if (stopped) return
    dirty = true
    pending ??= Promise.resolve().then(async () => {
      while (dirty && !stopped) {
        dirty = false
        await runPendingDiagnoses({ yieldToUploads: true, shouldStop: () => stopped }).catch((error: unknown) => console.error('Taobao diagnosis:', error instanceof Error ? error.message : 'Unknown error'))
      }
    }).finally(() => { pending = undefined; if (dirty && !stopped) kick() })
  }
  const unsubscribe = onOperationsImported(() => {
    clearTimeout(uploadTimer)
    uploadTimer = setTimeout(kick, 1000)
    uploadTimer.unref()
  })
  // Only durable jobs created by successful imports are resumed. Startup itself creates no diagnosis.
  const timer = setInterval(kick, 10_000)
  timer.unref()
  kick()
  return async () => { stopped = true; unsubscribe(); clearTimeout(uploadTimer); clearInterval(timer); await pending }
}
