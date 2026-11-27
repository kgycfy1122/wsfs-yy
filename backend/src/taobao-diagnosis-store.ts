import { randomUUID } from 'node:crypto'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { onOperationsImported, notifyTaobaoSourceChanged } from './taobao-source-events.js'
import { database } from './db.js'
import { config } from './config.js'
import { buildTaobaoProducts, loadTaobaoRows, numberValue, shiftDate } from './taobao-data.js'
import { bagOf, diagnoseOnImport, groupAction, diagnosisActions, type DiagnosisChannel, type DiagnosisInput, type DiagnosisState } from './taobao-diagnosis-rules.js'

interface Job extends RowDataPacket { id: string, statistics_date: string, sequence_number: string }
interface Result extends RowDataPacket { product_id: string, channel: DiagnosisChannel, state: DiagnosisState | string }
interface Plan extends RowDataPacket { id: string, scene: string, plan: string, spend: unknown, direct_revenue: unknown, direct_carts: unknown, carts: unknown, active: number }
type Product = ReturnType<typeof buildTaobaoProducts>[number]
const channels: DiagnosisChannel[] = ['crowd', 'keyword']
const keyOf = (id: string, channel: DiagnosisChannel) => JSON.stringify([id, channel])
const asState = (value: DiagnosisState | string): DiagnosisState => typeof value === 'string' ? JSON.parse(value) as DiagnosisState : value
const quote = (name: string) => '`' + name + '`'
const summaryFields = ['关键词计划', '人群计划', '关键词钱袋', '人群钱袋', '关键词调整', '人群调整',
  '关键词诊断', '人群诊断', '关键词钱袋调整', '人群钱袋调整', '关键词诊断日', '人群诊断日']
const bagNames = { 1: '新品测款', 2: '新品放量', 3: '新品主推', 4: '常规动销', 5: '品类主推' }
const bagLabel = (bag: DiagnosisState['actualBag']) => bag === null ? null : `${bag}：${bagNames[bag]}`
const planList = (plans: string[]) => [...new Set(plans)].sort().map((plan, index) => `${index + 1}.${plan}`).join('\n') || null
const sum = (values: Array<number | null>) => {
  const present = values.filter((value): value is number => value !== null)
  return present.length ? present.reduce((total, value) => total + value, 0) : null
}

export async function enqueueOperationsDiagnosis(connection: PoolConnection, uploadId?: string) {
  const id = randomUUID()
  await connection.query(`INSERT INTO taobao_diagnosis_jobs (id, upload_id, statistics_date)
    SELECT ?, ?, MAX(\`统计日期\`) FROM \`运营主表\` HAVING MAX(\`统计日期\`) IS NOT NULL`, [id, uploadId ?? null])
}

export async function invalidateUploadDiagnoses(connection: PoolConnection, uploadId: string) {
  const [jobs] = await connection.query<RowDataPacket[]>('SELECT MIN(sequence_number) AS first_job FROM taobao_diagnosis_jobs WHERE upload_id = ?', [uploadId])
  if (jobs[0]?.first_job == null) return
  // Later snapshots inherit earlier state. They must not retain conclusions from reverted data.
  await connection.query("UPDATE taobao_diagnosis_jobs SET status = 'invalidated' WHERE sequence_number >= ? AND status <> 'invalidated'", [jobs[0].first_job])
  await writeSummaryResults(connection, await readDiagnosisStates(connection))
}

export async function readDiagnosisStates(connection: PoolConnection, beforeSequence?: string) {
  const [jobs] = await connection.query<RowDataPacket[]>(`SELECT id FROM taobao_diagnosis_jobs WHERE status = 'completed'
    ${beforeSequence ? 'AND sequence_number < ?' : ''} ORDER BY sequence_number DESC LIMIT 1`, beforeSequence ? [beforeSequence] : [])
  if (!jobs[0]) return new Map<string, DiagnosisState>()
  const [rows] = await connection.query<Result[]>('SELECT product_id, channel, state FROM taobao_diagnosis_results WHERE job_id = ?', [jobs[0].id])
  return new Map(rows.map((row) => [keyOf(row.product_id, row.channel), asState(row.state)]))
}

export async function attachDiagnosisResults(connection: PoolConnection, products: Product[]) {
  const states = await readDiagnosisStates(connection)
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT ${['商品ID', '合作等级', ...summaryFields.slice(0, 10)].map(quote).join(', ')},
    CAST(\`关键词诊断日\` AS CHAR) AS keyword_date, CAST(\`人群诊断日\` AS CHAR) AS crowd_date FROM \`运营汇总表\``)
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
      diagnosis: { crowd: crowd ?? null, keyword: keyword ?? null },
    })
  }
}

async function writeSummaryResults(connection: PoolConnection, states: Map<string, DiagnosisState>) {
  const byId = new Map<string, Partial<Record<DiagnosisChannel, DiagnosisState>>>()
  for (const [key, state] of states) {
    const [id, channel] = JSON.parse(key) as [string, DiagnosisChannel]
    const product = byId.get(id) ?? {}
    product[channel] = state; byId.set(id, product)
  }
  const values = [...byId].map(([id, { crowd, keyword }]) => {
    const message = (state?: DiagnosisState) => state?.decision.status === 'completed' ? state.decision.message : null
    return [id, planList(keyword?.plans ?? []), planList(crowd?.plans ?? []),
      bagLabel(keyword?.actualBag ?? null), bagLabel(crowd?.actualBag ?? null),
      keyword?.decision.action ?? null, crowd?.decision.action ?? null, message(keyword), message(crowd),
      bagLabel(keyword?.decision.targetBag ?? null), bagLabel(crowd?.decision.targetBag ?? null),
      keyword?.diagnosedOn ?? null, crowd?.diagnosedOn ?? null]
  })
  // Full replacement stays inside the job/undo transaction, including clearing invalidated results.
  await connection.query(`UPDATE \`运营汇总表\` SET ${summaryFields.map((field) => `${quote(field)} = NULL`).join(', ')}`)
  const columns = ['商品ID', ...summaryFields]
  for (let offset = 0; offset < values.length; offset += 200) {
    const batch = values.slice(offset, offset + 200)
    const select = columns.map((column) => `? AS ${quote(column)}`).join(', ')
    await connection.query(`UPDATE \`运营汇总表\` s JOIN (${batch.map(() => 'SELECT ' + select).join(' UNION ALL ')}) v
      ON v.\`商品ID\` = s.\`商品ID\` SET ${summaryFields.map((field) => `s.${quote(field)} = v.${quote(field)}`).join(', ')}`, batch.flat())
  }
}

function makeInput(product: Product, channel: DiagnosisChannel, asOf: string, rows: Plan[]): DiagnosisInput {
  const scene = channel === 'crowd' ? '人群推广' : '关键词推广'
  const channelRows = rows.filter((row) => row.scene === scene)
  const names = channelRows.filter((row) => row.active).map((row) => row.plan)
  const actualBag = bagOf(names)
  const selectedNames = new Set(names.filter((plan) => bagOf([plan]) === actualBag))
  const selected = channelRows.filter((row) => selectedNames.has(row.plan))
  return { channel, asOf, plans: names, category: product.category, season: product.season,
    arrivalDate: product.arrivalDate, sales: product.sales.d7.revenue, visitors: product.sales.d7.visitors,
    new7Sales: product.sales.new7.revenue,
    spend: sum(selected.map((row) => numberValue(row.spend))),
    directRevenue: sum(selected.map((row) => numberValue(row.direct_revenue))),
    directCarts: sum(selected.map((row) => numberValue(row.direct_carts))),
    carts: sum(selected.map((row) => numberValue(row.carts))) }
}

export function addGroupDiagnoses(states: Map<string, DiagnosisState>, rows: Plan[], asOf: string, fresh?: Set<string>) {
  const groups = new Map<string, Plan[]>()
  for (const row of rows) {
    if (bagOf([row.plan]) !== 4) continue
    const key = JSON.stringify([row.scene, row.plan])
    const group = groups.get(key) ?? []
    group.push(row); groups.set(key, group)
  }
  for (const group of groups.values()) {
    const channel = group[0]!.scene === '人群推广' ? 'crowd' : 'keyword'
    const participants = group.filter((row) => row.active).map((row) => ({ row, state: states.get(keyOf(row.id, channel)) }))
    let reason: string | null = null
    if (group.some((row) => !row.active && (numberValue(row.spend) ?? 0) > 0)) reason = '计划存在已退出商品的花费，组计划统计范围待确认'
    if (participants.some(({ state }) => state?.decision.targetBag != null)) reason = '排除升袋商品后的组计划消耗分母待确认'
    if (participants.some(({ state }) => !state || state.actualBag !== 4 || state.decision.status !== 'completed' || !state.decision.action)) reason ??= '组内有商品未完成有效单品诊断'
    const total = sum(participants.map(({ row }) => numberValue(row.spend)))
    if (total === null || total <= 0 || participants.some(({ row }) => numberValue(row.spend) === null)) reason ??= '缺少组计划有效花费'
    const spend = (action: string) => participants.filter(({ state }) => state?.decision.action === action).reduce((value, { row }) => value + (numberValue(row.spend) ?? 0), 0)
    const action = reason ? null : groupAction(spend(diagnosisActions.stop) / total!, spend(diagnosisActions.decrease) / total!, spend(diagnosisActions.increase) / total!)
    for (const { row, state } of participants) {
      if (!state || state.actualBag !== 4 || state.diagnosedOn !== asOf || (fresh && !fresh.has(keyOf(row.id, channel)))) continue
      state.groups.push({ plan: group[0]!.plan, action, reason })
      if (state.decision.message) state.decision.message += `\n计划“${group[0]!.plan}”：${action ? `建议群组${action}` : `暂未诊断，${reason}`}`
    }
  }
}

async function calculateJob(connection: PoolConnection, job: Job) {
  await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
  await connection.beginTransaction()
  try {
    const [current] = await connection.query<RowDataPacket[]>('SELECT status FROM taobao_diagnosis_jobs WHERE id = ? FOR UPDATE', [job.id])
    if (current[0]?.status === 'invalidated') { await connection.rollback(); return false }
    const asOf = job.statistics_date
    const { rows, promotions } = await loadTaobaoRows(connection, asOf)
    const products = buildTaobaoProducts(rows, promotions, asOf)
    const previous = await readDiagnosisStates(connection, job.sequence_number)
    const [plans] = await connection.query<Plan[]>(`SELECT \`商品ID\` AS id, \`场景名字\` AS scene, \`计划名字\` AS plan,
      SUM(\`花费\`) AS spend, SUM(\`直接成交金额\`) AS direct_revenue,
      SUM(\`直接购物车数\`) AS direct_carts, SUM(\`总购物车数\`) AS carts,
      MAX(\`日期\` = ?) AS active
      FROM \`推广表\` WHERE \`日期\` BETWEEN ? AND ? AND \`场景名字\` IN ('人群推广', '关键词推广')
      GROUP BY \`商品ID\`, \`场景名字\`, \`计划名字\``, [asOf, shiftDate(asOf, -6), asOf])
    const byId = new Map<string, Plan[]>()
    for (const plan of plans) { const rows = byId.get(plan.id) ?? []; rows.push(plan); byId.set(plan.id, rows) }
    const states = new Map<string, DiagnosisState>()
    const fresh = new Set<string>()
    for (const product of products) {
      for (const channel of channels) {
        const key = keyOf(product.id, channel)
        const input = makeInput(product, channel, asOf, byId.get(product.id) ?? [])
        const old = previous.get(key)
        if (!(old && old.actualBag === bagOf(input.plans) && old.nextDueOn && asOf < old.nextDueOn)) fresh.add(key)
        let state = diagnoseOnImport(input, old)
        if (!input.plans.length && (byId.get(product.id) ?? []).some((row) => row.active)) {
          state = { ...state, decision: { status: 'pending-rule', action: null, targetBag: null,
            reason: '另一渠道存在推广计划，无袋挖掘的渠道范围待确认', message: '暂未诊断：另一渠道存在推广计划，无袋挖掘的渠道范围待确认' }, nextDueOn: null }
        }
        states.set(key, state)
      }
    }
    addGroupDiagnoses(states, plans, asOf, fresh)
    const values = [...states].map(([key, state]) => {
      const [id, channel] = JSON.parse(key) as [string, DiagnosisChannel]
      return [job.id, id, channel, JSON.stringify(state)]
    })
    for (let offset = 0; offset < values.length; offset += 200) {
      await connection.query('INSERT INTO taobao_diagnosis_results (job_id, product_id, channel, state) VALUES ?', [values.slice(offset, offset + 200)])
    }
    await writeSummaryResults(connection, states)
    const summary: Record<string, number> = {}
    for (const state of states.values()) summary[state.decision.status] = (summary[state.decision.status] ?? 0) + 1
    await connection.query("UPDATE taobao_diagnosis_jobs SET status = 'completed', summary = ?, error_message = NULL WHERE id = ?", [JSON.stringify(summary), job.id])
    await connection.commit()
    return true
  } catch (error) { await connection.rollback(); throw error }
}

export async function runPendingDiagnoses() {
  const connection = await database.getConnection()
  const lock = `taobao-diagnosis:${config.database.name}`.slice(0, 64)
  let locked = false
  try {
    const [locks] = await connection.query<RowDataPacket[]>('SELECT GET_LOCK(?, 0) AS acquired', [lock])
    locked = Number(locks[0]?.acquired) === 1
    if (!locked) return
    for (;;) {
      const [jobs] = await connection.query<Job[]>(`SELECT id, CAST(statistics_date AS CHAR) AS statistics_date, CAST(sequence_number AS CHAR) AS sequence_number
        FROM taobao_diagnosis_jobs WHERE status IN ('pending', 'running', 'failed') AND attempts < 3 ORDER BY sequence_number LIMIT 1`)
      const job = jobs[0]
      if (!job) break
      await connection.query("UPDATE taobao_diagnosis_jobs SET status = 'running', attempts = attempts + 1 WHERE id = ? AND status <> 'invalidated'", [job.id])
      try {
        if (await calculateJob(connection, job)) notifyTaobaoSourceChanged()
      } catch (error) {
        await connection.query("UPDATE taobao_diagnosis_jobs SET status = 'failed', error_message = ? WHERE id = ? AND status <> 'invalidated'", [(error instanceof Error ? error.message : 'Unknown diagnosis error').slice(0, 1000), job.id])
        throw error
      }
    }
  } finally {
    if (locked) await connection.query('SELECT RELEASE_LOCK(?)', [lock]).catch(() => {})
    connection.release()
  }
}

export function startTaobaoDiagnoses() {
  let pending: Promise<void> | undefined
  let dirty = false, stopped = false
  function kick() {
    if (stopped) return
    dirty = true
    pending ??= Promise.resolve().then(async () => {
      while (dirty && !stopped) {
        dirty = false
        await runPendingDiagnoses().catch((error: unknown) => console.error('Taobao diagnosis:', error instanceof Error ? error.message : 'Unknown error'))
      }
    }).finally(() => { pending = undefined; if (dirty && !stopped) kick() })
  }
  const unsubscribe = onOperationsImported(kick)
  // Only durable jobs created by successful imports are resumed. Startup itself creates no diagnosis.
  const timer = setInterval(kick, 10_000)
  timer.unref()
  kick()
  return async () => { stopped = true; unsubscribe(); clearInterval(timer); await pending }
}
