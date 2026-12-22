# VN 引擎优化交付说明（按设备分层 + 去 storage + 游戏页重写）

生成时间：2026-12-18。所有官方接口/工具信息均来自小米 Vela 官方文档 `iot.mi.com/vela/quickapp/zh/`，逐页核对，未虚构。

---

## 一、官方工具链（已安装并实测可用）

辨析了两个名字接近的东西：

| 名称 | 定位 | 来源 |
|---|---|---|
| **AIoT-IDE** | 官方 IDE，基于 VS Code。提供智能提示、Vela 应用调试、实时编译预览、打包发布、真机调试、多屏 UI 模拟器。支持 Ubuntu 20.04+/Windows 10+/macOS 14+ | 官方 guide/start/use-ide.html |
| **aiot-toolkit**（即你说的 "aio toolkit"） | 编译命令行工具，提供 `aiot` 命令（build/release/start/createVVD/...）。文档里 `aiot build`、`npx aiot build -h` 正来自它 | 官方 guide/start/toolkit-params.html + npm registry |

实际落地：

- 安装到 `/workspace/galgame-handband-dev/tools/`，`aiot` 版本 **2.0.5**（712 依赖包，`aiot --version` 可用）。
- 包元数据：npm 名 `aiot-toolkit`，仓库 `git.mioffice.cn/vela/aiot-toolkit`，含 `@aiot-toolkit/aiotpack`、`@aiot-toolkit/emulator`、`@miwt/adb` 子模块。
- **真实编译验证通过**：`aiot build` → `com.hrk.qlwh.band.debug.1.3.8.rpk`（约 13MB，3.9s）。

`aiot build` 支持的官方参数（与本工程相关的）：`--enable-jsc`、`--enable-protobuf`、`--drop-console`、`--enable-image-png8`、`--complete-feature`（自动补全 manifest features）、`--enable-stats`。虚拟设备：`createVVD`、`initEmulatorEnv`、`getConnectedDevices`。

> 沙箱提示：安装时 protobufjs、@parcel/watcher 的 postinstall 被策略拦截（未 approve），当前 build 不受影响；若启用 `--enable-protobuf` 需先 approve 安装脚本。

---

## 二、为什么"部分设备一进游戏必闪退"——根因与修复

对照电子书阅读主页面 `detail.ux`（2081 行）与引擎 `game.ux`，定位到引擎启动路径的三处竞态/缺失，已按电子书写法重写：

| # | 引擎原写法（问题） | 电子书范式（采用） |
|---|---|---|
| 1 | `onInit()` 里 `this.bootEngine()` fire-and-forget（未 await），`onShow` 随即执行，`_rt` 可能仍为 null 即被访问 | `onInit` 只做同步状态准备；`async onShow` 里 `await` 串行完成"读设置→启引擎→恢复进度" |
| 2 | 无初始化标志，`onShow` 重入会重复加载 / 重复定时器 | `isInitialized` + `_booting` 双标志防重入（电子书 detail.ux 用 `isInitialized`） |
| 3 | `onInit` 无内存回收 | `onInit` 结尾 `global.runGC()`（电子书 detail.ux 原样实践） |

补充修复：

- 启动改 `async bootEngine()` 并返回 `boolean`，由 `onShow` 串行 await；失败才在内部重试一次，不再在内部直接触发 `loadDefault/restore`（消除双重加载）。
- 增加 `restorePendingState()` 统一分派后日谈/读档/默认开局。
- 顶层 `@system.brightness` 的调用点均已有 try-catch；manifest 已声明 `system.brightness`，与电子书 detail.ux 一致，非崩溃源。

> 说明：上游早期版本曾在模块顶层无条件加载 `@system.audio`，导致部分固件 import 阶段崩溃（try-catch 覆盖不到，表现为"点开始游戏设备重启"）。本工程延续上游修复：`sysAudio = null` 空桩、不 import audio。

---

## 三、按设备分开开发——架构

来自 `hrk666666/yeyu-band` 六分支实测（GitHub API 核对，非推测）：

- **共享层完全一致**：`app.ux`、`utils/bookStorage.js` 六分支 hash 相同。
- **UI 层全分叉**：`pages/index/index.ux`、`pages/textReader/textReader.ux` 六分支 hash 各不相同，且都是**绝对像素布局**（非 media query；官方文档也显示部分机型不支持 media query）。

据此采用"**共享内核 + 设备差异覆盖 + 构建脚本组装**"，不推倒重写：

```
vn-engine/
├── src/                    共享基线（引擎内核 + utils + 页面逻辑）
├── devices/
│   ├── devices.json        六机型矩阵（designWidth/features）
│   └── <id>/pages/         设备专属页面覆盖（存在则整文件覆盖基线）
├── tools/build-device.js   组装 + patch manifest + 调 aiot 构建
└── dist/<id>/*.rpk         每设备独立产物
```

实测设备矩阵（designWidth）：

| 设备 | band | o66 | n67 | p67 | rw | o62 |
|---|---|---|---|---|---|---|
| designWidth | 192 | 212 | 336 | 336 | 432 | **480** |
| system.battery | 无 | 有 | 有 | 有 | 有 | 有 |

> 修正：o62 实测 480，不是先前文档里推测的 466。

用法：`node tools/build-device.js`（全部）/ `node tools/build-device.js o62`（单设备）/ 加 `--release`（生产签名）。已验证 6/6 设备构建成功，manifest 被正确 patch（designWidth、versionName 后缀 `.o62`、features 注入、system.storage 已移除）。

---

## 四、去 storage 化（承接 PLAN_v4，已落地代码）

`@system.storage` 在部分设备有兼容问题（官方文档未记载），全工程 0 处原生引用：

- 移植电子书 `utils/storage.js`（file 后端 KV 兼容层）→ 路径改为 `internal://files/vnengine/kv/savedFile`，与其他应用隔离。
- 新增 `utils/gameStorage.js`：游戏库 `lib.json`（带 version 迁移）、每游戏 8 槽（v2 布局见 §九）、`p.json`（双端同步），全部 `await file.writeText` 落盘确认。
- `aiotAdapter.js`：去原生 storage + 键自动加 `<gameId>::` 前缀（多游戏不串档）+ 内容包路径支持 base 切换 + 空串走 delete。
- 6 处页面 import 替换（game/data/settings/index/afterstory + adapter）。
- 存档读写统一迁移：`game.ux`/`data.ux`/`index.ux` 的自动存档与 8 槽存档全部走 `gameStorage`，`manifest.json` 移除 `system.storage`。

---

## 五、验证结果

- `aiot build`：**通过**，产出 13MB rpk。
- 引擎内核回归 `npm test`：**26/26 通过**（含各线结局、二周目隐藏线、通关记录、后日谈终章）。
- 单设备构建 `build-device.js o62`：**通过**，manifest patch 正确。
- 残留检查：0 处 `@system.storage` 代码引用、0 处单键存档读写残留。

## 六、后续（未做，需你确认方向）

- 各设备页面覆盖文件目前为空（基线用 designWidth 自适应），若要 1:1 复刻各机型布局，需在 `devices/<id>/pages/` 放整页 ux（电子书就是这么做的）。
- 手机端资源获取（GitHub 清单 + 夸克外链）、双端协议接入（get/set_reading_data 对接 `p.json`）属 PLAN_v2/v4 后续阶段。
- 生产发布需在 `sign/` 放正式私钥/证书，与手环端同包名同签名才能通信。

---

## 七、手环端 interconnect 接入（P0 已落地）

手机端（`phone_app`，Flutter + Rust）的传输入口在 P0 阶段需要手环侧有对应接收端，本轮按电子书协议对齐实现，**接口全部对照小米官方 Vela 文档**（`@system.interconnect`、`@system.file`、`@system.device`），不使用电子书里那处官方未记载的 `getApkStatus()`。

### 7.1 新增 / 修改文件

| 文件 | 作用 |
|---|---|
| `src/utils/interconn.js` | `@system.interconnect` 薄封装：`instance()` / `send` / `getReadyState` / `diagnosis` / 事件；模拟器无能力时退化为空连接；按 `tag` 分发 |
| `src/utils/handshake.js` | `__hs__` 三步握手（count 0→1→2）、15s 看门狗、版本门槛（手机 `version >= 126430` 即 V26.4.3）、回包带 `versionName` 供手机按 a.b 校验 |
| `src/utils/gamefile.js` | 接收模块（`tag = 'file'`）：分片写入、幂等续传、索引、游戏库/存档同步 |
| `src/utils/storageUtils.js` | 机型保留空间折算（移植自电子书），供 `get_storage_info` 与传输前空间判断 |
| `src/pages/push/push.ux` | 接收页（手机端 `launchWearApp("/pages/push")` 拉起）：等待连接 / 接收中 / 完成 / 中断 / 版本不兼容 |
| `src/app.ux` | 应用级注册 `conn` 与 `connfile`（对齐电子书 `yeyu-band/src/app.ux`），握手成功后自动跳 `pages/push` |
| `src/manifest.json` | 包名统一为 `com.hrk.vn.band`（与手机 APK 一致，interconnect 硬要求）、`versionName 26.6.1`、`versionCode 260600`（须 ≥ 手机 `minBandVersion 251231`）、新增 `system.interconnect` / `system.device` 与 `pages/push` 路由 |
| `src/pages/game/game.ux` | 外置游戏资源根改为 `internal://files/vn/g/<gameId>/res`（与接收落盘路径一致），`__default__` 仍走 `/common` |
| `tests/protocol-test.mjs` | Node 内存 mock 的协议状态机测试（19 例） |

### 7.2 握手与版本

- 协议与电子书一致：`{"tag":"__hs__","count":n,"version":260600,"versionName":"26.6.1"}`；两端计数 0→1→2，`count > 0` 即视为连上，最多回三次防互刷。
- 手机数值门槛 `MIN_PHONE_VERSION = 126430`（不满足时手环不回包、页面显示"版本不兼容"）。
- 手环 `versionName` 构建时补机型码（`26.6.1.o62`），手机按前两段 `26.6` 判定系列一致；`versionCode 260600` 同时满足旧端数值校验。
- 不调用 `getApkStatus()`；连接状态用官方 `getReadyState`（status 1/2）与 `diagnosis`（0/204/1001/1000）。

### 7.3 文件协议（用户拍板：手环独立 `file_chunk` 命令）

| 命令 | 载荷 | 回执 |
|---|---|---|
| `startGameTransfer` | `gameId,title,versionCode,files:[{path,size,blake3}],fileIndices?,…` | `ready{count,have:[{path,size,blake3}],usage,product}` |
| `file_chunk` | `path,chunk,totalChunks,data(base64)` | `file_chunk_received{path,chunk}` |
| `file_complete` | `path,size` | `file_saved{path,savedCount,totalCount,progress}` |
| `transfer_complete` | — | `transfer_finished{gameId,complete,incomplete:[path]}` |
| `cancel` | — | `cancel` |
| `get_game_files` | `gameId` | `game_files{files,versionCode,totalSize}` |
| `delete_game` | `gameId` | `success` |
| `get_game_progress` / `set_game_progress` | `gameId,progress,saves` | `game_progress` / `success` |
| `get_library` | — | `game_library{games}` |
| `get_storage_info` | — | `storage_info{product,totalStorage,availableStorage,reservedStorage,usedStorage,actualAvailable}` |
| 任意失败 | — | `error{message,count:0}` |

语义要点（均已被 `tests/protocol-test.mjs` 覆盖）：

- **分片 8KB + 幂等**：`chunk 0` 删除旧文件后重建；重复分片直接回执不重写；`chunk != lastChunkNum + 1` 报错；`totalChunks` 变化报错。
- **字节级校验**：`file_complete` 校验 `size` 与实写字节、与清单 `size` 一致；`blake3` 由手机端在收尾后调 `get_game_files` 比对（手环端不做哈希，省 CPU/内存）。
- **断点续传**：`meta.json` 逐文件记录 `{path,size,blake3}`，`startGameTransfer` 的 `ready.have` 直接给出"内容完全一致"的文件；blake3 或 size 变化即视为过期需重传。
- **更新残留**：新清单中不存在的旧文件在传输期标 `stale` 保留在索引里（防止中断后变孤儿文件），`transfer_complete` 时删除并重写干净索引。
- **写入路径约束**：`gameId` 仅 `[A-Za-z0-9_.-]{1,64}`；文件路径只允许 `content/` 下的相对路径，拒绝绝对路径、`..`、`? # % : \` 与控制字符，且必须在本次清单内。
- **写放大控制**：索引每 16 个文件落盘一次，断线 / 取消 / 收尾强制落盘（对齐电子书索引批量落盘策略）。
- **落盘布局**：`internal://files/vn/g/<gameId>/res/<path>`；索引 `meta.json` 在游戏目录根；存档/进度仍由 `gameStorage.js` 维护（布局 v2 见 §九）。

### 7.4 验证

- `npm test`：内核回归 26/26、QLWH 回归、协议状态机 **19/19** 全通过。
- `node tools/build-device.js`：**6/6 设备**构建成功；rpk 内确认 `pages/push`、`system.interconnect`、`system.device`、`versionName 26.6.1.<机型>` 与命令字符串均已打包。

### 7.5 未做（依赖外部条件）

- 真机联调需：Android APK 与手环 rpk 同包名同签名（`sign/debug`、`sign/release` 放由同一 jks 导出的 pem），且手机 APK 已集成小米穿戴 SDK（`xms-wearable-lib_1.4_release.aar`）。
- 游戏库主页改电子书书架样式（`src/pages/library` 目前为空目录，`pages/index` 仍是单游戏菜单）。

---

## 八、手环端书架主页（P2 已落地）

原 `pages/index` 是单游戏菜单（硬编码"千恋＊万花"）；按用户要求把**游戏库**改为电子书首页样式，单游戏菜单下沉到 `pages/menu`。

### 8.1 页面结构

| 页面 | 说明 |
|---|---|
| `pages/index`（入口） | 游戏库书架：顶部 `hd.png` 装饰 + 实时时间 + 标题「游戏库」；`<list>` 逐项显示 `标题 / 进度副标题`（`scnId · 第 N 行`，未玩过显示「未开始」），最近游玩排前；底部 `more.png` 圆按钮 → `pages/settings`；空态用电子书同款 `empty.png` + 「游戏库空空」+「用手机端「传输」把游戏传进来」 |
| `pages/menu`（原 index） | 单游戏菜单：从上次开始 / 开始游戏 / 读取存档 / 后日谈 / 系统设定 / 关于本篇 / 退出游戏；标题读游戏库记录（不再硬编码），路由参数带 `gameId` |
| `utils/builtinGame.js` | 打包内置内容包（`/common/game.txt`）的只读描述，供书架与菜单显示内置条目；`__default__` 不进 `lib.json` |

### 8.2 数据来源

- 列表：`gameStorage.getGames()`；进度：`gameStorage.getProgress(gameId)`（`scnId`/`lineIndex`/`ts`），排序按 `ts` 降序。
- 内置示例：`file.readText({uri:'/common/game.txt'})`（官方文档：`readText` 支持应用资源路径）解析 `title`；读不到就不显示，书架只列传输来的游戏。
- 内置示例的 `gameId` 为 `__default__`，`game.ux` 对其仍用 `/common` 作为资源根，外置游戏用 `internal://files/vn/g/<id>/res`。

### 8.3 路由与验证

- `manifest.json` 新增 `pages/menu`；其余路由不变（`pages/index` 仍是入口）。
- 页面参数：`index → menu → game/data` 全程携带 `gameId`；`data.ux` 已支持 `protected.gameId`。
- 验证：`npm test` 26 + 19 例通过；`node tools/build-device.js` **6/6 设备**构建成功。

---

## 九、命名体系与落盘布局 v2（P3 已落地）

旧布局有两处不理想：一是命名空间分散（`internal://files/games/` 与 `internal://files/vnengine/kv/` 并存，包名 `com.hrk.vngame.band` 冗长）；二是存档单文件 `saves.json` 整读整写 8 槽，每次自动存档都要序列化/写入全部槽（含体积最大的 `gameState`），在闪存与 CPU 都弱的手环上是实打实的写放大。本轮按「性能」与「辨识度」两条重排。

### 9.1 命名对照

| 项 | v1 | v2 |
|---|---|---|
| 包名（APK 与 rpk 一致） | `com.hrk.vngame.band` | `com.hrk.vn.band` |
| 存储根 | `internal://files/games/` + `internal://files/vnengine/kv/` | `internal://files/vn/`（含 `kv/`、`g/`） |
| 游戏库 | `library.json` | `lib.json` |
| 内容索引 | 手环 `index.json` / 手机 `files.json` | 两端统一 `meta.json` |
| 游戏文件目录 | `content/` | `res/` |
| 存档 | `saves.json`（8 槽整文件） | `s/index.json` + `s/<n>.json` |
| 进度 | `progress.json` | `p.json` |
| 分发仓库 | `hrk666666/vn-games-catalog` | `hrk666666/vn-catalog` |

手机端私有目录同步改到 `<appDocs>/vn/`，内部同为 `lib.json` / `g/<id>/res` / `g/<id>/meta.json`，两端可逐文件对照排障。

### 9.2 手环落盘布局 v2

```
internal://files/vn/
  kv/savedFile               引擎 KV（utils/storage.js，兼容层）
  lib.json                   游戏库
  g/<gameId>/
    res/<path>               游戏内容文件（传输落地，逐个小文件）
    meta.json                内容索引 {versionCode, gameId, files:[path,size,blake3]}
    p.json                   进度 {scnId, lineIndex, ts, bookmarks}
    s/index.json             槽索引 {v:1, slots:[meta|null × 8]}
    s/0.json … s/7.json      各槽完整条目 {date, chapterName, preview, gameState}
```

### 9.3 存档拆分的性能依据

| 操作 | v1 | v2 |
|---|---|---|
| 自动存档（每 `AUTO_SAVE_INTERVAL`） | 读 `saves.json` → 改槽 0 → 重写 8 槽整文件 + 写 `progress.json` | 写 `s/0.json` + 写 `s/index.json`（<1KB）+ 写 `p.json` |
| 手动存档 / 删档 | 同上（整文件重写） | 写 / 删单个槽文件 + 索引 |
| 存档列表页 | 读整个 `saves.json`（8 槽含 gameState 全部进内存） | 读 `s/index.json`（仅元信息） |
| 读某一槽 | 已在列表页内存里 | 按需读 `s/<n>.json` 一个文件 |
| 断电影响面 | 整文件截断则 8 槽全丢 | 仅当前槽与索引项，其余槽完好 |

- 索引只留 `{date, chapterName, preview, ts}`，`gameState`（变量表、已读行等大字段）只存在槽文件里；`metaOf()` 负责剥离，保证索引体积恒定。
- `getSaveSlot / setSaveSlot / deleteSaveSlot / getSaveIndex` 为新接口；`getSaves / setSaves` 保留为兼容实现（批量场景、`get_game_progress` 双端同步命令仍在用）。
- 写序为「先槽后索引」：断电最坏是索引项偏旧（槽数据完好），下次保存即修正。
- `game.ux` 的 `writeAutoSave` 与 `menu.ux` 的「从上次开始」改为直接读写槽 0，不再触发 8 槽整文件读写。
- `data.ux` 列表改读索引，点击读取时再 `getSaveSlot` 取 `gameState`（异步，失败提示「存档已损坏 / 读取失败」）。

### 9.4 兼容性说明

项目尚未发布，v1 布局数据**不迁移**：升级后旧 `internal://files/games/` 目录不再被读取，首次启动会新建 `internal://files/vn/` 空库。若设备上留有旧版测试数据，可用 `delete_game` / 整目录删除清掉。

### 9.5 验证

- `npm test`：内核回归 26/26、QLWH 17/17、协议 26/26（含新增 7 例存档布局 v2 用例：单槽写入不动其他槽、索引不含 gameState、`getSaveIndex`/`getSaveSlot`、删档、越界拒绝、`p.json` 落盘、整目录清理）。
- `node tools/build-device.js`：**6/6 设备**按新包名出包（`com.hrk.vn.band.debug.26.6.1.<机型>.rpk`）。
- 手机端：`flutter analyze` 0 issue、`flutter test` 30/30（路径断言已更新）。

---

## 十、外置内容包适配（旧移植内容转换后可用）

把旧 rpk 移植（千恋 / Galgod / 星空列车 / 男娘）转成外置内容包（见 `docs/CONTENT_PACKAGE.md`、`tools/legacy/`）后，暴露出引擎的四处单游戏假设，已修复：

### 10.1 资源路径动态化（原硬编码 `/common`）

- `ResourceManager` 支持完整的 `resources` 自描述：`base` + `dirs`（旧包 `sd` 可能位于 `ev` 目录）+ 可选 `ext`（覆盖每类扩展名；`ev` 未配置时按名称前缀 `ev*`→jpg、其余→png）；`RES_TYPES.ev.ext` 改为 `null` 以启用前缀规则。
- `aiotAdapter`：**显式传入的 base 优先于 `game.txt.resources.base`**（否则旧包残留的 `/common` 会把外置游戏的资源路径掰回打包内只读区）；`readConfig` 时用最终 base 重建/更新 `ResourceManager`，并暴露 `resourceUri(type, name)`；`createVnEngine` 的 `resources` 同步采用 adapter 的 base。
- `game.ux`：模板不再拼 `/common/bg/...` 等字符串——
  - 背景 `bgSrc`、SD `sdSrc`、EV `currentEVSrc` 由 `resUri()` 生成；
  - 立绘三槽在 `syncState` 时经 `withCharacterSrc()` 补 `src` 字段（模板只做 `characters.left.src` 绑定）；
  - `refreshBackground()` 改为清空/恢复 `bgSrc`（不再把 `currentBg` 置空再恢复，避免 80ms 内存档字段被扰动）；
  - 启动前（adapter 未就绪）回退内置约定，行为与旧版一致。
- `ResourceManager.scanScript` / `preloadList` 修正：`[5, x]` 中非 `sd` 前缀统一归 `ev`（覆盖 `cg*` / `la*` 等命名）；忽略 `*`、空名与 `fadeout` 占位。

### 10.2 结局 / 隐藏线映射配置化

- `game.txt` 新增 `clearLines`（结局目标子串 → 通关名）与 `hiddenOptionJumps`（首周目置灰的选项目标）。
- `ScriptRuntime` 优先取 `config.clearLines` / `config.hiddenOptionJumps`；字段缺省时回退内置千恋表（兼容内置示例与旧测试）。
- 内置 `src/common/game.txt` 同步补齐这两个字段与 `afterStories`、`resources.dirs.sd="ev"`（与转换后的千恋一致）。

### 10.3 后日谈配置化 + 通关标记键对齐

- `afterstory.ux` 改为读取当前游戏 `game.txt.afterStories`（`getGameConfig()`：内置读 `/common/game.txt`，外置读 `res/game.txt`），`unlock` 字段决定解锁条件；无后日谈时显示空态。
- 通关标记键改为 **`<gameId>::qlwh_clears`**（与 `game.ux` 经 adapter 加前缀后的写入键一致；修复了 afterstory 读裸键恒为空的问题）。
- `menu.ux` 的「后日谈」入口按 `afterStories.length > 0` 决定是否显示，跳转携带 `gameId`；`afterstory.ux` 从路由参数取 `gameId`，进入游戏页时同样携带（此前从后日谈进入会落回 `__default__`）。

### 10.4 游戏页 → 存档页的 `gameId` 透传

`game.ux` 的「保存进度 / 读取进度」两处 `router.push("pages/data")` 之前未带 `gameId`，多游戏下会读写 `__default__` 的存档槽；已补 `params: { gameId }`（保存时同时带 `currentState`）。

### 10.5 验证

- `npm test`：内核回归 17/17、QLWH 17/17、协议 26/26、**内容包一致性 22/22**（`tests/content-package-test.mjs`：ResourceManager 规则 6 例 + 4 个转换包各自 4 例：字段契约、全部节点资源按引擎规则命中包内文件、后日谈索引有效、真实加载首个场景推进到第一句对话并校验状态资源命中）。
- `tools/legacy/test_legacy.py` 13/13；`tools/legacy/verify_release.py` 4 个包真实解密往返 + catalog 校验通过。
- `node tools/build-device.js o62` 构建通过（模板改动无语法问题）；手机端 `flutter test` 含 `legacy_packages_test.dart` 4 个真实包导入通过。
