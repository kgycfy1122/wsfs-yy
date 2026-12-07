import { apiRequest } from './client'
import type { TaobaoGalleryState } from '../utils/taobao-gallery'

export interface FilterTemplate { id: string; name: string; state: TaobaoGalleryState }
interface TemplatesResponse { templates: FilterTemplate[] }
const path = 'me/taobao-filter-templates'
export const getFilterTemplates = () => apiRequest<TemplatesResponse>(path)
export const saveFilterTemplate = (template: FilterTemplate, migrate = false) => apiRequest<TemplatesResponse>(path, {
  method: 'POST', body: JSON.stringify({ template, migrate }),
})
export const removeFilterTemplate = (id: string) => apiRequest<TemplatesResponse>(`${path}/${encodeURIComponent(id)}`, { method: 'DELETE' })
