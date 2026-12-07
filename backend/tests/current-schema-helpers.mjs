import { readFile } from 'node:fs/promises'

// Historical migrations remain immutable. Fixtures use their DDL with current table identifiers;
// business-table-rename.integration.test.mjs separately exercises the real rename migrations.
export async function readTestMigration(path, encoding = 'utf8') {
  const sql = await readFile(path, encoding)
  return sql.replaceAll('`推广表`', '`推广数据`').replaceAll('`商品库存表`', '`商品库存`')
    .replaceAll('`商品主图表`', '`商品信息`').replaceAll('`运营汇总表`', '`诊断数据`')
    .replaceAll('`运营汇总`', '`诊断数据`').replaceAll('`运营主表`', '`参谋数据`')
    .replaceAll('jushuitan_sync_state', '聚水潭同步状态')
    .replaceAll('operations_rule_settings', '运营规则设置').replaceAll('promotion_rule_settings', '推广规则设置')
    .replaceAll('upload_import_changes', '上传导入变更记录').replaceAll('upload_imports', '上传导入记录')
}
