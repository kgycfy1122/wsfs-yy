DROP TRIGGER IF EXISTS `sync_operations_product_id_to_summary`;
CREATE TRIGGER `sync_operations_product_id_to_summary`
BEFORE INSERT ON `参谋数据`
FOR EACH ROW
BEGIN
  IF CHAR_LENGTH(TRIM(NEW.`商品ID`)) > 0 AND NOT EXISTS (
    SELECT 1 FROM `诊断数据` WHERE `商品ID` = NEW.`商品ID`
  ) THEN
    INSERT INTO `诊断数据` (`商品ID`) VALUES (NEW.`商品ID`)
    ON DUPLICATE KEY UPDATE `商品ID` = `诊断数据`.`商品ID`;
  END IF;
END;
