CREATE TRIGGER derive_summary_crowd_bag_update BEFORE UPDATE ON `运营汇总表`
FOR EACH ROW
BEGIN
  IF NOT (CAST(NEW.`人群计划` AS BINARY) <=> CAST(OLD.`人群计划` AS BINARY)) THEN
    SET NEW.`人群钱袋` = CASE
      WHEN LOCATE('品类主推', NEW.`人群计划`) > 0 THEN '钱袋5:品类主推'
      WHEN LOCATE('新品主推', NEW.`人群计划`) > 0 THEN '钱袋3:新品主推'
      WHEN LOCATE('动销', NEW.`人群计划`) > 0 THEN '钱袋4:常规动销'
      WHEN LOCATE('新品放量', NEW.`人群计划`) > 0 THEN '钱袋2:新品放量'
      WHEN LOCATE('测款', NEW.`人群计划`) > 0 THEN '钱袋1:新品测款'
      ELSE NULL
    END;
  ELSE
    SET NEW.`人群钱袋` = OLD.`人群钱袋`;
  END IF;
END;
