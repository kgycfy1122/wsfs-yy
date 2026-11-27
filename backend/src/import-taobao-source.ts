import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { RowDataPacket } from 'mysql2'
import { fileURLToPath } from 'node:url'
import { database } from './db.js'

type SourceTable = '商品名单' | '商品资料' | '商品报表' | '生意参谋'

interface CountRow extends RowDataPacket {
  total: number
}

interface TableMessage {
  kind: 'table'
  table: SourceTable
  columns: string[]
}

interface RowMessage {
  kind: 'row'
  values: Array<string | null>
}

const tableColumns: Record<SourceTable, ReadonlySet<string>> = {
  商品名单: new Set([
    '来源工作表', '来源行号', '款号', '商品ID', '上新期数', '淘宝类目', '设计师', '季节',
    '款号类目', '一口价', 'SPU运营状态', '编码备注', '图片', '指标', '硬要求', '维护规范',
    '款式编码', '待定列', '上新日期', 'SPU状态', '品牌',
  ]),
  商品资料: new Set([
    '来源行号', '商品编码', '款式编码', '图片', '颜色及规格', '颜色', '规格', '可售数',
    '订单占有数', '未来库存数', '采购在途数', '进货仓库存', '销退仓库存', '销退在途数',
    '运营云仓可用数', '可用数', '实际库存数', '库存可售天数', '库存同步', '3天销量',
    '7天销量', '15天销量', '30天销量', '60天销量', '30天退货量', '15天前45天实收率',
    '品牌', '商品名称', '分类', '虚拟分类',
  ]),
  商品报表: new Set([
    '来源行号', '日期', '场景ID', '场景名字', '计划ID', '计划名字', '主体ID', '主体类型',
    '主体名称', '花费', '平均点击花费', '加购成本', '投入产出比', '加购率', '总购物车数',
    '直接购物车数', '点击率', '点击量', '点击转化率', '总成交笔数', '直接成交笔数',
    '总成交金额', '成交新客占比', '成交新客数', '成交人数', '展现量', '直接成交金额',
  ]),
  生意参谋: new Set([
    '来源行号', '统计日期', '商品ID', '商品名称', '主商品ID', '商品类型', '货号', '商品状态',
    '商品标签', '商品访客数', '商品浏览量', '平均停留时长', '商品详情页跳出率', '商品收藏人数',
    '商品加购件数', '商品加购人数', '下单买家数', '下单件数', '下单金额', '下单转化率',
    '支付买家数', '支付件数', '支付金额', '商品支付转化率', '支付新买家数', '支付老买家数',
    '老买家支付金额', '聚划算支付金额', '访客平均价值', '成功退款金额', '竞争力评分',
    '年累计支付金额', '月累计支付金额', '月累计支付件数', '搜索引导支付转化率',
    '搜索引导访客数', '搜索引导支付买家数', '结构化详情引导转化率', '结构化详情引导成交占比',
  ]),
}

const sourceFiles = process.argv.slice(2).filter((argument) => argument !== '--replace')
if (!process.argv.includes('--replace') || sourceFiles.length !== 4) {
  throw new Error(
    'Usage: npm run import:taobao-source -- <商品名单.xlsx> <商品资料.xlsx> <商品报表.csv> <生意参谋.xls> --replace',
  )
}

const tableNames = Object.keys(tableColumns) as SourceTable[]
const batchSize = 250
const quoteIdentifier = (identifier: string) => String.fromCharCode(96) + identifier + String.fromCharCode(96)

async function rowCount(table: SourceTable): Promise<number> {
  const [rows] = await database.execute<CountRow[]>(
    'SELECT COUNT(*) AS total FROM ' + quoteIdentifier(table),
  )
  return Number(rows[0]?.total ?? 0)
}

async function insertBatch(table: SourceTable, columns: string[], rows: Array<Array<string | null>>) {
  if (rows.length === 0) return
  const quotedColumns = columns.map(quoteIdentifier).join(', ')
  await database.query(
    'INSERT INTO ' + quoteIdentifier(table) + ' (' + quotedColumns + ') VALUES ?',
    [rows],
  )
}

async function importSources() {
  for (const table of tableNames) {
    await database.execute('TRUNCATE TABLE ' + quoteIdentifier(table))
  }

  const exporter = fileURLToPath(new URL('../scripts/export_taobao_source_data.py', import.meta.url))
  const child = spawn(process.env.PYTHON?.trim() || 'python', [exporter, ...sourceFiles], {
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  })
  if (!child.stdout) throw new Error('无法启动源数据导出器。')

  const exitCode = new Promise<number>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code) => resolve(code ?? 1))
  })

  let activeTable: SourceTable | null = null
  let activeColumns: string[] = []
  let batch: Array<Array<string | null>> = []
  const imported = new Map<SourceTable, number>()
  const flush = async () => {
    if (!activeTable || batch.length === 0) return
    await insertBatch(activeTable, activeColumns, batch)
    imported.set(activeTable, (imported.get(activeTable) ?? 0) + batch.length)
    batch = []
  }

  try {
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    for await (const line of lines) {
      if (!line) continue
      const message = JSON.parse(line) as TableMessage | RowMessage
      if (message.kind === 'table') {
        await flush()
        if (!tableColumns[message.table]) throw new Error('不支持导入表：' + message.table)
        if (
          message.columns.length === 0 ||
          new Set(message.columns).size !== message.columns.length ||
          message.columns.some((column) => !tableColumns[message.table].has(column))
        ) {
          throw new Error('导入列与数据库表结构不一致：' + message.table)
        }
        activeTable = message.table
        activeColumns = message.columns
        batch = []
        console.log('开始导入：' + activeTable)
        continue
      }

      if (!activeTable || message.values.length !== activeColumns.length) {
        throw new Error('源数据列数与表结构不一致，导入已中止。')
      }
      batch.push(message.values)
      if (batch.length >= batchSize) await flush()
    }
    await flush()
    const code = await exitCode
    if (code !== 0) throw new Error('源数据导出器退出，代码 ' + code + '。')

    for (const table of tableNames) {
      const count = await rowCount(table)
      const streamedCount = imported.get(table) ?? 0
      if (count !== streamedCount) {
        throw new Error(table + ' 写入数校验失败：写入 ' + streamedCount + '，数据库 ' + count + '。')
      }
      console.log(table + ': ' + count.toLocaleString('zh-CN') + ' 行已导入并校验')
    }
  } catch (error) {
    child.kill()
    await exitCode.catch(() => 1)
    throw error
  }
}

try {
  await importSources()
} catch (error) {
  console.error('淘宝源数据导入失败:', error instanceof Error ? error.message : 'Unknown error')
  process.exitCode = 1
} finally {
  await database.end()
}
