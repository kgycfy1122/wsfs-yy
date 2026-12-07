import { onScopeDispose, reactive, ref, watch } from 'vue'
import type { saveInventoryOrderEntry, InventoryDetails, InventoryOrderEntry, InventoryOrderField } from '../api/inventory'

type Row = InventoryDetails['rows'][number]
interface Cell { text: string; originalText: string; previous: string | number | null; saving: boolean; error: string; token?: string }
export const isInventoryOrderField = (field: string): field is InventoryOrderField => ['minimumOrder', 'orderQuantity', 'remark'].includes(field)

export function useInventoryOrderEdits(user: () => string | undefined, canEdit: () => boolean,
  saved: (entry: InventoryOrderEntry) => void, persist: typeof saveInventoryOrderEntry) {
  const cells = reactive(new Map<string, Cell>()), notice = ref('')
  let generation = 0, disposed = false, timer: ReturnType<typeof setTimeout> | undefined
  const key = (row: Row, field: InventoryOrderField) => JSON.stringify([row.styleCode, field])
  const value = (row: Row, field: InventoryOrderField) => row[field] === null || row[field] === undefined ? null
    : field === 'orderQuantity' ? Number(row[field]) : String(row[field])
  const state = (row: Row, field: InventoryOrderField) => {
    const cell = cells.get(key(row, field))
    if (cell && !cell.saving && cell.text === cell.originalText && cell.token !== row.orderEntryToken) { cells.delete(key(row, field)); return undefined }
    return cell
  }
  function ensure(row: Row, field: InventoryOrderField) {
    const id = key(row, field)
    state(row, field)
    if (!cells.has(id)) {
      const previous = field === 'orderQuantity' && 'orderManualQuantity' in row ? row.orderManualQuantity === null ? null : Number(row.orderManualQuantity) : value(row, field)
      const text = String(value(row, field) ?? '')
      cells.set(id, { previous, text, originalText: text, token: typeof row.orderEntryToken === 'string' ? row.orderEntryToken : undefined, saving: false, error: '' })
    }
    return cells.get(id)!
  }
  function change(row: Row, field: InventoryOrderField, text: string) {
    if (!canEdit()) return
    const cell = ensure(row, field)
    if (!cell.saving) { cell.text = text; cell.error = '' }
  }
  async function save(row: Row, field: InventoryOrderField) {
    const cell = state(row, field)
    if (!canEdit() || !cell || cell.saving) return
    const text = cell.text.trim()
    if (field === 'orderQuantity' && text && (!/^\d+$/.test(text) || Number(text) > 999999999)) {
      cell.error = '请输入0至999999999的整数'; return
    }
    if (field === 'remark' && text.length > 2000) { cell.error = '备注最多2000个字符'; return }
    if (field === 'minimumOrder' && text.length > 255) { cell.error = '起订量最多255个字符'; return }
    const next = text === '' ? null : field === 'orderQuantity' ? Number(text) : text
    if (text === cell.originalText) return
    const requestGeneration = generation
    cell.saving = true; cell.error = ''
    try {
      const entry = await persist({ styleCode: String(row.styleCode), field, value: next, previous: cell.previous, ...(cell.token ? { token: cell.token } : {}) })
      if (disposed || generation !== requestGeneration) return
      cell.previous = entry.value; cell.text = String(entry.value ?? ''); cell.originalText = cell.text
      saved(entry)
      notice.value = '保存成功'; clearTimeout(timer)
      timer = setTimeout(() => { notice.value = '' }, 2200)
    } catch (error) {
      if (!disposed && generation === requestGeneration) cell.error = error instanceof Error ? error.message : '保存失败 请重试'
    } finally { cell.saving = false }
  }
  watch(user, () => { generation++; cells.clear(); notice.value = ''; clearTimeout(timer) })
  onScopeDispose(() => { disposed = true; generation++; clearTimeout(timer) })
  return { state, change, save, notice, cancel: (row: Row, field: InventoryOrderField) => { if (!state(row, field)?.saving) cells.delete(key(row, field)) },
    text: (row: Row, field: InventoryOrderField) => state(row, field)?.text ?? String(value(row, field) ?? '') }
}
