import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canPromote } from '../dist/taobao-diagnosis-rules.js'

test('all category/month permissions match the user supplied category maintenance sheet', () => {
  const all = Array.from({ length: 12 }, (_, index) => index + 1)
  const reference = {
    毛衣: [1, 2, 10, 11, 12], 休闲裤: all, 半身裙: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    毛针织衫: [1, 2, 3, 8, 9, 10, 11, 12], 衬衫: [2, 3, 4, 5, 8, 9, 10, 11], T恤: all,
    牛仔裤: all, 马夹: [1, 2, 8, 9, 10, 11, 12], 连衣裙: all, 羽绒服: [1, 2, 10, 11, 12],
    '棉衣/棉服': [1, 2, 10, 11, 12], '卫衣/绒衫': [1, 2, 8, 9, 10, 11, 12],
    短外套: [1, 2, 3, 4, 8, 9, 10, 11, 12], 时尚套装: all, 背心吊带: [4, 5, 6, 7, 8],
    毛呢外套: [1, 2, 11, 12], '蕾丝衫/雪纺衫': [4, 5, 6, 7, 8], 风衣: [2, 3, 4, 8, 9, 10, 11],
    西装: [2, 3, 4, 8, 9, 10, 11], 短裤: [4, 5, 6, 7, 8], 休闲运动套装: all,
    皮衣: [1, 2, 3, 8, 9, 10, 11], 皮草: [1, 2, 10, 11, 12],
  }
  assert.equal(Object.keys(reference).length, 23)
  for (const [category, months] of Object.entries(reference)) {
    for (const month of all) {
      assert.equal(canPromote(category, '冬季', `2026-${String(month).padStart(2, '0')}-15`), months.includes(month),
        `${category} month ${month}: category maintenance overrides seasonal fallback`)
    }
  }
})
