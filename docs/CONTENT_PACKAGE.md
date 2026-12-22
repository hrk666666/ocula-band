# 内容包格式 v2（外置 `res/` 布局）

> 适用对象：`internal://files/vn/g/<gameId>/res/` 与 `.vpkg` 解压产物。
> 与 `剧本格式规范v1.1.md` 的关系：剧本节点（`scn/*.txt`）仍遵循 v1.1；本文档规定**内容包级配置**（`game.txt`）在多游戏 / 外置存储下的完整约定。

## 1. 目录布局

```
res/
  game.txt            内容包配置（引擎从 resources.base 读取）
  scn/chunk001.txt    剧本节点数组（.txt 存 JSON，沿用 v1.1）
  bg/*                背景
  ch/*                立绘
  ev/*                事件图（含旧包的 SD / 道具 / 画面特效图）
  sd/*                SD 图（部分作品独立目录，见 resources.dirs.sd）
  audio/*             音乐（可选，当前手环固件无音频模块）
```

- `.vpkg` 内的条目路径与 `res/` 下相对路径一一对应（`game.txt`、`scn/...`、`bg/...`）。
- 手机端导入后落到 `<appDocs>/vn/g/<gameId>/res/`，手环端经 `file_chunk` 落到 `internal://files/vn/g/<gameId>/res/`，两端同构。

## 2. `game.txt`

```json
{
  "id": "senren-banka",
  "title": "千恋＊万花",
  "version": "1.3.8",
  "versionCode": 12,
  "engine": { "format": "vn-1.1", "minRuntime": "1.0" },
  "initialState": { "flags": {} },
  "resources": {
    "base": "internal://files/vn/g/senren-banka/res",
    "dirs": { "bg": "bg", "sd": "ev", "ev": "ev", "ch": "ch", "audio": "audio" },
    "ext": { "ch": "jpg", "ev": "jpg" }
  },
  "scenarios": {
    "main": [{ "id": "001", "path": "chunk001.txt" }]
  },
  "routes": {},
  "afterStories": [
    { "name": "芳乃", "scn": "037", "from": 553, "unlock": "芳乃" }
  ],
  "clearLines": { "gameend_yoshinoend": "芳乃" },
  "hiddenOptionJumps": { "*p8424": true }
}
```

### 字段表

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | `[A-Za-z0-9][A-Za-z0-9_.-]{0,63}`；与目录名、`.vpkg` manifest `gameId`、catalog `id` 一致 |
| `title` | 是 | 展示名 |
| `version` / `versionCode` | 建议 | 与 catalog `latestVersion`、`.vpkg` manifest `versionCode` 一致；`versionCode` 单调递增 |
| `engine.format` | 是 | 固定 `"vn-1.1"` |
| `initialState.flags` | 是 | 初始变量表 |
| `resources.base` | 是 | 内置 `/common`；外置 `internal://files/vn/g/<gameId>/res`。**页面/适配器显式传入的 base 优先于该字段**（避免旧包残留 `/common` 覆盖外置根） |
| `resources.dirs` | 是 | 五类资源目录名；缺省 `bg/sd/ev/ch/audio`。旧包 SD 在 `ev/` 时 `sd: "ev"` |
| `resources.ext` | 否 | 每类扩展名覆盖；缺省 `bg=jpg`、`ch=png`、`sd=png`、`audio=mp3`；`ev` 缺省按名称前缀判定（`ev*`→jpg，其余 `sd/ef/画面/アイテム`→png）。全 jpg 的包写 `"ev":"jpg"` |
| `scenarios.main` | 是 | 场景清单 `{id, path}`；`path` 相对 `scn/`，文件必须是 JSON 数组 |
| `routes` | 否 | 场景间路由规则（`flagRoute` / `next`）；缺省 `{}` |
| `afterStories` | 否 | 后日谈表 `{name, scn, from, unlock?}`：从场景 `scn` 的节点索引 `from` 开始播放；`unlock` 为通关名（缺省 `name`）。空数组表示本作无后日谈（菜单隐藏入口） |
| `clearLines` | 否 | 结局目标子串（小写匹配 `[6, target]`）→ 通关名；供后日谈/隐藏线解锁。字段缺省时引擎回退内置千恋默认表（仅兼容内置示例） |
| `hiddenOptionJumps` | 否 | 首周目置灰的选项跳转目标表（`{"*p8424": true}`）；缺省回退内置默认 |

## 3. 资源 URI 解析规则

```
uri(type, name) = <base>/<dirs[type]>/<name>.<ext>
ext = resources.ext[type]（若配置）
    → type=ev 且未配置：name 以 "ev" 开头 ? "jpg" : "png"
    → 默认：bg jpg / ch png / sd png / audio mp3
```

`game.ux` 不再硬编码 `/common/bg/...`：背景、三槽立绘、EV、SD 的 `src` 均由 `aiotAdapter.resourceUri()` 生成，随当前游戏的内容包配置变化。

## 4. 旧 rpk 内容包 → 新内容包

转换脚本：`tools/legacy/convert.py`（配置 `tools/legacy/games.json`）。

| 旧位置 | 处理 |
|---|---|
| `src/common/game.txt` | 规范化重写（补 `version/versionCode/engine/initialState/routes/afterStories/clearLines/hiddenOptionJumps`，`resources.base` 改为外置路径，`dirs/ext` 按实际引用自动推导） |
| `src/common/scn/*.txt`、`bg/ ch/ ev/ sd/ audio/` | 原样复制（保持 vn-1.1 节点与文件名） |
| `src/common/constants.js`、`vibrate.js`、其它 `.js` | 丢弃（引擎自带，非内容） |
| `src/common/images/`、`logo.png`、`title_bg.jpg` | 丢弃（UI 图标/封面，封面另放到 catalog） |
| `constants.js` 的 `AFTER_STORIES` / `AFTER_STORY` | 写入 `game.txt.afterStories`；`label` 形式会扫描剧本定位成 `scn` + `from` |
| `scriptRuntime.js` 的 `END_LINE_NAMES` / `HIDDEN_OPTION_JUMPS` | 写入 `clearLines` / `hiddenOptionJumps`，并**过滤掉剧本里不存在的残留项**（旧引擎跨作品复制粘贴的脏数据） |
| 旧 `afterstory.ux` 的 `clears.indexOf("X")` | 作为该作 `afterStories[*].unlock` |

自动推导的边界（推导失败即抛错，不产出半成品）：

- 每类资源引用必须落在候选目录（`bg→bg`、`ch→ch`、`ev→ev`、`sd→sd|ev`）。
- 同一类型所有引用的目录必须一致（否则无法用单个 `dirs` 表达）。
- 引用名 `*`、空字符串、`fadeout` 节点不视为资源引用。
- 推导完成后按引擎 URI 规则反查每个引用文件必须存在。

## 5. 打包与分发

- `.vpkg`：`cargo run --release --example pack -- --src res --game-id <id> --title <标题> --version-code <n> --key-id k01 --out <out.vpkg>`；口令由内置主密钥按 `vn-pack-v1:<gameId>:<keyId>` 派生（`crypto.rs`），由 `tools/legacy/pack.py` 调用。
- catalog：`tools/legacy/catalog.py` 生成 `games/<id>/cover.<hash8>.webp`（480×640 WebP）、`games/<id>/meta.<hash8>.json`、`source/catalog.json`，并调用 `publish.py --check` 校验。
