ALTER TABLE `商品库存获取设置`
  ADD COLUMN `frequency` VARCHAR(16) NOT NULL DEFAULT 'daily' AFTER `run_time`,
  ADD COLUMN `weekdays` VARCHAR(32) NOT NULL DEFAULT '1,2,3,4,5' AFTER `frequency`,
  ADD COLUMN `month_day` TINYINT UNSIGNED NOT NULL DEFAULT 1 AFTER `weekdays`,
  ADD COLUMN `interval_hours` TINYINT UNSIGNED NOT NULL DEFAULT 4 AFTER `month_day`,
  ADD COLUMN `last_started_at` DATETIME(3) NULL AFTER `last_started_date`;
