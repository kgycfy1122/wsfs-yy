import { readFileSync } from 'node:fs'
import { computed, reactive, ref, shallowRef, toRefs } from 'vue'
import ts from 'typescript'
import type { TaobaoGalleryProduct } from '../../src/api/taobao'
import * as gallery from '../../src/utils/taobao-gallery'
import * as metrics from '../../src/utils/taobao-metrics'
import * as filters from '../../src/utils/taobao-filters'
import * as plans from '../../src/utils/taobao-promotion-plans'
import * as category from '../../src/utils/taobao-categories'
import * as diagnosis from '../../src/utils/taobao-diagnosis-date'

// Exercise the component's actual computed values and event handlers, rather than
// duplicating its aggregation formulas in the test.
export const dashboardSource = readFileSync(new URL('../../src/views/TaobaoDashboardView.vue', import.meta.url), 'utf8')
const start = dashboardSource.indexOf('const periodOptions:')
const end = dashboardSource.indexOf('function editDimensionFilters()')
if (start < 0 || end <= start) throw new Error('Dashboard calculation block not found')
const body = ts.transpileModule(dashboardSource.slice(start, end), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText
const names = ['overviewProducts', 'overviewDimensionProducts', 'filteredProducts', 'summaryMetrics',
  'categoryChartPoints', 'arrivalChartPoints', 'seasonChartPoints', 'promotionPlanPoints',
  'promotionSeasonPoints', 'salesPeriodsActive', 'awaitingLaunchDate', 'sellingCount', 'galleryBaseProducts',
  'bagAdjustmentCounts', 'cooperationCounts', 'salesDimensionFilterCount', 'dimensionDraft']

export function dashboardCalculations(products: TaobaoGalleryProduct[], patch: Partial<gallery.TaobaoGalleryState> = {}) {
  const state = reactive({ ...gallery.createTaobaoGalleryState(), ...patch })
  const env = {
    computed, ...toRefs(state), ...gallery, ...metrics, ...filters, ...plans, ...category, ...diagnosis,
    products: shallowRef(products), pageSize: ref(12), chartPage: ref(0), totalCount: ref(products.length),
    linkedCount: ref(products.length), refreshedAt: ref(null), galleryState: state,
    dimensionDraft: reactive(filters.emptyDimensionFilters()), yesterdayDiagnosis: ref('2026-12-06'),
    hiddenDisplayCategories: gallery.hiddenTaobaoCategories,
  }
  const result = new Function(...Object.keys(env), body + '\nreturn {' + names.join(',')
    + ',selectPlan,switchGalleryTab,switchView,selectArrival};')(...Object.values(env))
  return { state, result }
}
