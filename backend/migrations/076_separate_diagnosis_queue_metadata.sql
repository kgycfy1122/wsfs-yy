SET @diagnosis_queue_ddl = IF(EXISTS (
  SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '诊断数据' AND COLUMN_NAME = '诊断任务队列'
), 'SELECT 1', 'ALTER TABLE `诊断数据` ADD COLUMN `诊断任务队列` JSON NULL, ALGORITHM=INSTANT');
PREPARE diagnosis_queue_ddl FROM @diagnosis_queue_ddl;
EXECUTE diagnosis_queue_ddl;
DEALLOCATE PREPARE diagnosis_queue_ddl;

SET @diagnosis_queue_anchor = (SELECT `商品ID` FROM `诊断数据` ORDER BY `商品ID` LIMIT 1);
SET @diagnosis_queue_present = (SELECT COUNT(*) FROM `诊断数据` WHERE `诊断任务队列` IS NOT NULL);
SET @diagnosis_queue_metadata = IF(@diagnosis_queue_present = 0, (
  SELECT COALESCE(JSON_ARRAYAGG(metadata), JSON_ARRAY()) FROM (
    SELECT DISTINCT JSON_SET(JSON_REMOVE(j.entry, '$.crowd', '$.keyword'), '$.legacy', CAST('true' AS JSON)) AS metadata
    FROM `诊断数据` s JOIN JSON_TABLE(COALESCE(s.`诊断任务记录`, JSON_ARRAY()), '$[*]'
      COLUMNS (entry JSON PATH '$')) j ON TRUE
  ) jobs
), JSON_ARRAY());
UPDATE `诊断数据` SET `诊断任务队列` = CAST(@diagnosis_queue_metadata AS JSON)
WHERE `商品ID` = @diagnosis_queue_anchor AND @diagnosis_queue_present = 0;
SET @diagnosis_queue_anchor = NULL, @diagnosis_queue_metadata = NULL, @diagnosis_queue_present = NULL, @diagnosis_queue_ddl = NULL;
