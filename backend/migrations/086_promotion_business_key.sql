-- Keep the newest version when upgrading a populated database.
-- The user-requested full clear is a separate one-time maintenance operation.
DELETE older FROM `推广数据` older
JOIN `推广数据` newer
  ON BINARY older.`商品ID`=BINARY newer.`商品ID`
  AND older.`日期`=newer.`日期`
  AND BINARY older.`场景名字`=BINARY newer.`场景名字`
  AND BINARY older.`计划名字`=BINARY newer.`计划名字`
  AND older.`花费` <=> newer.`花费`
WHERE newer.`更新时间`>older.`更新时间`
   OR (newer.`更新时间`=older.`更新时间` AND newer.`记录ID`>older.`记录ID`);

ALTER TABLE `推广数据`
  DROP INDEX `uq_promotion_full_row`,
  MODIFY COLUMN `数据指纹` BINARY(32) GENERATED ALWAYS AS (
    UNHEX(SHA2(CAST(JSON_ARRAY(`商品ID`, `日期`, `场景名字`, `计划名字`, `花费`)
      AS CHAR CHARACTER SET utf8mb4),256))
  ) STORED,
  ADD UNIQUE KEY `uq_promotion_business_key` (`数据指纹`);
