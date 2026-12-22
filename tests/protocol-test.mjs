/**
 * protocol-test.mjs — 手环端 interconnect 接收协议测试（Node 环境，无需真机）
 *
 * 运行： node tests/protocol-test.mjs
 *
 * 原理：与 run-tests.mjs 相同——把 src/utils 下的传输相关 .js 复制为
 * tests/_esm/*.mjs（改写 import 路径与 @system.* 为本目录内存 mock），
 * 验证的是引擎原文件逻辑。
 *
 * 覆盖：
 *   __hs__ 握手（0→1→2 计数、版本门槛、versionName 回带）
 *   startGameTransfer → ready.have 增量判断
 *   file_chunk 幂等（重复分片）、乱序拒绝、跨文件 / 越权路径拒绝
 *   file_complete 字节数校验、索引节流落盘
 *   transfer_complete 更新游戏库、清理旧版本残留（stale）
 *   get_game_files / get_game_progress / set_game_progress / delete_game / get_storage_info
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, "..")
const UTILS = path.join(ROOT, "src", "utils")
const ESM_DIR = path.join(__dirname, "_esm")

fs.mkdirSync(ESM_DIR, { recursive: true })

// ---------- 内存 mock：@system.file ----------
const SYSFILE = `
const files = new Map()
const dirs = new Set()

function norm(uri) {
  const u = String(uri)
  if (u.indexOf('internal://files/') !== 0 && u !== 'internal://files') {
    throw Object.assign(new Error('bad uri: ' + u), { code: 202 })
  }
  return u.replace(/\\/+$/, '')
}

function addDir(u) {
  const parts = u.split('/')
  for (let i = 3; i <= parts.length; i++) {
    dirs.add(parts.slice(0, i).join('/'))
  }
}

function ensureParent(u) {
  const idx = u.lastIndexOf('/')
  if (idx > 0) addDir(u.slice(0, idx))
}

export const __fs = {
  files,
  dirs,
  reset() { files.clear(); dirs.clear() },
  readText(uri) {
    const u = norm(uri)
    if (!files.has(u)) return null
    return new TextDecoder().decode(files.get(u))
  },
  bytes(uri) {
    return files.get(norm(uri)) || null
  }
}

export default {
  readText({ uri, success, fail }) {
    const u = norm(uri)
    if (!files.has(u)) return fail && fail({}, 301)
    success && success({ text: new TextDecoder().decode(files.get(u)) })
  },
  writeText({ uri, text, append, success, fail }) {
    const u = norm(uri)
    ensureParent(u)
    const add = new TextEncoder().encode(text == null ? '' : String(text))
    if (append && files.has(u)) {
      const old = files.get(u)
      const next = new Uint8Array(old.length + add.length)
      next.set(old, 0)
      next.set(add, old.length)
      files.set(u, next)
    } else {
      files.set(u, add)
    }
    success && success()
  },
  writeArrayBuffer({ uri, buffer, append, success, fail }) {
    const u = norm(uri)
    ensureParent(u)
    const add = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
    if (append && files.has(u)) {
      const old = files.get(u)
      const next = new Uint8Array(old.length + add.length)
      next.set(old, 0)
      next.set(add, old.length)
      files.set(u, next)
    } else {
      files.set(u, new Uint8Array(add))
    }
    success && success()
  },
  access({ uri, success, fail }) {
    const u = norm(uri)
    if (files.has(u) || dirs.has(u)) return success && success()
    fail && fail({}, 300)
  },
  mkdir({ uri, recursive, success, fail }) {
    const u = norm(uri)
    addDir(u)
    success && success()
  },
  delete({ uri, success, fail }) {
    const u = norm(uri)
    if (files.has(u)) {
      files.delete(u)
      return success && success()
    }
    if (dirs.has(u)) {
      dirs.delete(u)
      return success && success()
    }
    fail && fail({}, 300)
  },
  rmdir({ uri, recursive, success, fail }) {
    const u = norm(uri)
    for (const key of Array.from(files.keys())) {
      if (key === u || key.indexOf(u + '/') === 0) files.delete(key)
    }
    for (const key of Array.from(dirs)) {
      if (key === u || key.indexOf(u + '/') === 0) dirs.delete(key)
    }
    success && success()
  },
  list({ uri, success }) {
    const u = norm(uri)
    const fileList = []
    for (const key of files.keys()) {
      if (key.indexOf(u + '/') === 0) fileList.push({ uri: key })
    }
    success && success({ fileList })
  },
  get({ uri, success, fail }) {
    const u = norm(uri)
    if (!files.has(u)) return fail && fail({}, 301)
    success && success({ length: files.get(u).length, uri: u })
  }
}
`

// ---------- 内存 mock：@system.device ----------
const SYSDEVICE = `
export default {
  getInfo({ success }) { success && success({ product: 'Xiaomi Smart Band 8 Pro' }) },
  getTotalStorage({ success }) { success && success({ totalStorage: 128 * 1024 * 1024 }) },
  getAvailableStorage({ success }) { success && success({ availableStorage: 100 * 1024 * 1024 }) }
}
`

// ---------- 内存 mock：@system.interconnect ----------
const SYSINTERCONN = `
export const bus = {
  sent: [],
  handler: null,
  onopen: null,
  onclose: null,
  onerror: null,
  reset() { this.sent = []; this.handler = null; this.onopen = null; this.onclose = null; this.onerror = null }
}

export function phoneSend(obj) {
  if (bus.handler) bus.handler({ data: JSON.stringify(obj) })
}

export default {
  instance() {
    return {
      set onmessage(fn) { bus.handler = fn },
      get onmessage() { return bus.handler },
      set onopen(fn) { bus.onopen = fn },
      get onopen() { return bus.onopen },
      set onclose(fn) { bus.onclose = fn },
      set onerror(fn) { bus.onerror = fn },
      send({ data, success, fail }) {
        bus.sent.push(data)
        success && success()
      },
      getReadyState({ success }) { success && success({ status: 1 }) },
      diagnosis({ success }) { success && success({ status: 0 }) },
      close() {}
    }
  }
}
`

fs.writeFileSync(path.join(ESM_DIR, "sysfile.mjs"), SYSFILE, "utf-8")
fs.writeFileSync(path.join(ESM_DIR, "sysdevice.mjs"), SYSDEVICE, "utf-8")
fs.writeFileSync(path.join(ESM_DIR, "sysinterconn.mjs"), SYSINTERCONN, "utf-8")

// ---------- 复制被测源码为 .mjs ----------
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "src", "manifest.json"), "utf-8"))
fs.writeFileSync(
  path.join(ESM_DIR, "manifest.mjs"),
  `export const versionCode = ${manifest.versionCode}\nexport const versionName = ${JSON.stringify(manifest.versionName)}\n`,
  "utf-8"
)

const COPY = [
  "XiaomiError.js",
  "runAsyncFunc.js",
  "storageUtils.js",
  "gameStorage.js",
  "gamefile.js",
  "interconn.js",
  "handshake.js"
]
for (const name of COPY) {
  let code = fs.readFileSync(path.join(UTILS, name), "utf-8")
  code = code.replace(/from\s+['"]@system\.file['"]/g, "from './sysfile.mjs'")
  code = code.replace(/from\s+['"]@system\.device['"]/g, "from './sysdevice.mjs'")
  code = code.replace(/from\s+['"]@system\.interconnect['"]/g, "from './sysinterconn.mjs'")
  code = code.replace(/from\s+['"]\.\/XiaomiError['"]/g, "from './XiaomiError.mjs'")
  code = code.replace(/from\s+['"]\.\.\/manifest\.json['"]/g, "from './manifest.mjs'")
  code = code.replace(/from\s+['"](\.\/[^'"]+?)\.js['"]/g, 'from "$1.mjs"')
  fs.writeFileSync(path.join(ESM_DIR, name.replace(/\.js$/, ".mjs")), code, "utf-8")
}

const { __fs } = await import("./_esm/sysfile.mjs")
const { bus, phoneSend } = await import("./_esm/sysinterconn.mjs")
const { default: InterHandshake } = await import("./_esm/handshake.mjs")
const { default: gamefile } = await import("./_esm/gamefile.mjs")
const storage = await import("./_esm/gameStorage.mjs")

// ---------- 测试运行器 ----------
let passed = 0
let failed = 0
const failures = []

async function test(name, fn) {
  try {
    await fn()
    passed++
    console.log("  ✓ " + name)
  } catch (e) {
    failed++
    failures.push({ name, err: e })
    console.log("  ✗ " + name + " → " + (e && e.message))
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || "assert failed")
}
function eq(a, b, msg) {
  if (a !== b) throw new Error((msg || "eq") + `: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`)
}
function deepEq(a, b, msg) {
  const sa = JSON.stringify(a)
  const sb = JSON.stringify(b)
  if (sa !== sb) throw new Error((msg || "deepEq") + `: expected ${sb}, got ${sa}`)
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function lastSent() {
  return bus.sent[bus.sent.length - 1]
}

function fileTagMsg(stat, payload) {
  bus.sent = []
  phoneSend(Object.assign({ tag: "file", stat }, payload || {}))
}

/** 手机端按 chunkSize 发完一个文件（返回 file_saved 回执） */
async function sendWholeFile(gameId, relPath, bytes, chunkSize) {
  const total = Math.max(1, Math.ceil(bytes.length / chunkSize))
  for (let chunk = 0; chunk < total; chunk++) {
    const slice = bytes.slice(chunk * chunkSize, (chunk + 1) * chunkSize)
    fileTagMsg("file_chunk", {
      path: relPath,
      chunk,
      totalChunks: total,
      data: Buffer.from(slice).toString("base64")
    })
    await tick()
    const reply = lastSent()
    assert(reply && reply.type === "file_chunk_received", "分片回执缺失: " + JSON.stringify(reply))
  }
  fileTagMsg("file_complete", { path: relPath, size: bytes.length })
  await tick()
  return lastSent()
}

// ---------- 初始化手环端 ----------
__fs.reset()
bus.reset()
const hs = new InterHandshake()
const connfile = hs.register(gamefile)

function setupHandshaked() {
  phoneSend({ tag: "__hs__", count: 0, version: 260600, versionName: "26.6.1" })
  return tick().then(() => {
    phoneSend({ tag: "__hs__", count: 1, version: 260600, versionName: "26.6.1" })
    return tick()
  })
}

console.log("\n[握手 __hs__]")

await test("手机 version 过低（<126430）→ 不回包且标记不兼容", async () => {
  bus.sent = []
  const before = hs.incompatible
  phoneSend({ tag: "__hs__", count: 0, version: 100000, versionName: "V10.0.0" })
  await tick()
  eq(bus.sent.length, 0, "不应回包")
  assert(hs.incompatible && hs.incompatible.reason === "phone_too_old", "应标记不兼容")
  assert(before === null || before === undefined, "初始应无不兼容标记")
  eq(hs.connected, false, "不应握手成功")
  // 清理不兼容标记，后续用例用正常版本
  hs.incompatible = null
})

await test("count 0 → 回 count 1，带 version/versionName；count 1 → 握手成功并回 count 2", async () => {
  bus.sent = []
  phoneSend({ tag: "__hs__", count: 0, version: 260600, versionName: "26.6.1" })
  await tick()
  eq(bus.sent.length, 1, "应回 1 包")
  const ack = bus.sent[0]
  eq(ack.tag, "__hs__")
  eq(ack.count, 1)
  eq(ack.version, manifest.versionCode)
  eq(ack.versionName, manifest.versionName)
  eq(hs.connected, false, "count 0 时尚未握手成功")

  bus.sent = []
  phoneSend({ tag: "__hs__", count: 1, version: 260600, versionName: "26.6.1" })
  await tick()
  eq(hs.connected, true, "count 1 应握手成功")
  eq(bus.sent.length, 1)
  eq(bus.sent[0].count, 2)
})

await test("count 2 → 不再回包（最多三次，防互刷）", async () => {
  bus.sent = []
  phoneSend({ tag: "__hs__", count: 2, version: 260600, versionName: "26.6.1" })
  await tick()
  eq(bus.sent.length, 0, "next=3 不应回包")
})

await test("未知 tag / 坏包不崩溃", async () => {
  bus.handler({ data: "{not json" })
  bus.handler({ data: JSON.stringify({ tag: "unknown", a: 1 }) })
  await tick()
  eq(hs.connected, true)
})

await setupHandshaked()

console.log("\n[传输会话 startGameTransfer / file_chunk / file_complete / transfer_complete]")

const GAME_ID = "sample-game"
const TEXT_BYTES = new TextEncoder().encode("hello world")
const IMG_BYTES = new Uint8Array(3000)
for (let i = 0; i < IMG_BYTES.length; i++) IMG_BYTES[i] = i % 251

const FILES = [
  { path: "game.txt", size: TEXT_BYTES.length, blake3: "h-text" },
  { path: "bg/a.img", size: IMG_BYTES.length, blake3: "h-img" }
]

await test("清单为空 / 越权路径 / 非法 gameId 均被拒", async () => {
  fileTagMsg("startGameTransfer", { gameId: GAME_ID, files: [] })
  await tick()
  eq(lastSent().type, "error")

  fileTagMsg("startGameTransfer", { gameId: GAME_ID, files: [{ path: "../evil", size: 1, blake3: "x" }] })
  await tick()
  eq(lastSent().type, "error")

  fileTagMsg("startGameTransfer", { gameId: "a/b", files: FILES })
  await tick()
  eq(lastSent().type, "error")

  fileTagMsg("startGameTransfer", { gameId: GAME_ID, files: [{ path: "saves.json", size: 1, blake3: "x" }], fileIndices: [] })
  await tick()
  // saves.json 本身路径合法（在 content/ 下），但写不到游戏根目录
  eq(lastSent().type, "ready")
})

await test("startGameTransfer → ready（count/have/usage）", async () => {
  fileTagMsg("startGameTransfer", { gameId: GAME_ID, title: "样例游戏", versionCode: 3, files: FILES })
  await tick()
  const ready = lastSent()
  eq(ready.type, "ready")
  eq(ready.count, 2)
  deepEq(ready.have, [])
  eq(ready.gameId, GAME_ID)
  // 128MB 总量 - 84MB 保留 - 28MB 已用 = 16MB
  eq(ready.usage, 16 * 1024 * 1024)
  eq(ready.product, "Xiaomi Smart Band 8 Pro")
})

await test("file_chunk 分片落盘 + 重复分片幂等", async () => {
  // 同一文件先传两片（8 字节切片），再重复第一片
  const total = Math.ceil(TEXT_BYTES.length / 4)
  const part = (n) => Buffer.from(TEXT_BYTES.slice(n * 4, (n + 1) * 4)).toString("base64")

  fileTagMsg("file_chunk", { path: "game.txt", chunk: 0, totalChunks: total, data: part(0) })
  await tick()
  eq(lastSent().type, "file_chunk_received")
  eq(lastSent().chunk, 0)

  // 重复第一片：幂等回执，不应再写
  fileTagMsg("file_chunk", { path: "game.txt", chunk: 0, totalChunks: total, data: part(0) })
  await tick()
  eq(lastSent().type, "file_chunk_received")
  eq(__fs.bytes("internal://files/vn/g/sample-game/res/game.txt").length, 4, "重复分片不应重复写入")

  // 乱序：应回 error
  fileTagMsg("file_chunk", { path: "game.txt", chunk: 2, totalChunks: total, data: part(2) })
  await tick()
  eq(lastSent().type, "error")

  // 收尾
  for (let n = 1; n < total; n++) {
    fileTagMsg("file_chunk", { path: "game.txt", chunk: n, totalChunks: total, data: part(n) })
    await tick()
    assert(lastSent().type === "file_chunk_received", "分片应回执")
  }
  const bytes = __fs.bytes("internal://files/vn/g/sample-game/res/game.txt")
  deepEq(Array.from(bytes), Array.from(TEXT_BYTES), "落盘内容应与原文件一致")
})

await test("file_complete 字节数不符被拒；正确完成回 file_saved", async () => {
  fileTagMsg("file_complete", { path: "game.txt", size: 999 })
  await tick()
  eq(lastSent().type, "error")

  fileTagMsg("file_complete", { path: "game.txt", size: TEXT_BYTES.length })
  await tick()
  const saved = lastSent()
  eq(saved.type, "file_saved")
  eq(saved.savedCount, 1)
  eq(saved.totalCount, 2)
  eq(saved.progress, 50)
})

await test("未知路径 / 不存在的会话文件被拒", async () => {
  fileTagMsg("file_chunk", { path: "not-in-manifest.txt", chunk: 0, totalChunks: 1, data: "" })
  await tick()
  eq(lastSent().type, "error")
  fileTagMsg("file_complete", { path: "bg/a.img", size: 1 })
  await tick()
  eq(lastSent().type, "error")
})

await test("第二个文件（8KB 分片等效）→ file_saved 100%", async () => {
  const saved = await sendWholeFile(GAME_ID, "bg/a.img", IMG_BYTES, 512)
  eq(saved.type, "file_saved")
  eq(saved.progress, 100)
  deepEq(
    Array.from(__fs.bytes("internal://files/vn/g/sample-game/res/bg/a.img")),
    Array.from(IMG_BYTES)
  )
})

await test("transfer_complete → transfer_finished(complete) + index/library 落盘", async () => {
  fileTagMsg("transfer_complete");
  await tick()
  const finished = lastSent()
  eq(finished.type, "transfer_finished")
  eq(finished.complete, true)
  deepEq(finished.incomplete, [])

  const index = JSON.parse(__fs.readText("internal://files/vn/g/sample-game/meta.json"))
  eq(index.gameId, GAME_ID)
  eq(index.versionCode, 3)
  eq(index.files.length, 2)
  eq(index.totalSize, TEXT_BYTES.length + IMG_BYTES.length)

  const library = JSON.parse(__fs.readText("internal://files/vn/lib.json"))
  const entry = library.games.find((g) => g.id === GAME_ID)
  assert(!!entry, "游戏库应含该游戏")
  eq(entry.fileCount, 2)
  eq(entry.title, "样例游戏")
})

await test("get_game_files 返回已落地清单", async () => {
  fileTagMsg("get_game_files", { gameId: GAME_ID })
  await tick()
  const res = lastSent()
  eq(res.type, "game_files")
  eq(res.files.length, 2)
  eq(res.versionCode, 3)
  const paths = res.files.map((f) => f.path).sort()
  deepEq(paths, ["bg/a.img", "game.txt"])
})

await test("断点续传：同清单再次 startGameTransfer → have 列出已有文件", async () => {
  fileTagMsg("startGameTransfer", { gameId: GAME_ID, title: "样例游戏", versionCode: 3, files: FILES })
  await tick()
  const ready = lastSent()
  eq(ready.type, "ready")
  eq(ready.have.length, 2)
  const havePaths = ready.have.map((f) => f.path).sort()
  deepEq(havePaths, ["bg/a.img", "game.txt"])
  // 清理会话，避免影响后续用例
  fileTagMsg("cancel")
  await tick()
  eq(lastSent().type, "cancel")
})

await test("内容更新：blake3 变化视为过期，需重传", async () => {
  const nextFiles = [
    { path: "game.txt", size: TEXT_BYTES.length, blake3: "h-text-v2" },
    { path: "bg/a.img", size: IMG_BYTES.length, blake3: "h-img-v2" }
  ];
  fileTagMsg("startGameTransfer", { gameId: GAME_ID, title: "样例游戏", versionCode: 4, files: nextFiles })
  await tick()
  const ready = lastSent()
  eq(ready.type, "ready")
  deepEq(ready.have, [], "内容变化的文件不应出现在 have 中")
  const saved = await sendWholeFile(GAME_ID, "game.txt", TEXT_BYTES, 4096)
  eq(saved.type, "file_saved")
  fileTagMsg("transfer_complete")
  await tick()
  const finished = lastSent()
  eq(finished.type, "transfer_finished")
  eq(finished.complete, false)
  deepEq(finished.incomplete, ["bg/a.img"])
})

await test("旧版本残留清理：新清单不含的文件在 transfer_complete 时删除", async () => {
  __fs.reset()
  // 重放一次完整安装
  fileTagMsg("startGameTransfer", { gameId: GAME_ID, title: "样例游戏", versionCode: 3, files: FILES })
  await tick()
  await sendWholeFile(GAME_ID, "game.txt", TEXT_BYTES, 4096)
  await sendWholeFile(GAME_ID, "bg/a.img", IMG_BYTES, 512)
  fileTagMsg("transfer_complete")
  await tick()
  eq(lastSent().complete, true)

  // 新版本只保留 game.txt，且旧 bg/a.img 去掉
  const v4Files = [{ path: "game.txt", size: TEXT_BYTES.length, blake3: "h-text" }]
  fileTagMsg("startGameTransfer", { gameId: GAME_ID, title: "样例游戏", versionCode: 4, files: v4Files })
  await tick()
  const ready = lastSent()
  eq(ready.have.length, 1)
  fileTagMsg("transfer_complete")
  await tick()
  const finished = lastSent()
  eq(finished.complete, true, "清单已全部在索引中，应视为完整")
  eq(__fs.bytes("internal://files/vn/g/sample-game/res/bg/a.img"), null, "旧文件应被清理")
  const index = JSON.parse(__fs.readText("internal://files/vn/g/sample-game/meta.json"))
  eq(index.files.length, 1)
  eq(index.versionCode, 4)
})

console.log("\n[存档 / 库 / 存储 / 删除]")

await test("save 与 progress 读写（get/set_game_progress）", async () => {
  fileTagMsg("get_game_progress", { gameId: GAME_ID })
  await tick()
  let res = lastSent()
  eq(res.type, "game_progress")
  eq(res.progress.scnId, null)
  eq(res.saves.length, 8)

  fileTagMsg("set_game_progress", {
    gameId: GAME_ID,
    progress: { scnId: "001", lineIndex: 120, ts: 1760000000000, bookmarks: [3] },
    saves: [null, { gameState: { line: 120 }, ts: 1760000000000 }]
  })
  await tick()
  eq(lastSent().type, "success")

  fileTagMsg("get_game_progress", { gameId: GAME_ID })
  await tick()
  res = lastSent()
  eq(res.progress.scnId, "001")
  eq(res.progress.lineIndex, 120)
  eq(res.saves[1].gameState.line, 120)
})

await test("存档槽粒度命令（save_index / save_slot / set_save_slot / delete_save_slot）", async () => {
  fileTagMsg("set_save_slot", {
    gameId: GAME_ID,
    index: 3,
    entry: {
      date: "2026-12-20 10:00",
      chapterName: "第三章",
      preview: "……",
      ts: 1760000000000,
      gameState: { line: 5 }
    }
  })
  await tick()
  eq(lastSent().type, "success")

  fileTagMsg("get_save_index", { gameId: GAME_ID })
  await tick()
  let res = lastSent()
  eq(res.type, "save_index")
  eq(res.slots.length, 8)
  eq(res.slots[3].chapterName, "第三章")
  assert(!("gameState" in res.slots[3]), "索引不应含 gameState")
  eq(res.slots[4], null)

  fileTagMsg("get_save_slot", { gameId: GAME_ID, index: 3 })
  await tick()
  res = lastSent()
  eq(res.type, "save_slot")
  eq(res.index, 3)
  eq(res.entry.gameState.line, 5)

  fileTagMsg("get_save_slot", { gameId: GAME_ID, index: 4 })
  await tick()
  eq(lastSent().entry, null)

  fileTagMsg("set_save_slot", { gameId: GAME_ID, index: 3, entry: null })
  await tick()
  eq(lastSent().type, "success")
  fileTagMsg("get_save_index", { gameId: GAME_ID })
  await tick()
  eq(lastSent().slots[3], null)

  fileTagMsg("delete_save_slot", { gameId: GAME_ID, index: 2 })
  await tick()
  eq(lastSent().type, "success")

  fileTagMsg("get_save_slot", { gameId: GAME_ID, index: 8 })
  await tick()
  eq(lastSent().type, "error")
})

await test("get_library 返回游戏库", async () => {
  fileTagMsg("get_library")
  await tick()
  const res = lastSent()
  eq(res.type, "game_library")
  assert(res.games.some((g) => g.id === GAME_ID))
})

await test("get_storage_info 按机型保留量折算 actualAvailable", async () => {
  fileTagMsg("get_storage_info")
  await tick()
  const res = lastSent()
  eq(res.type, "storage_info")
  eq(res.product, "Xiaomi Smart Band 8 Pro")
  eq(res.totalStorage, 128 * 1024 * 1024)
  eq(res.availableStorage, 100 * 1024 * 1024)
  eq(res.reservedStorage, 84 * 1024 * 1024)
  eq(res.actualAvailable, 16 * 1024 * 1024)
})

await test("delete_game 删除目录与书库条目", async () => {
  fileTagMsg("delete_game", { gameId: GAME_ID })
  await tick()
  const res = lastSent()
  eq(res.type, "success")
  eq(__fs.readText("internal://files/vn/g/sample-game/meta.json"), null)
  const library = JSON.parse(__fs.readText("internal://files/vn/lib.json"))
  assert(!library.games.some((g) => g.id === GAME_ID), "库中应移除该游戏")
})

// ------------------------------ 存档布局 v2 ------------------------------
console.log("\n[存档布局 v2：槽文件 + 索引]")

const T_GAME = "store-test"

await test("setSaveSlot 写单槽文件与索引，索引不含 gameState", async () => {
  await storage.setSaveSlot(T_GAME, 3, {
    date: "1/2 03:04",
    chapterName: "第三章",
    preview: "文本...",
    gameState: { scnId: "scn/003.txt", lineIndex: 42, vars: { a: 1 } }
  })
  const slot = JSON.parse(__fs.readText("internal://files/vn/g/store-test/s/3.json"))
  eq(slot.gameState.lineIndex, 42)
  const index = JSON.parse(__fs.readText("internal://files/vn/g/store-test/s/index.json"))
  eq(index.slots.length, 8)
  eq(index.slots[3].chapterName, "第三章")
  assert(!("gameState" in index.slots[3]), "索引不应含 gameState")
  eq(index.slots[2], null)
})

await test("写一个槽不触碰其它槽与整体 saves.json（无 v1 残留文件）", async () => {
  await storage.setSaveSlot(T_GAME, 1, {
    date: "1/2 05:00", chapterName: "第一章", preview: "aaa", gameState: { lineIndex: 1 }
  })
  eq(JSON.parse(__fs.readText("internal://files/vn/g/store-test/s/3.json")).gameState.lineIndex, 42)
  eq(__fs.readText("internal://files/vn/g/store-test/saves.json"), null)
})

await test("getSaveIndex 一次读取返回 8 槽元信息，getSaveSlot 按需读完整条目", async () => {
  const idx = await storage.getSaveIndex(T_GAME)
  eq(idx.length, 8)
  eq(idx[1].chapterName, "第一章")
  eq(idx[3].preview, "文本...")
  const entry = await storage.getSaveSlot(T_GAME, 3)
  eq(entry.gameState.scnId, "scn/003.txt")
  eq(await storage.getSaveSlot(T_GAME, 5), null)
})

await test("deleteSaveSlot 删槽文件并清索引项", async () => {
  await storage.deleteSaveSlot(T_GAME, 1)
  eq(__fs.readText("internal://files/vn/g/store-test/s/1.json"), null)
  const idx = await storage.getSaveIndex(T_GAME)
  eq(idx[1], null)
  eq(idx[3].chapterName, "第三章")
})

await test("越界槽号被拒", async () => {
  let threw = false
  try {
    await storage.setSaveSlot(T_GAME, 8, { date: "", chapterName: "x", preview: "" })
  } catch (e) {
    threw = true
  }
  assert(threw, "槽号 8 应抛错")
})

await test("进度写 p.json，游戏库写 lib.json", async () => {
  await storage.setProgress(T_GAME, { scnId: "scn/003.txt", lineIndex: 42, ts: 123 })
  const p = JSON.parse(__fs.readText("internal://files/vn/g/store-test/p.json"))
  eq(p.scnId, "scn/003.txt")
  eq(p.ts, 123)
  const g = await storage.getProgress(T_GAME)
  eq(g.lineIndex, 42)
})

await test("removeGameFiles 连目录一起清（res / s / p.json 全删）", async () => {
  await storage.removeGameFiles(T_GAME)
  eq(__fs.readText("internal://files/vn/g/store-test/p.json"), null)
  eq(__fs.readText("internal://files/vn/g/store-test/s/index.json"), null)
})

console.log("\n========== 结果 ==========")
console.log(`通过 ${passed} / ${passed + failed}`)
if (failed > 0) {
  for (const f of failures) console.log(`  ✗ ${f.name}: ${f.err && f.err.stack}`)
}
process.exit(failed > 0 ? 1 : 0)
