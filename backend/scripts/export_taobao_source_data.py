import csv
import datetime as dt
import json
import math
import sys
import warnings
from pathlib import Path

from openpyxl import load_workbook
import pandas as pd

warnings.filterwarnings('ignore', category=UserWarning, module='openpyxl')

TABLE_LIST = '商品名单'
TABLE_INFO = '商品资料'
TABLE_REPORT = '商品报表'
TABLE_SYCM = '生意参谋'

LIST_COLUMNS = [
    '来源工作表', '来源行号', '款号', '商品ID', '上新期数', '淘宝类目', '设计师', '季节',
    '款号类目', '一口价', 'SPU运营状态', '编码备注', '图片', '指标', '硬要求', '维护规范',
    '款式编码', '待定列', '上新日期', 'SPU状态', '品牌',
]
EFFECTIVE_HEADERS = [
    '款号', '商品ID', '上新期数', '淘宝类目', '设计师', '季节', '款号类目', '一口价',
    'SPU运营状态', '编码备注', '图片', '指标', '硬要求', '维护规范',
]
SPU_HEADERS = ['款式编码', '待定列', '上新日期', 'SPU状态', '编码备注', '季节', '品牌']
INFO_COLUMNS = [
    '来源行号', '商品编码', '款式编码', '图片', '颜色及规格', '颜色', '规格', '可售数',
    '订单占有数', '未来库存数', '采购在途数', '进货仓库存', '销退仓库存', '销退在途数',
    '运营云仓可用数', '可用数', '实际库存数', '库存可售天数', '库存同步', '3天销量',
    '7天销量', '15天销量', '30天销量', '60天销量', '30天退货量', '15天前45天实收率',
    '品牌', '商品名称', '分类', '虚拟分类',
]
INFO_HEADERS = INFO_COLUMNS[1:]
REPORT_COLUMNS = [
    '来源行号', '日期', '场景ID', '场景名字', '计划ID', '计划名字', '主体ID', '主体类型',
    '主体名称', '花费', '平均点击花费', '加购成本', '投入产出比', '加购率', '总购物车数',
    '直接购物车数', '点击率', '点击量', '点击转化率', '总成交笔数', '直接成交笔数',
    '总成交金额', '成交新客占比', '成交新客数', '成交人数', '展现量', '直接成交金额',
]
REPORT_HEADERS = REPORT_COLUMNS[1:]
SYCM_COLUMNS = [
    '来源行号', '统计日期', '商品ID', '商品名称', '主商品ID', '商品类型', '货号', '商品状态',
    '商品标签', '商品访客数', '商品浏览量', '平均停留时长', '商品详情页跳出率', '商品收藏人数',
    '商品加购件数', '商品加购人数', '下单买家数', '下单件数', '下单金额', '下单转化率',
    '支付买家数', '支付件数', '支付金额', '商品支付转化率', '支付新买家数', '支付老买家数',
    '老买家支付金额', '聚划算支付金额', '访客平均价值', '成功退款金额', '竞争力评分',
    '年累计支付金额', '月累计支付金额', '月累计支付件数', '搜索引导支付转化率',
    '搜索引导访客数', '搜索引导支付买家数', '结构化详情引导转化率', '结构化详情引导成交占比',
]
SYCM_HEADERS = SYCM_COLUMNS[1:]


def fail(message):
    raise ValueError(message)


def normalize(value):
    if value is None or value is pd.NA:
        return None
    if isinstance(value, (dt.datetime, dt.date, pd.Timestamp)):
        stamp = value.to_pydatetime() if isinstance(value, pd.Timestamp) else value
        if isinstance(stamp, dt.datetime) and stamp.time() != dt.time.min:
            return stamp.isoformat(sep=' ', timespec='seconds')
        return stamp.date().isoformat() if isinstance(stamp, dt.datetime) else stamp.isoformat()
    if isinstance(value, bool):
        return '1' if value else '0'
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if not math.isfinite(value):
            return None
        return str(int(value)) if value.is_integer() else format(value, '.15g')
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    text = str(value)
    return None if not text.strip() else text


def emit_table(table, columns):
    print(json.dumps({'kind': 'table', 'table': table, 'columns': columns}, ensure_ascii=True))


def emit_row(values):
    print(json.dumps({'kind': 'row', 'values': values}, ensure_ascii=True))


def emit_dict_row(columns, data):
    emit_row([normalize(data.get(column)) for column in columns])


def import_product_list(path):
    workbook = load_workbook(path, read_only=True, data_only=True)
    if not {'有效商品', 'SPU状态'}.issubset(workbook.sheetnames):
        fail('商品名单工作簿需要包含“有效商品”和“SPU状态”两个工作表。')

    emit_table(TABLE_LIST, LIST_COLUMNS)
    seen = 0
    for sheet_name, expected in [('有效商品', EFFECTIVE_HEADERS), ('SPU状态', SPU_HEADERS)]:
        sheet = workbook[sheet_name]
        iterator = sheet.iter_rows(values_only=True)
        header = next(iterator, None)
        if header is None:
            fail(f'商品名单工作表为空：{sheet_name}')
        actual = [str(value).strip() for value in header if value not in (None, '')]
        if actual != expected:
            fail(f'商品名单字段与预期不一致：{sheet_name}: {actual}')
        header_positions = [(index, str(value).strip()) for index, value in enumerate(header) if value not in (None, '')]
        blank_header_positions = [index for index, value in enumerate(header) if value in (None, '')]
        for row_number, row in enumerate(iterator, start=2):
            if all(value is None or value == '' for value in row):
                continue
            if any(index < len(row) and row[index] not in (None, '') for index in blank_header_positions):
                fail(f'商品名单“{sheet_name}”中存在未命名列数据，停止导入以避免丢列。')
            data = {'来源工作表': sheet_name, '来源行号': row_number}
            data.update({column: row[index] if index < len(row) else None for index, column in header_positions})
            emit_dict_row(LIST_COLUMNS, data)
            seen += 1
            if seen % 1000 == 0:
                print(f'已读取商品名单 {seen} 行', file=sys.stderr, flush=True)
    workbook.close()
    print(f'商品名单读取完成：{seen} 行', file=sys.stderr, flush=True)


def import_product_info(path):
    workbook = load_workbook(path, read_only=True, data_only=True)
    sheet = workbook.active
    sheet.reset_dimensions()
    iterator = sheet.iter_rows(values_only=True)
    header = next(iterator, None)
    if header is None or list(header) != INFO_HEADERS:
        fail(f'商品资料字段与预期不一致：{header}')
    emit_table(TABLE_INFO, INFO_COLUMNS)
    seen = 0
    for row_number, row in enumerate(iterator, start=2):
        if all(value is None or value == '' for value in row):
            continue
        data = {'来源行号': row_number}
        data.update({column: row[index] if index < len(row) else None for index, column in enumerate(INFO_HEADERS)})
        emit_dict_row(INFO_COLUMNS, data)
        seen += 1
        if seen % 2000 == 0:
            print(f'已读取商品资料 {seen} 行', file=sys.stderr, flush=True)
    workbook.close()
    print(f'商品资料读取完成：{seen} 行', file=sys.stderr, flush=True)


def import_product_report(path):
    emit_table(TABLE_REPORT, REPORT_COLUMNS)
    seen = 0
    with open(path, 'r', encoding='gb18030', newline='') as source:
        reader = csv.reader(source)
        header = next(reader, None)
        if header != REPORT_HEADERS:
            fail(f'商品报表字段与预期不一致：{header}')
        for row_number, row in enumerate(reader, start=2):
            if not row or all(value == '' for value in row):
                continue
            if len(row) != len(REPORT_HEADERS):
                fail(f'商品报表第 {row_number} 行有 {len(row)} 列，预期 {len(REPORT_HEADERS)} 列。')
            values = [str(row_number)]
            values.extend(normalize(value) for value in row)
            emit_row(values)
            seen += 1
            if seen % 10000 == 0:
                print(f'已读取商品报表 {seen} 行', file=sys.stderr, flush=True)
    print(f'商品报表读取完成：{seen} 行', file=sys.stderr, flush=True)


def import_sycm_report(path):
    frame = pd.read_excel(path, sheet_name=0, header=4, dtype=object)
    actual = [str(column).strip() for column in frame.columns]
    if actual != SYCM_HEADERS:
        fail(f'生意参谋字段与预期不一致：{actual}')
    emit_table(TABLE_SYCM, SYCM_COLUMNS)
    seen = 0
    for row_number, row in enumerate(frame.itertuples(index=False, name=None), start=6):
        if all(normalize(value) is None for value in row):
            continue
        emit_row([str(row_number)] + [normalize(value) for value in row])
        seen += 1
    print(f'生意参谋读取完成：{seen} 行', file=sys.stderr, flush=True)


def main():
    if len(sys.argv) != 5:
        fail('需要依次提供商品名单、商品资料、商品报表、生意参谋四个文件路径。')
    paths = [Path(value) for value in sys.argv[1:]]
    for path in paths:
        if not path.is_file():
            fail(f'源文件无法访问：{path}')
    import_product_list(paths[0])
    import_product_info(paths[1])
    import_product_report(paths[2])
    import_sycm_report(paths[3])


try:
    main()
except Exception as error:
    print(f'导出源数据失败：{error}', file=sys.stderr, flush=True)
    sys.exit(1)
