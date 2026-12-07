import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildDiagnosisReplay } from '../dist/taobao-diagnosis-replay.js'

test('replay deduplicates dates chronologically, pins rules and replaces active work without erasing completed history', () => {
  const completed = { id: 'old', sequence_number: '9', status: 'completed', summary: { completed: 2 } }
  const pending = { id: 'pending', sequence_number: '11', status: 'pending', product_ids_deflate: 'large', upload_id: 'upload' }
  const failed = { id: 'failed', sequence_number: '12', status: 'failed', attempts: 3, product_ids: ['a'] }
  const result = buildDiagnosisReplay([[completed, pending], [failed]], ['2026-12-02', '2026-12-01', '2026-12-02'], 0, 'replay')
  assert.equal(result.queues[0][0], completed)
  assert.equal(result.superseded, 2)
  assert.equal(pending.status, 'pending', 'do not mutate caller data')
  assert.equal(result.queues[0][1].upload_id, 'upload')
  assert.equal(result.queues[1][0].status, 'superseded')
  assert.ok(!('product_ids_deflate' in result.queues[0][1]))
  assert.deepEqual(result.jobs.map(job => job.statistics_date), ['2026-12-01', '2026-12-02'])
  assert.deepEqual(result.jobs.map(job => job.sequence_number), ['13', '14'])
  assert.deepEqual(result.jobs.map(job => job.reset_previous), [true, false])
  assert.ok(result.jobs.every(job => job.rule_version === 0 && job.all_products && !('product_ids' in job)))
})
