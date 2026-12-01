ALTER TABLE `企业规划`
  MODIFY COLUMN `规划名称` VARCHAR(200) NULL DEFAULT NULL
    COMMENT '历史保留字段；企业规划不再填写、显示或使用名称';
