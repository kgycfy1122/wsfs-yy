ALTER TABLE `运营表`
  RENAME TO `运营汇总表`,
  MODIFY COLUMN `_base_record_id` VARCHAR(64) NULL;
