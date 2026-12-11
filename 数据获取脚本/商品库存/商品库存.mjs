import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const exportDir = path.join(scriptDir, 'exports')
const profileDir = path.join(scriptDir, '.browser-profile')
const startUrl = 'https://www.erp321.com/epaas'
const allowedHost = 'www.erp321.com'
const loginWaitMs = 5 * 60_000
const downloadWaitMs = 10 * 60_000

function timestamp() {
  const now = new Date()
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(now)
  return parts.replace(/[-: ]/g, '')
}

async function clickText(page, label, options = {}) {
  const locator = page.getByText(label, { exact: true }).filter({ visible: true }).first()
  await locator.waitFor({ state: 'visible', timeout: options.timeout ?? 30_000 })
  await locator.click()
}

async function waitForFrameWithText(page, pattern, timeout, headless = false) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (headless && await hasLoginOrCaptcha(page)) throw new InteractiveLoginRequired('需要登录或完成安全验证。')
    for (const frame of page.frames()) {
      const match = frame.getByText(pattern).filter({ visible: true }).first()
      if (await match.isVisible().catch(() => false)) return frame
    }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  const frames = page.frames().map(frame => frame.url()).join('\n')
  throw new Error(`页面及内嵌框架中均未找到“${pattern}”。当前框架：\n${frames}`)
}

async function clickProductInventoryInPopup(page) {
  const heading = page.getByText('库存查看', { exact: true }).filter({ visible: true }).first()
  await heading.waitFor({ state: 'visible', timeout: 15_000 })
  const headingBox = await heading.boundingBox()
  if (!headingBox) throw new Error('未能定位弹出菜单中的“库存查看”分组。')

  const entries = page.getByText('商品库存', { exact: true }).filter({ visible: true })
  await entries.first().waitFor({ state: 'visible', timeout: 15_000 })
  for (let index = 0; index < await entries.count(); index++) {
    const entry = entries.nth(index)
    const box = await entry.boundingBox()
    if (box && box.x > headingBox.x && box.y >= headingBox.y && box.y < headingBox.y + 120) {
      await entry.click()
      return
    }
  }
  throw new Error('弹出菜单“库存查看”分组中没有找到“商品库存”入口。')
}

class InteractiveLoginRequired extends Error {}

async function hasLoginOrCaptcha(page) {
  const urls = page.frames().map(frame => frame.url())
  if (urls.some(url => /login|signin|auth|captcha|verify/i.test(url))) return true
  for (const frame of page.frames()) {
    const body = await frame.locator('body').innerText({ timeout: 1000 }).catch(() => '')
    if (/账号登录|密码登录|请先登录|请登录|重新登录|安全验证|滑动验证|拖动滑块/.test(body)) return true
    if (/验证码/.test(body) && /请输入|获取验证码|图形验证码|短信验证码/.test(body)) return true
  }
  return false
}

async function waitForLogin(page, headless) {
  try {
    await page.getByText('库存', { exact: true }).first().waitFor({ state: 'visible', timeout: 15_000 })
  } catch {
    if (headless) throw new InteractiveLoginRequired('需要登录或完成验证。')
    console.log('请在 Edge 窗口中完成聚水潭登录或安全验证；脚本会自动继续。')
    await page.getByText('库存', { exact: true }).first().waitFor({ state: 'visible', timeout: loginWaitMs })
  }
}

async function waitForDownload(page, headless) {
  const deadline = Date.now() + downloadWaitMs
  while (Date.now() < deadline) {
    const remaining = deadline - Date.now()
    try {
      return await page.waitForEvent('download', { timeout: Math.min(1000, remaining) })
    } catch {
      if (headless && await hasLoginOrCaptcha(page)) throw new InteractiveLoginRequired('导出时遇到登录或安全验证。')
    }
  }
  throw new Error('等待库存 Excel 下载超时。')
}

async function exportInventory(headless) {
  const context = await chromium.launchPersistentContext(profileDir, {
    channel: 'msedge',
    headless,
    chromiumSandbox: true,
    acceptDownloads: true,
    downloadsPath: exportDir,
    viewport: { width: 1600, height: 1000 },
  })
  let page
  try {
    page = context.pages()[0] ?? await context.newPage()
    await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    if (new URL(page.url()).hostname !== allowedHost) throw new Error('页面跳转到了未预期的网站：' + new URL(page.url()).hostname)
    await waitForLogin(page, headless)
    console.log('正在进入“库存 → 商品库存”…')
    await clickText(page, '库存')
    await clickProductInventoryInPopup(page)
    console.log('已选择“库存查看 → 商品库存”，等待列表筛选栏…')
    const inventoryFrame = await waitForFrameWithText(page, /搜\s*索/, 60_000, headless)
    const exportButton = inventoryFrame.getByText(/导\s*出/).filter({ visible: true }).first()
    await exportButton.waitFor({ state: 'visible', timeout: 30_000 })

    console.log('正在重置商品库存筛选…')
    const resetFrame = await waitForFrameWithText(page, /重\s*置/, 60_000, headless)
    await resetFrame.getByText(/重\s*置/).filter({ visible: true }).first().click()
    console.log('已点击“重置”，等待筛选结果刷新…')
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {})
    console.log('正在打开导出菜单…')
    await exportButton.click()
    const exportItem = inventoryFrame.getByText('导出库存', { exact: true }).filter({ visible: true }).first()
    await exportItem.waitFor({ state: 'visible', timeout: 30_000 })

    console.log('已启动库存导出，等待文件下载…')
    const downloadPromise = waitForDownload(page, headless)
    await exportItem.click()
    const download = await downloadPromise
    const suggested = path.basename(download.suggestedFilename() || '商品库存.xlsx')
    const ext = path.extname(suggested) || '.xlsx'
    const base = path.basename(suggested, path.extname(suggested)) || '商品库存'
    const destination = path.join(exportDir, base + '_' + timestamp() + ext)
    await download.saveAs(destination)
    const failure = await download.failure()
    if (failure) throw new Error('下载失败：' + failure)
    console.log('导出完成：' + destination)
    console.log('EXPORT_RESULT=' + destination)
  } catch (error) {
    if (headless && page && await hasLoginOrCaptcha(page)) {
      throw new InteractiveLoginRequired(error instanceof Error ? error.message : String(error))
    }
    throw error
  } finally {
    await context.close()
  }
}

async function main() {
  const headless = process.argv.includes('--headless')
  await mkdir(exportDir, { recursive: true })
  if (!headless) return exportInventory(false)
  try {
    await exportInventory(true)
  } catch (error) {
    if (!(error instanceof InteractiveLoginRequired)) throw error
    console.log('检测到聚水潭登录失效或安全验证，正在打开 Edge 窗口等待处理…')
    await exportInventory(false)
  }
}
main().catch((error) => {
  console.error(`商品库存导出失败：${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
