DROP TABLE IF EXISTS `上传导入变更记录`;

ALTER TABLE `上传导入记录`
  DROP COLUMN `reverted_rows`,
  DROP COLUMN `protected_rows`;

ALTER TABLE `推广数据`
  DROP INDEX `idx_promotion_upload`,
  DROP COLUMN `上传批次ID`;
