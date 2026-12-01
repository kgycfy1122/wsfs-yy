ALTER TABLE `商品库存表`
  MODIFY COLUMN `修改时间` DATETIME(3) NULL DEFAULT NULL
    COMMENT '聚水潭商品资料modified；不使用本地写入时间';
