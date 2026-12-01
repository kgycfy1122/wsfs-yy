CREATE TABLE IF NOT EXISTS `jushuitan_sync_state` (
  `sync_key` VARCHAR(96) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `source_sku` VARCHAR(255) COLLATE utf8mb4_0900_bin NULL,
  `payload` JSON NOT NULL,
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`sync_key`),
  KEY `idx_jst_sync_source_sku` (`source_sku`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='聚水潭同步进度、任务状态、源商品身份与未匹配库存；不改商品库存表字段';
