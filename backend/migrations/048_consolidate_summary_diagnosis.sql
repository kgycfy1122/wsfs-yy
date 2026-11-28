ALTER TABLE `运营汇总表`
  ADD COLUMN `人群入袋日期` DATE NULL,
  ADD COLUMN `关键词入袋日期` DATE NULL,
  ADD COLUMN `人群下次诊断日期` DATE NULL,
  ADD COLUMN `关键词下次诊断日期` DATE NULL,
  ADD COLUMN `人群诊断状态` JSON NULL,
  ADD COLUMN `关键词诊断状态` JSON NULL,
  ADD COLUMN `诊断任务记录` JSON NULL,
  ADD COLUMN `诊断更新时间` DATETIME(3) NULL;

UPDATE `运营汇总表` s JOIN (
  SELECT r.product_id, JSON_OBJECTAGG(r.channel, r.state) AS states, MAX(j.updated_at) AS updated_at
  FROM taobao_diagnosis_results r JOIN taobao_diagnosis_jobs j ON j.id = r.job_id
  WHERE j.id = (SELECT id FROM taobao_diagnosis_jobs WHERE status = 'completed' ORDER BY sequence_number DESC LIMIT 1)
  GROUP BY r.product_id
) latest ON latest.product_id = s.`商品ID`
SET s.`人群诊断状态` = NULLIF(JSON_EXTRACT(latest.states, '$.crowd'), CAST('null' AS JSON)),
    s.`关键词诊断状态` = NULLIF(JSON_EXTRACT(latest.states, '$.keyword'), CAST('null' AS JSON)),
    s.`人群入袋日期` = CASE WHEN JSON_EXTRACT(latest.states, '$.crowd.actualBag') <> CAST('null' AS JSON)
      THEN NULLIF(JSON_UNQUOTE(JSON_EXTRACT(latest.states, '$.crowd.enteredOn')), 'null') END,
    s.`关键词入袋日期` = CASE WHEN JSON_EXTRACT(latest.states, '$.keyword.actualBag') <> CAST('null' AS JSON)
      THEN NULLIF(JSON_UNQUOTE(JSON_EXTRACT(latest.states, '$.keyword.enteredOn')), 'null') END,
    s.`人群下次诊断日期` = NULLIF(JSON_UNQUOTE(JSON_EXTRACT(latest.states, '$.crowd.nextDueOn')), 'null'),
    s.`关键词下次诊断日期` = NULLIF(JSON_UNQUOTE(JSON_EXTRACT(latest.states, '$.keyword.nextDueOn')), 'null'),
    s.`诊断更新时间` = latest.updated_at;

UPDATE `运营汇总表` s JOIN (
  SELECT registry.`商品ID` AS product_id, JSON_ARRAYAGG(JSON_OBJECT(
    'id', j.id, 'sequence_number', CAST(j.sequence_number AS CHAR), 'upload_id', j.upload_id,
    'statistics_date', CAST(j.statistics_date AS CHAR), 'status', j.status, 'attempts', j.attempts,
    'summary', j.summary, 'error_message', j.error_message,
    'created_at', CAST(j.created_at AS CHAR), 'updated_at', CAST(j.updated_at AS CHAR),
    'crowd', c.state, 'keyword', k.state
  )) AS history
  FROM `运营汇总表` registry CROSS JOIN taobao_diagnosis_jobs j
  LEFT JOIN taobao_diagnosis_results c ON c.job_id = j.id AND c.product_id = registry.`商品ID` AND c.channel = 'crowd'
  LEFT JOIN taobao_diagnosis_results k ON k.job_id = j.id AND k.product_id = registry.`商品ID` AND k.channel = 'keyword'
  GROUP BY registry.`商品ID`
) migrated ON migrated.product_id = s.`商品ID`
SET s.`诊断任务记录` = migrated.history;
