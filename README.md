# 公司运营系统基础框架

当前仓库包含 Vue 3、Vite、TypeScript 前端，以及 Node.js、Express、TypeScript 后端；MySQL 保存账号资料，Redis 保存登录会话和认证限流数据。账号密码登录与注册已接入，飞书登录仅保留为未启用入口。

## 目录

- `frontend/`：Vue 单页应用、路由和 API 请求基础封装。
- `backend/`：Express API、账号认证、MySQL migration 和 Redis session。
- `compose.yaml`：本地 MySQL 与 Redis 服务。
- `.env`：本机运行配置，不提交到 Git。
- `.env.example`：配置项模板；新增配置项时与 `.env` 同步维护。

## 本地启动

1. 确认根目录 `.env` 中的 MySQL、Redis 连接配置有效，并设置至少 32 字节的 `SESSION_SECRET`。数据库本身需预先存在；认证表由 migration 创建。
2. 启动后端并执行一次数据库 migration：

   ```powershell
   npm --prefix backend install
   npm --prefix backend run migrate
   npm --prefix backend run dev
   ```

3. 在另一个终端启动前端：

   ```powershell
   npm --prefix frontend install
   npm --prefix frontend run dev
   ```

### 淘宝运营数据

淘宝运营数据源表由 backend migrations 创建。当前可用以下命令导入两份选定的 PostgreSQL INSERT 导出；导入命令会校验表名、字段清单和值数量，并使用参数化语句写入 MySQL：

```powershell
npm --prefix backend run migrate
npm --prefix backend run import:taobao-selected -- "C:\path\taobao_operation_data_selected.sql" "C:\path\operation_table_10am_refresh_selected.sql" --dry-run
npm --prefix backend run import:taobao-selected -- "C:\path\taobao_operation_data_selected.sql" "C:\path\operation_table_10am_refresh_selected.sql"
```

非主键字段暂以可空长文本保留源值，后续清理字段并确认数据类型后再收紧 schema。

前端通过 Vite 将 `/api` 转发至 `.env` 中的 `API_PORT`。本机 MySQL80 与 Memurai 已运行时可直接使用；Compose 服务会占用相同端口，不要与本机服务同时启动。

`运营表` 已改名为 `诊断数据`，以 `商品ID` 为唯一主键。已清空旧资料，并仅从参谋数据去重重新导入商品 ID；后续参谋数据导入的新商品 ID 在同一数据库事务中自动补建。主图表、推广数据独有 ID 不登记。随后按用户要求新增计划、钱袋、调整、诊断和诊断日共12列；用户指定的飞书十字段初始值已按商品 ID 导入，两个钱袋字段未在本次导入中修改。旧飞书全表替换导入器不再覆盖此表。具体规则见 [诊断数据](docs/诊断数据.md)。

原“商品信息”现为“SPU明细”，仅供库存下单看板读取款号、产品类目、季节和上新日期，并承接库存导入后的款号登记。系统设置提供“SPU明细上传”。淘宝看板和推广诊断不再读取该表。旧 `import:taobao-images` 本地图片导入命令继续停用。详见[SPU明细](docs/SPU明细.md)。

独立表“运营商品信息”以商品ID为主键，保存商品ID、货号、上新日期、季节、图片、淘宝类目、SPU运营状态、一口价8个字段，现为商品画廊及其详情的商品集合与基础资料来源；销售、推广指标分别按商品ID关联参谋数据和推广数据。本表为空时画廊为空，支持从用户指定的飞书总表一次性导入；附件原图落在上传存储目录，并通过活跃登录校验的固定图片接口读取。尚未提供本表的网页上传或淘宝抓图。详见[运营商品信息](docs/运营商品信息.md)。

其他装有 Docker 的环境可在仓库根目录运行 `docker compose up -d`，以启动 MySQL 8.4 和 Redis 7.4。Compose 服务分别映射到 `127.0.0.1:${DB_PORT}` 与 `127.0.0.1:${REDIS_PORT}`，数据保存在 Docker 命名卷中。Compose 与本机 Windows 服务占用相同端口，不能同时启动对应服务。

当前 Windows MySQL 的 `bind_address` 为 `*`，即监听所有网络接口；此设置沿用既有服务，未在本次修改。若不需要局域网或远程访问，应将其限制为本机回环地址。

### Windows 本地 MySQL

本机服务名为 `MySQL80`，状态为运行中且设置为自动启动。通过项目 `.env` 中的连接配置已验证 MySQL 8.0.42 可访问，目标数据库存在。该服务与 Compose 中的 MySQL 8.4 都使用本地 3306 端口；不要同时启动两个 MySQL 服务。

本地开发暂用 `.env` 中的 `root` 账号。部署到服务器时应改用专用、最小权限的应用账号，并在服务器环境的 `.env` 中配置凭据；不要沿用本地 `root` 账号或把凭据写入前端。

### Windows 本地 Redis（无 Docker）

当前 Windows 开发机使用 Memurai Developer 作为 Redis 协议兼容服务（它不是上游 Redis）。Windows 服务名为 `Memurai`，自动启动并仅监听 `127.0.0.1:6379`；根目录 `.env` 中的 `REDIS_HOST` 和 `REDIS_PORT` 已与之匹配。可用以下命令验证：

```powershell
& 'C:\Program Files\Memurai\memurai-cli.exe' -h 127.0.0.1 -p 6379 ping
```

返回 `PONG` 表示连接正常。Memurai 与 Compose 中的 Redis 都使用本地 6379 端口，不能同时占用该端口；使用 Docker Compose 时，请选择其中一个 Redis 服务。

## 系统设置文件上传

“文件上传”模块提供SPU明细、参谋数据、推广数据、商品库存和聚水潭销售五类上传，均支持 Excel `.xls` / `.xlsx` 和 `.csv` 文件。选择文件后立即上传，显示实际传输及导入进度、提交结果和失败重试；仅管理员可用。SPU明细上传按“款号、产品类目、季节、上新日期”表头解析，按款号新增或更新，款号为必需列，其他列缺失或为空时保留已有资料。

库存监控页面也可点击“库存上传”直接选择文件，在当前页面上传并刷新总览，无需跳转。商品库存按商品编码新增或更新同名字段，至少提供商品编码和一列库存字段；文件缺少的列保留原值，已提供列的空单元格写入 NULL。相同编码的完全相同行保留第一条，不同内容提示冲突；支持分批、停止保留已处理部分及失败重试。导入后继续按款式编码补充SPU明细的款号。聚水潭 API 自动、手动和 CLI 同步已停用并移除，现有库存数据保留。

文件按类型保存在根目录 `.env` 的 `UPLOAD_DIRECTORY` 指定目录（默认 `storage/uploads`），单文件上限由 `UPLOAD_MAX_SIZE_MB` 控制（默认 50 MB）。原始文件与上传元数据独立保存，同名文件不会互相覆盖，存储目录不向浏览器公开，也不提交 Git。三张业务表均会校验并分批导入；参谋数据按 `商品ID + 统计日期` 新增或更新，重复主键更新指标并记录快照以支持撤回。校验失败不写库，数据库错误整体回滚。三个入口按 `UPLOAD_IMPORT_BATCH_ROWS` 自动分批导入（默认每批 50,000 条），超出时继续下一批，无需手动拆文件；页面显示当前批次及已处理条数，全部提交后显示成功。完整映射规则见 `docs/系统设置文件上传.md`。

推广数据上传识别用户指定的 22 列，仅将 `主体ID` 映射为 `商品ID`，其余字段同名对应。以 `商品ID + 日期 + 场景名字 + 计划名字 + 花费` 五字段作为业务唯一键；相同键更新原记录的其他17项指标，以后上传的数据为准，NULL也覆盖旧值，记录ID保留。五项任一不同则新增；空花费参与相同键匹配，与0区分。同一文件按原行序写入，最后一行生效，跨文件按上传队列顺序更新；完全相同记录计入重复，不累计。数据库以五字段生成的指纹唯一索引保证并发去重，上传统计区分新增、更新、完全重复。加购率、点击率、点击转化率、成交新客占比按百分比处理，例如 `12.5%` 或普通数值 `12.5` 入库为 `0.12500000`；Excel 百分比格式单元格直接使用底层比例，不重复换算。投入产出比保持普通倍数。支持完整校验、事务回滚、导入条数提示及失败重试。

SPU资料冲突继续沿用现有确认流程。推广记录不要求逐组选一条，设置页通过独立 POST 请求按五字段键更新旧规则待确认的推广记录，按原行序恢复，后行覆盖前行；失败保留存档供重试。

“停止本次上传”停止当前账号正在传输、导入或确认的所有上传任务；数据库正在执行的最多 250 条写入完成后不再继续，并提交保留已处理部分。“撤回上次上传”按最近一次已完成或已停止的上传记录撤销：只删除该次新增数据，主图资料和参谋数据已有主键行恢复上传前的值，其他上传或后续修改涉及的记录保留并提示。上传历史与前后值记录持久化到 MySQL，刷新后仍可撤回；此前没有改动日志的历史上传不推断删除。迁移 017 创建参谋数据，019 至 021 创建上传任务/撤回日志及推广上传标识。

后端接口为 `GET /api/settings/uploads`（获取格式与大小限制）和 `POST /api/settings/uploads/:kind`，类型为 `product-images` / `operations` / `promotion` / `inventory`。上传使用 `application/octet-stream` 文件体及 URL 编码的 `X-File-Name` 请求头，复用管理员会话和来源校验。

执行 `npm --prefix backend test` 可验证权限、分类保存、原文件保留、格式与大小校验；测试仅使用临时目录和模拟账号查询，不改动业务数据库。

## 配置边界

所有环境相关的运行时配置集中在根目录 `.env`。结构性配置仍保留在对应文件中，例如 `compose.yaml`、`vite.config.ts` 和 `package.json`；前端只读取 `VITE_` 前缀变量，这些变量会进入浏览器构建产物，不得放数据库密码或其他秘密。

`CACHE_REFRESH_INTERVAL_MINUTES=60`控制淘宝看板与库存总览每60分钟主动重算缓存；由后端服务运行，不依赖打开浏览器。上传后的自动更新继续保留，完整机制和性能验证见[数据缓存更新](docs/数据缓存更新.md)。

## 账号认证

- 首次访问需注册账号；账号为 3 至 32 位字母、数字、点、下划线或短横线，密码至少 6 个字符，可通过根目录 `.env` 的 `AUTH_PASSWORD_MIN_LENGTH` 调整。
- 密码使用 Argon2id 哈希写入 MySQL；登录状态存放在 Redis session 中，浏览器只持有 HttpOnly、SameSite=Lax 会话 Cookie。
- 公开注册的账号默认角色为“运营人员”。管理员账号初始化、角色权限管理和用户管理尚未实现；不要把公开注册视为管理员创建流程。
- 飞书按钮目前禁用，仅作为后续接入入口，不会发起飞书授权。

## 服务器部署提醒

服务器使用专用、最小权限的 MySQL 账号和受保护的 Redis；在服务器环境的根目录 `.env` 设置随机 `SESSION_SECRET`、精确的 `APP_ORIGINS`，并通过 HTTPS 提供服务。不要复用本机 root 凭据，也不要将数据库或会话密钥放入 `VITE_` 变量。
