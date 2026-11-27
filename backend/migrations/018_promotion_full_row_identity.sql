ALTER TABLE `推广表`
  DROP PRIMARY KEY,
  ADD COLUMN `记录ID` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY FIRST,
  ADD COLUMN `数据指纹` BINARY(32) GENERATED ALWAYS AS (
    UNHEX(SHA2(CAST(JSON_ARRAY(
      `日期`, `场景名字`, `计划名字`, `商品ID`, `花费`, `平均点击花费`,
      `加购成本`, `投入产出比`, `加购率`, `总购物车数`, `直接购物车数`,
      `点击率`, `点击量`, `点击转化率`, `总成交笔数`, `直接成交笔数`,
      `总成交金额`, `成交新客占比`, `成交新客数`, `成交人数`, `展现量`, `直接成交金额`
    ) AS CHAR CHARACTER SET utf8mb4), 256))
  ) STORED,
  ADD UNIQUE KEY `uq_promotion_full_row` (`数据指纹`),
  ADD KEY `idx_promotion_product_date_plan` (`商品ID`, `日期`, `场景名字`, `计划名字`);
