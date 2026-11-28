UPDATE `运营汇总表` SET `人群钱袋` = CASE
  WHEN LOCATE('品类主推', `人群计划`) > 0 THEN '钱袋5:品类主推'
  WHEN LOCATE('新品主推', `人群计划`) > 0 THEN '钱袋3:新品主推'
  WHEN LOCATE('动销', `人群计划`) > 0 THEN '钱袋4:常规动销'
  WHEN LOCATE('新品放量', `人群计划`) > 0 THEN '钱袋2:新品放量'
  WHEN LOCATE('测款', `人群计划`) > 0 THEN '钱袋1:新品测款'
  ELSE NULL
END;
