INSERT INTO `运营汇总表` (`商品ID`)
SELECT DISTINCT source.`商品ID` FROM `运营主表` AS source
WHERE CHAR_LENGTH(TRIM(source.`商品ID`)) > 0
ON DUPLICATE KEY UPDATE `商品ID` = `运营汇总表`.`商品ID`;
