# 更新日志

## 26.12.22（版本号改日期制 / rpk 剥离版权素材）

### 版本号
- **两端同号，按日期发版**：版本名 `YY.M.D`（本次 `26.12.22`），`versionName=26.12.22`、`versionCode=261222`（`YYMMDD`）。手机端 `pubspec.yaml` 的 `26.12.22+261222`、`AppInfo`、握手 `phoneVersion/phoneVersionName`、`tools/legacy/app_release.json` 与手环端 `src/manifest.json` 全部对齐。
- 握手按 `a.b`（`26.12`）比对，手机与手环必须同号，避免出现「手机 1.0.0 ↔ 手环 26.6.1」的不一致。

### 变更（rpk 体积）
- **rpk 不再打包游戏内容**：原厂立绘/剧本/角色图/背景（`common/ev`、`common/scn`、`common/ch`、`common/bg`、`common/game.txt`）已移出 `src/`，留存于本地 `.excluded/`（已 gitignore）。游戏内容走手机端 `.vpkg` → 传输落盘 `internal://files/vn/g/<id>/res/`。
- `tools/build-device.js` 增加 `RPK_EXCLUDE` 排除清单；`.gitignore` 覆盖 `.build/` 与被移出的素材路径。
- **体积**：单机型 rpk 由 13.6 MB 降至约 300 KB（只含引擎、页面与 UI 图标）。
- **内置示例 `__default__` 退化为空库**：`utils/builtinGame.js` 读不到 `/common/game.txt` 即返回 `null`，首页显示既有空态「游戏库空空 / 用手机端「传输」把游戏传进来」，无需改动页面逻辑。
- 旧 `dist/*/` 下 12-20 的 debug rpk 已清理。

## 26.6.1（更名：目遇 · Ocula / 图标与清单上线）

### 变更（品牌与图标）
- **更名**：中文名「目遇」，出自苏轼《赤壁赋》「耳得之而为声，目遇之而成色」；英文名 `Ocula`（拉丁 `oculus`，眼）。包名仍为 `com.hrk.vn.band`，不随名称变化，升级路径不变。
- **图标**：一笔画成一只眼，瞳孔是一枚引号形螺旋；笔画开放不闭合、不重叠，颜色沿笔画走向渐变。母版由生成稿裁紧后落地：手机端白底（`mipmap-*/ic_launcher.png` 48–192、`ic_launcher_round.png` 圆形、`mipmap-anydpi-v26` 自适应图标 + 白底色 `#FFFFFF`），手环端 `src/common/logo.png` 为 128×128 圆形（圆外透明、圆内黑底、笔画占圆直径 86%）。生成脚本 `brand/tools/make_icons.py`，品牌说明 `brand/README.md`。
- **客户端文案**：手机 `android:label="目遇"`、应用标题「目遇」、关于页「目遇 / 版本 x (y) / 目遇手环引擎 26.6.1 · 目遇之而成色」；手环 `manifest.json` 的 `name` 为「目遇」，关于页应用名「目遇」、副行「目遇之而成色 · v{{ appVersion }}」。

### 发布
- **清单 v2 已上线**（`hrk666666/vn-catalog`）：`catalog.3b1000d0.json`，4 部作品 + 2 条公告 + `app` 段（1.0.0，versionCode 1）；`version.json` 指向 v2（`8bb83de5`）。
- **产物**：`phone_app/build/app/outputs/flutter-apk/app-release.apk`（60.7 MB，白底新图标，`apksigner` SHA-256 `405c8fcd…f711`）；`vn-engine/dist/*/com.hrk.vn.band.release.26.6.1.*.rpk` 6/6（全 `.jsc`、官方签名、新 `logo.png`）。
- **遗留**：清单中 `app.url` 与 4 条 `packageUrl` 仍为 `pan.quark.cn/s/PLACEHOLDER-*`，替换为真实分享链接后重跑 `catalog/scripts/publish.py --push` 即可。

## 26.6.1（发布：公告与更新 / 官方签名 + JSC）

### 新增（手机端公告与更新）
- **清单协议扩展**：`catalog.<hash8>.json` 顶层新增可选 `notices` 与 `app` 两段，旧清单缺省时客户端行为不变。
  - `notices[]`：`id`、`title`、`body`（Markdown）、`level`（`info/important/critical`）、`publishedAt`、`pinned`、`minVersionCode/maxVersionCode`、`buttons[{label,action,url,style}]`；`action` 限定 `link / browse / update / dismiss / snooze / copy`。
  - `app`：应用包名、`versionName`、`versionCode`、更新说明（Markdown）、下载外链（网盘）、`minSupportedVersionCode`（低于该值强制更新）。
  - `catalog/scripts/publish.py` 校验同步扩展：公告 id 格式与唯一性、标题必填、按钮 `action=link` 必须为 http(s) 外链、`app.versionCode` 正整数、`app.url` 为 http(s)、`minSupportedVersionCode ≤ versionCode`。
- **公告中心与详情**：列表（置顶优先、未读标记、时间）、详情（轻量 Markdown 渲染：标题/列表/引用/代码/链接/强调，进入即记已读）、按钮完全由清单自定义。
- **更新与启动闸门**：首帧后约 700ms 静默检查；强制更新（`minSupportedVersionCode > 当前 versionCode`）不可关闭；非强制更新支持「稍后 24 小时」「忽略该版本」；未读公告弹窗先于更新弹窗。
- **设置入口**：设置页新增「公告与消息」（未读红点）与「更新与关于」；关于页含检查更新、更新日志、前往网盘下载、忽略/恢复版本、自动检查开关。
- **状态落盘**：`<appDocs>/vn/state/app_state.json`（`readNotices / snoozedUntil / skippedVersionCode / autoCheckUpdate / noticeEnabled / lastCheckAt`）。
- **默认数据**：`tools/legacy/app_release.json`（app + notices），由 `tools/legacy/catalog.py` 合并进清单；`tools/legacy/test_legacy.py` 增加协议校验用例。

### 变更（构建与签名）
- **手环 rpk 官方工具签名**：一律走 `aiot release`（`RPK Sig Block 42`，包内 `META-INF/CERT` 为发布证书 DER），不再使用测试密钥替换产物。
- **全机型 JSC**：`@aiot-toolkit/jsc@1.0.10` + `quickapp.config.js` 的 `cli.enableJsc: true`，`tools/build-device.js --release` 显式追加 `--enable-jsc`；6 机型产物均为 `app.jsc` + `pages/**/*.jsc`，无明文 `.js`。
- **统一发布证书**：手环 `sign/private.pem` + `sign/certificate.pem` 与手机 APK 同证书，APK 证书 SHA-256 与手环证书 DER 一致（`405c8fcd…f711`），真机互联可校验同一签名。

### 修复（手机端联网与交付前自检）
- **release APK 所有网络请求被拒绝**：Flutter 模板只在 debug/profile 清单声明 `INTERNET`，`android/app/src/main/AndroidManifest.xml` 未声明，release 合并后无联网权限。已在主清单补 `<uses-permission android:name="android.permission.INTERNET"/>`，并补 `VIEW http/https` 的 `<queries>` 供 `url_launcher` 打开网盘外链；`aapt2 dump permissions` 验证入包。
- **Linux 桌面卡在「加载中」**：`getApplicationDocumentsDirectory()` 在缺 `xdg-user-dir` 的环境不返回。新增 `lib/core/app/app_dirs.dart::resolveAppDocsDir()`：移动端仍走 `path_provider`，桌面改用 `$XDG_DATA_HOME/vn_phone`。
- **新增交付前 Linux 自检**：`phone_app/integration_test/selfcheck_test.dart`，在 Linux 桌面 app 进程中跑两条链路（真实外网拉线上清单、本地假仓库全流程：公告弹窗 → 4 作品列表 → 详情 → 设置/关于）；`test/android_manifest_test.dart` 断言主清单权限，防回归。
- **已知构建坑**：跑完集成测试后 `GeneratedPluginRegistrant.java` 会带上 dev 依赖 `integration_test`，随后 `flutter build apk --release --no-pub` 会因注册表未重建而编译失败；release 构建不要加 `--no-pub`（或先删该生成文件）。

## 26.6.1（存档槽粒度同步）

### 新增（手机端存档管理 / 画廊）
- **存档槽命令**（`src/utils/gamefile.js`，tag `file`）：
  - `get_save_index {gameId}` → `save_index {gameId, slots:[meta|null × 8]}`（只读 `s/index.json`，<1KB，不含 gameState）；
  - `get_save_slot {gameId,index}` → `save_slot {gameId,index,entry}`（按需读 `s/<n>.json`）；
  - `set_save_slot {gameId,index,entry}` → `success`（entry 为 null 即清除该槽）；
  - `delete_save_slot {gameId,index}` → `success`；槽号越界回 `error`。
- **测试**：`tests/protocol-test.mjs` 新增存档槽粒度用例（27/27）。

## 26.6.1（外置内容包 v2）

### 变更（多游戏支持，单游戏硬编码清除）
- **旧包转换流水线**：`tools/legacy/` 将四部旧单游戏包（千恋＊万花 / GalGod / 星空列车 / 男娘恋爱物语）转为统一格式 `res/game.txt` + `res/scn/*.txt` + `res/{bg,ch,ev,sd,audio}/`；`Sanoba-Witch-MiBand-10` 与 `engine-senren` 内容相同，去重不重复转换。转换结果：senren-banka 922 文件 / 112 场景，galgod-band 157 / 29，starry-sky 545 / 17，nikoyuri 75 / 13。
- **资源路径动态化**：`ResourceManager` 支持 `{base, dirs, ext}`（`dirs.sd="ev"`、`ext.ev="jpg"`、`ext.ch="jpg"` 等旧包差异全部由 `game.txt` 自描述），`uri()` 统一拼 URI；`game.ux` 背景 / 三立绘 / EV / SD 不再硬编码 `/common/...`，改经 `adapter.resourceUri(type, name)`。
- **结局与隐藏线配置化**：`ScriptRuntime` 从 `game.txt` 读 `clearLines` / `hiddenOptionJumps`，缺省回退千恋内置表；旧包跨作品残留（星空列车的千恋结局表）转换时按剧本内容过滤，可由 `games.json` 显式覆盖。
- **后日谈配置化**：`afterstory.ux` / `menu.ux` 读 `game.txt` 的 `afterStories`（无则隐藏入口并显示"本作暂无后日谈"）；通关标记键统一为 `<gameId>::qlwh_clears`。
- **gameId 透传修复**：游戏页 → 存档页 / 后日谈路由补传 `gameId`（此前丢失导致始终读写 `__default__`）。
- **adapter base 优先级修复**：`aiotAdapter` 显式传入的 `base` 不再被 `game.txt.resources.base` 覆盖（`explicitBase` 标记，`useGame(nextGameId, nextBase)` 同步更新）。
- **分发清单**：`catalog/source/catalog.json` 新增 4 条（封面来自 Steam 商店 600×900 胶囊图，转 480×640 WebP；`meta.<hash8>.json` 内容寻址；`packageUrl` 为夸克网盘占位外链）。`publish.py --check` 通过，待真实外链与推送。
- **测试**：新增 `tests/content-package-test.mjs` 22 例（资源 URI 规则 + 四包契约 / 全部节点可达 / 后日谈索引 / 真实 `createVnEngine` 加载推进）；`tools/legacy/test_legacy.py` 13 例；`tools/legacy/verify_release.py` 逐包真实解密比对；`phone_app/test/legacy_packages_test.dart` 4 例（真实 `.vpkg` 导入手机仓库）。
- **文档**：新增 `docs/CONTENT_PACKAGE.md`（格式 v2 字段表、URI 规则、旧→新映射）；`docs/ENGINE_REWRITE.md` 追加 §十 外置内容包适配。

## 26.6.1（布局 v2）

### 变更（命名与存储，为性能与辨识度服务）
- **包名**：`com.hrk.vngame.band` → `com.hrk.vn.band`（APK 与 rpk 同步，interconnect 仍要求完全一致）。
- **存储根收拢**：`internal://files/games/` 与 `internal://files/vnengine/kv/` 统一到 `internal://files/vn/`（`kv/`、`lib.json`、`g/<id>/…`）。
- **存档拆分**：单文件 `saves.json`（8 槽整读整写）拆为 `s/<n>.json` + `s/index.json`（仅元信息）；自动存档写放大从"整 8 槽重写"降到"写 1 槽 + <1KB 索引"，存档列表只读索引，读档按需读单槽。新增 `getSaveIndex / getSaveSlot`，`setSaveSlot / deleteSaveSlot` 改为单槽落盘。
- **游戏文件目录**：`content/` → `res/`；内容索引 `index.json` → `meta.json`；进度 `progress.json` → `p.json`。
- **分发仓库**：`vn-games-catalog` → `vn-catalog`。
- v1 布局数据不迁移（项目未发布）；旧 `internal://files/games/` 残留需手工清或随卸载清除。

## 1.3.2（2026-10-01）

### 新增（二周目机制）
- **通关记录**：每条主线打到结局后自动记录通关（存储持久化）。
- **隐藏线解锁**：小春 / 芦花线入口选项首周目置灰（不可选），通关任意 1 条主线后解锁可选。
- **后日谈**：主菜单新增"后日谈"入口；通关对应主线后解锁该线的后日谈章节（结局后的延续剧情，如芳乃线婚后日常、蕾娜线蜜月），播完自动返回主页。

### 修复
- （无）

## 1.3.1（2026-10-01）

### 修复
- **快进/跳到下一个选项导致线路连播**：快进逻辑（`跳到下一个选项`）此前会跳过剧本里的全部跳转节点，包括结局判定（gameend）。用户在芳乃线结局前使用快进后，游戏不结束、按顺序连播下一条线（"芳乃的剧情完了又是茉子"）。修复后快进遇结局节点立即结束、遇路由节点正常执行跳转，三条防串线回归用例（快进走芳乃线正确结束于芳乃结局块、不进入茉子线）已验证。

## 1.3.0（2026-10-01）

### 修复
- **手环 9 / 9 Pro 点击开始游戏设备必然重启**：引擎适配器在模块顶层无条件加载 `@app-module/system.audio`，手环 9 / 9 Pro 固件不存在该模块，进入游戏页 import 阶段即求值异常，应用级 try-catch 覆盖不到，系统兜底重启。已移除 audio 模块加载（手环均无扬声器，BGM 本就无声），file / storage / prompt / vibrator 改回标准 import（上游 9 Pro 原生版验证过的方式）。三个分支（main / pro / auto）同步修复。

## 1.2.0（2026-09-30）

### 修复
- **线路死路由**：修复共通线分岐后芳乃线、蕾娜线无法进入的问题。
  - 上游数据把钓鱼支线结尾（页 5925）错误配置为直接跳合流点，跳过了中间的选项页 5926（「就是不行 / 既然你都这么说了……」），导致判定芳乃线、蕾娜线的关键标记从未被设置。
  - 移除该错误跳转后，钓鱼支线正常进入 5926 选项，芳乃线、蕾娜线恢复可达。
- **蕾娜线入口错误**：蕾娜线入口原被错误指向共通线中段场景（安晴讨论会），进入后按顺序播放会在丛雨线结局结束，蕾娜线实际不可达；已修正为蕾娜线第 4 章开头（山中战斗）。
- 现在六条线路（芳乃 / 茉子 / 丛雨 / 蕾娜 / 小春 / 芦花）各自独立进入、各自独立结束，不再共用一条顺序路线。

## 1.1.0（2026-09-30）

### 修复
- **屏幕亮度**：进入游戏不再强制把系统亮度拉高；普通模式保持用户原亮度，低亮度模式（30）只在开启时生效，关闭低亮度或离开游戏时恢复进入前的亮度，同时正确关闭常亮。
- **确认弹窗布局**：重开游戏、跳到下一选项、读取/删除存档等二次确认弹窗，标题与正文加宽度约束，长文本正常换行，不再与按钮挤在同一行。

### 适配
- **Pro 分支**（包名 `com.hrk.qlwh.bandp`）：新增小米手环 10 Pro / 9 Pro / 8 Pro（336×480 方屏）适配，五个页面增加方屏媒体查询规则，菜单与底部 UI 完整落屏。
- **auto 分支**（包名 `com.hrk.qlwh.bandauto`）：自适应测试版，一个安装包通过官方媒体查询适配胶囊屏（手环 9/10）与方屏（9 Pro/10 Pro）手环；图片经 object-fit cover 自适应铺满。

## 1.0.0

### 移植
- 《千恋＊万花》（SAGA PLANETS 全年龄恋爱 ADV）移植至小米 Vela 穿戴设备，完整剧本 112 场景、背景 92 张、立绘 141 张、事件图 570 张。
- 包名 `com.hrk.qlwh.band`（main，手环 10 胶囊屏）。

### 修复
- 立绘显示不完整（只露出腿部）问题：141 张立绘统一压至 480 高。
- 读档（从上次开始）偶发只有立绘没有背景：背景图加载失败后强制重刷。
- 事件图（CG）显示时立绘仍残留、图层混乱：CG 显示时清空立绘槽位。
- 新游戏首屏背景保护、跨场景加载清理事件图状态。
- 首页背景错误（原为其他游戏标题画面）：重新生成《千恋＊万花》风格鸟居樱花背景。

### 其他
- 应用图标（圆形）、关于页作者 `hrk_`、协议与版权说明。
- 本地构建、已签名、JSC 字节码。
