/**
 * content-package-test.mjs — 转换后的内容包 ↔ 新引擎 一致性测试（Node 环境）
 *
 * 运行： node tests/content-package-test.mjs
 *
 * 验证：
 *   1. ResourceManager 的 base/dirs/ext/EV 前缀规则与旧签名兼容；
 *   2. dist/legacy 下四个转换包（千恋/galgod/星空/男娘）：
 *      - game.txt 字段完整、base 为外置路径、id 与目录一致；
 *      - 每个剧本节点引用的资源按引擎规则生成的 URI 在包内真实存在；
 *      - 用引擎 createVnEngine 实际加载 game.txt + 首个场景，推进到第一句对话；
 *      - afterStories 索引有效、clearLines/hiddenOptionJumps 为对象。
 *
 * dist/legacy 不存在时给出提示并跳过（转换工具见 tools/legacy/convert.py）。
 */

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, "..")
const REPO_ROOT = path.resolve(ROOT, "..")
const ENGINE_SRC = path.join(ROOT, "src", "engine")
const ESM_DIR = path.join(__dirname, "_esm")
const LEGACY_DIR = path.join(REPO_ROOT, "dist", "legacy")

// ---------- 准备：复制引擎模块为 .mjs（与 run-tests.mjs 一致） ----------
fs.mkdirSync(ESM_DIR, { recursive: true })
const MODULES = [
  "variables.js",
  "scriptRuntime.js",
  "saveSystem.js",
  "resourceManager.js",
  "audioManager.js",
  "fxManager.js",
  "platformAdapter.js",
  "index.js"
]
for (const f of MODULES) {
  const srcPath = path.join(ENGINE_SRC, f)
  const dstPath = path.join(ESM_DIR, f.replace(/\.js$/, ".mjs"))
  let code = fs.readFileSync(srcPath, "utf-8")
  code = code.replace(/from\s+["'](\.\/[^"']+)\.js["']/g, 'from "$1.mjs"')
  fs.writeFileSync(dstPath, code, "utf-8")
}

const { ResourceManager } = await import("./_esm/resourceManager.mjs")
const { createVnEngine } = await import("./_esm/index.mjs")

// ---------- 简易测试运行器 ----------
let passed = 0
let failed = 0
const failures = []

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++
      console.log("  ✓ " + name)
    })
    .catch((e) => {
      failed++
      failures.push({ name, error: e })
      console.log("  ✗ " + name)
      console.log("    " + (e && e.message ? e.message : String(e)))
    })
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || "断言失败")
}

function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg || "不相等"}：actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`)
  }
}

// ---------- 1. ResourceManager ----------
console.log("\n[ResourceManager 资源 URI 规则]")

await test("默认约定：bg=jpg / ch=png / sd=png / audio=mp3 / ev 按前缀", () => {
  const rm = new ResourceManager({ base: "/common" })
  assertEqual(rm.uri("bg", "空_青空"), "/common/bg/空_青空.jpg")
  assertEqual(rm.uri("ch", "fn01"), "/common/ch/fn01.png")
  assertEqual(rm.uri("sd", "sd01"), "/common/sd/sd01.png")
  assertEqual(rm.uri("audio", "bgm01"), "/common/audio/bgm01.mp3")
  assertEqual(rm.uri("ev", "ev001"), "/common/ev/ev001.jpg")
  assertEqual(rm.uri("ev", "sd001"), "/common/ev/sd001.png")
  assertEqual(rm.uri("ev", "ef001"), "/common/ev/ef001.png")
  assertEqual(rm.uri("ev", "画面_001"), "/common/ev/画面_001.png")
})

await test("dirs.sd=ev 时 SD 走 ev 目录", () => {
  const rm = new ResourceManager({
    base: "/common",
    dirs: { bg: "bg", sd: "ev", ev: "ev", ch: "ch", audio: "audio" }
  })
  assertEqual(rm.uri("sd", "sd01"), "/common/ev/sd01.png")
})

await test("ext 覆盖：ch=jpg、ev=jpg（星空/男娘差异）", () => {
  const rm = new ResourceManager({
    base: "internal://files/vn/g/starry-sky/res",
    dirs: { bg: "bg", sd: "sd", ev: "ev", ch: "ch", audio: "audio" },
    ext: { ch: "jpg", ev: "jpg" }
  })
  assertEqual(rm.uri("ch", "la01"), "internal://files/vn/g/starry-sky/res/ch/la01.jpg")
  assertEqual(rm.uri("ev", "la_ev01"), "internal://files/vn/g/starry-sky/res/ev/la_ev01.jpg")
  assertEqual(rm.uri("ev", "ev001"), "internal://files/vn/g/starry-sky/res/ev/ev001.jpg")
  assertEqual(rm.uri("bg", "bg01"), "internal://files/vn/g/starry-sky/res/bg/bg01.jpg")
})

await test("旧签名兼容：目录映射直接挂在 config 顶层", () => {
  const rm = new ResourceManager({ base: "/common", sd: "ev", ch: "ch" })
  assertEqual(rm.uri("sd", "sd01"), "/common/ev/sd01.png")
  assertEqual(rm.uri("ch", "fn01"), "/common/ch/fn01.png")
})

await test("setBase 切换外置根", () => {
  const rm = new ResourceManager({ base: "/common" })
  rm.setBase("internal://files/vn/g/demo/res")
  assertEqual(rm.uri("bg", "b"), "internal://files/vn/g/demo/res/bg/b.jpg")
})

await test("scanScript 忽略占位项（* / 空名 / fadeout）并归并 sd 与 ev", () => {
  const rm = new ResourceManager({ base: "/common" })
  const refs = rm.scanScript([
    [2, "bg1"],
    [3, "谁", "话", [["*", "center", "fadeout"], ["", "center", "fadeout"], ["ch1", "center", "fadein"]]],
    [5, "sd01"],
    [5, "la01"],
    [7, "*", "center", "fadeout"],
    [7, "", "center", "fadeout"],
    [7, "ch2", "left", "change"],
    [7, "ch3", "left", "fadeout"]
  ])
  assertEqual(JSON.stringify([...refs.bg]), JSON.stringify(["bg1"]))
  assertEqual(JSON.stringify([...refs.ch].sort()), JSON.stringify(["ch1", "ch2"]))
  assertEqual(JSON.stringify([...refs.sd]), JSON.stringify(["sd01"]))
  assertEqual(JSON.stringify([...refs.ev]), JSON.stringify(["la01"]))
})

// ---------- 2. 转换后的内容包 ----------
console.log("\n[转换后的内容包（dist/legacy）]")

if (!fs.existsSync(path.join(LEGACY_DIR, "report.json"))) {
  console.log("  (跳过) 未找到 dist/legacy/report.json —— 先运行 python3 tools/legacy/convert.py")
} else {
  const report = JSON.parse(fs.readFileSync(path.join(LEGACY_DIR, "report.json"), "utf-8"))
  const gameIds = Object.keys(report.games || {}).sort()
  assert(gameIds.length > 0, "report.json 的 games 为空")

  for (const gid of gameIds) {
    const dir = path.join(LEGACY_DIR, gid, "res")
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, "game.txt"), "utf-8"))

    await test(`${gid}: game.txt 自描述字段完整`, () => {
      assertEqual(cfg.id, gid, "id 与目录名不一致")
      assertEqual(cfg.resources.base, `internal://files/vn/g/${gid}/res`)
      assert(typeof cfg.title === "string" && cfg.title.length > 0, "title 为空")
      assert(typeof cfg.version === "string" && /^\d+\.\d+\.\d+$/.test(cfg.version), "version 非法")
      assert(Number.isInteger(cfg.versionCode) && cfg.versionCode > 0, "versionCode 非法")
      assert(cfg.engine && cfg.engine.format === "vn-1.1", "engine.format 必须为 vn-1.1")
      assert(cfg.initialState && typeof cfg.initialState === "object", "initialState 缺失")
      assert(Array.isArray(cfg.scenarios.main) && cfg.scenarios.main.length > 0, "scenarios.main 为空")
      assert(cfg.clearLines && typeof cfg.clearLines === "object", "clearLines 缺失")
      assert(cfg.hiddenOptionJumps && typeof cfg.hiddenOptionJumps === "object", "hiddenOptionJumps 缺失")
      assert(Array.isArray(cfg.afterStories), "afterStories 缺失")
      // 排除项没有混进内容包
      assert(!fs.existsSync(path.join(dir, "constants.js")), "不应包含 constants.js")
      assert(!fs.existsSync(path.join(dir, "vibrate.js")), "不应包含 vibrate.js")
      assert(!fs.existsSync(path.join(dir, "images")), "不应包含 images/")
    })

    await test(`${gid}: 全部剧本节点引用的资源在包内存在（按引擎 URI 规则）`, () => {
      const rm = new ResourceManager(cfg.resources)
      let checked = 0
      let missing = null
      const missingList = []
      for (const item of cfg.scenarios.main) {
        const scnPath = path.join(dir, "scn", item.path)
        assert(fs.existsSync(scnPath), `场景文件不存在：${item.path}`)
        const data = JSON.parse(fs.readFileSync(scnPath, "utf-8"))
        assert(Array.isArray(data), `剧本不是数组：${item.path}`)
        const refs = rm.scanScript(data)
        for (const type of ["bg", "sd", "ev", "ch"]) {
          for (const name of refs[type]) {
            const uri = rm.uri(type, name)
            if (!uri.startsWith(cfg.resources.base + "/")) {
              missing = { type, name, uri, reason: "URI 不在 base 下" }
              missingList.push(missing)
              continue
            }
            const rel = uri.slice(cfg.resources.base.length + 1)
            checked++
            if (!fs.existsSync(path.join(dir, rel))) {
              missing = { type, name, uri, reason: "文件不存在" }
              if (missingList.length < 5) missingList.push(missing)
            }
          }
        }
      }
      if (missingList.length > 0) {
        throw new Error(
          `发现 ${missingList.length} 处资源按引擎规则无法命中，例如：` +
            missingList.slice(0, 5).map((m) => `${m.type}/${m.name} → ${m.uri}（${m.reason}）`).join("；")
        )
      }
      assert(checked > 0, "未检查到任何资源引用")
    })

    await test(`${gid}: afterStories 的 scn/from 索引有效`, () => {
      for (const a of cfg.afterStories) {
        const item = cfg.scenarios.main.find((s) => s.id === a.scn)
        assert(item, `afterStories 指向不存在的场景：${a.scn}`)
        const data = JSON.parse(fs.readFileSync(path.join(dir, "scn", item.path), "utf-8"))
        assert(Number.isInteger(a.from) && a.from >= 0 && a.from < data.length,
          `afterStories.from 越界：${a.scn}@${a.from}（长度 ${data.length}）`)
      }
    })

    await test(`${gid}: 引擎可加载并推进到第一句对话（资源 URI 命中包内文件）`, async () => {
      const mem = new Map()
      const adapter = {
        config: null,
        base: cfg.resources.base,
        async readConfig() {
          const parsed = JSON.parse(fs.readFileSync(path.join(dir, "game.txt"), "utf-8"))
          this.config = parsed
          return parsed
        },
        async readScenario(scnId) {
          const item = (this.config.scenarios.main || []).find((s) => s.id === scnId)
          if (!item) throw new Error("未找到场景: " + scnId)
          return JSON.parse(fs.readFileSync(path.join(dir, "scn", item.path), "utf-8"))
        },
        async storageGet(key) {
          return mem.has(key) ? mem.get(key) : null
        },
        async storageSet(key, value) {
          if (value === "") mem.delete(key)
          else mem.set(key, value)
        },
        toast() {},
        vibrate() {},
        audio: {
          _endedCb: null,
          play() {}, pause() {}, stop() {},
          setVolume() {}, onEnded(cb) { this._endedCb = cb },
          getState() { return Promise.resolve(null) }
        }
      }

      let state = null
      const engine = await createVnEngine({
        adapter,
        onState: (s) => { state = s },
        options: { saveSlots: 4 }
      })
      assertEqual(engine.config.id, gid)
      assertEqual(engine.resources.base, cfg.resources.base)
      // 清关映射 / 隐藏线入口来自内容包配置（不是千恋的硬编码默认）
      assertEqual(JSON.stringify(engine.runtime.clearLines), JSON.stringify(cfg.clearLines))
      assertEqual(JSON.stringify(engine.runtime.hiddenOptionJumps), JSON.stringify(cfg.hiddenOptionJumps))

      await engine.runtime.load(cfg.scenarios.main[0].id)
      assert(engine.runtime.scnId === cfg.scenarios.main[0].id, "场景未加载")

      // 推进到出现第一句对话（最多 2000 步）
      let steps = 0
      while (!engine.runtime.fullText && !engine.runtime.ended && steps < 2000) {
        engine.runtime.markTextComplete()
        engine.runtime.advance()
        steps++
        await new Promise((r) => setTimeout(r, 0))
      }
      assert(engine.runtime.fullText || engine.runtime.ended, "推进后既无对话也未结束")
      assert(state, "onState 未触发")

      // 当前状态里的资源应能在包内找到
      const rm = new ResourceManager(cfg.resources)
      for (const [type, name] of [["bg", state.bg], ["sd", state.sd], ["ev", state.ev]]) {
        if (!name) continue
        const uri = rm.uri(type, name)
        const rel = uri.slice(cfg.resources.base.length + 1)
        assert(fs.existsSync(path.join(dir, rel)), `当前 ${type} 资源缺失：${uri}`)
      }
      if (state.characters) {
        for (const slot of ["left", "center", "right"]) {
          const c = state.characters[slot]
          if (!c || !c.key) continue
          const uri = rm.uri("ch", c.key)
          const rel = uri.slice(cfg.resources.base.length + 1)
          assert(fs.existsSync(path.join(dir, rel)), `当前 ch 资源缺失：${uri}`)
        }
      }
    })
  }
}

console.log("\n========== 结果 ==========")
console.log(`通过 ${passed} / ${passed + failed}`)
if (failed > 0) {
  console.log("失败用例：")
  for (const f of failures) console.log("  - " + f.name + "：" + (f.error && f.error.message))
  process.exit(1)
}
