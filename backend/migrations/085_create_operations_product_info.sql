CREATE TABLE IF NOT EXISTS `运营商品信息` (
  `商品ID` VARCHAR(128) COLLATE utf8mb4_0900_bin NOT NULL,
  `货号` VARCHAR(255) COLLATE utf8mb4_0900_bin NULL,
  `上新日期` DATE NULL,
  `季节` VARCHAR(64) NULL,
  `图片` LONGTEXT NULL COMMENT '图片链接',
  `淘宝类目` VARCHAR(255) NULL,
  `SPU运营状态` VARCHAR(128) NULL,
  `一口价` DECIMAL(18, 2) NULL,
  PRIMARY KEY (`商品ID`),
  KEY `idx_operations_product_style_number` (`货号`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='运营商品基础信息';
