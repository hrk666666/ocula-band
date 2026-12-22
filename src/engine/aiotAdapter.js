/**
 * aiotAdapter.js — 小米 Vela 快应用平台适配（多游戏 / 去 storage 化版本）
 *
 * 相对上游的三处关键改造（依据 PLAN_v2/v4）：
 *  1. 去原生 storage：@system.storage 在部分设备兼容有问题，改用
 *     utils/storage.js（@system.file 后端兼容层，签名一致）。
 *  2. 多游戏隔离：storageGet/storageSet 的 key 自动加 "<gameId>::" 前缀，
 *     避免 qlwh_clears 等硬编码键在多游戏间串档。
 *  3. 内容包可写区：readConfig/readScenario 从 <base> 读取（默认 /common
 *     兼容打包内资源；多游戏时由 gameAdapter 传入 internal://files/vn/g/<id>/res）。
 *
 * 音频：手环固件无 @system.audio 模块（官方文档亦无此 API），保持空桩静默跳过。
 * 对外接口不变：readConfig / readScenario / storageGet / storageSet / toast / vibrate / audio
 */

import { ResourceManager } from "./resourceManager.js"
import { findScenario } from "./platformAdapter.js"

import file from "@system.file"
import prompt from "@system.prompt"
import vibrator from "@system.vibrator"
import storage from "../utils/storage.js"

const sysAudio = null

/**
 * @param {Object} [config] 内容包配置（game.txt 解析结果）。默认 null。
 * @param {Object} [opts]
 * @param {string} [opts.gameId] 当前游戏 id，用于键前缀隔离。默认 "__default__"。
 * @param {string} [opts.base]   内容包根路径。默认 "/common"（打包内）。
 *                              动态游戏传 "internal://files/vn/g/<id>/res"。
 * @param {ResourceManager} [resourceManager] 外部注入的资源管理器。
 */
export function createAiotAdapter(config, opts = {}) {
  // 兼容旧调用 createAiotAdapter(config, resourceManager)
  let rm = null
  let gameId = "__default__"
  let base = "/common"
  // 调用方显式传了 base（多游戏外置包）：不允许被 game.txt 里的 resources.base 覆盖，
  // 否则旧内容包残留的 "/common" 会把外置游戏资源路径掰回打包内只读区。
  let explicitBase = false

  if (opts && typeof opts === "object") {
    if (opts.base) { base = opts.base; explicitBase = true }
    if (opts.gameId) gameId = opts.gameId
    if (opts.resourceManager) rm = opts.resourceManager
    // 旧签名：第二参是 ResourceManager 实例
    if (opts.uri && typeof opts.uri === "function") {
      rm = opts
      base = opts.base || base
      explicitBase = !!opts.base
    }
  }
  if (config && config.resources && config.resources.base && !explicitBase) {
    // 内容包自带 base 时以其为准（多游戏包外置场景）
    base = config.resources.base
  }

  function keyOf(key) {
    return `${gameId}::${key}`
  }

  const audio = {
    _endedCb: null,
    play(name, { loop = true } = {}) {
      if (!name || !rm || !sysAudio) return
      sysAudio.src = rm.uri("audio", name)
      sysAudio.loop = loop
      sysAudio.autoplay = true
      sysAudio.play()
    },
    pause() { if (sysAudio) sysAudio.pause() },
    stop() { if (sysAudio) sysAudio.stop() },
    setVolume(v) { if (sysAudio) sysAudio.volume = v },
    onEnded(cb) { if (sysAudio) sysAudio.onended = cb },
    getState() {
      return new Promise((resolve) => {
        if (!sysAudio) { resolve(null); return }
        sysAudio.getPlayState({ success: resolve, fail: () => resolve(null) })
      })
    }
  }

  return {
    config,
    gameId,
    base,

    /** 切换当前游戏上下文（多游戏切换时调用，不必重建 adapter） */
    useGame(nextGameId, nextBase) {
      gameId = nextGameId || gameId
      if (nextBase) { base = nextBase; explicitBase = true }
      this.gameId = gameId
      this.base = base
      // 内容包切换后重置 config 与 ResourceManager，下次 readConfig 重建
      this.config = null
      rm = null
    },

    readConfig() {
      return new Promise((resolve, reject) => {
        file.readText({
          uri: `${base}/game.txt`,
          success: (data) => {
            try {
              const cfg = JSON.parse(data.text)
              this.config = cfg
              const cfgBase = cfg.resources && cfg.resources.base
              if (!explicitBase && cfgBase) base = cfgBase
              this.base = base
              if (!rm) {
                rm = new ResourceManager(Object.assign({}, cfg.resources || {}, { base }))
              } else {
                rm.setBase(base)
              }
              resolve(cfg)
            } catch (e) {
              reject(new Error("game.txt 解析失败"))
            }
          },
          fail: (err, code) => reject(new Error("game.txt 读取失败: " + ((err && err.code) || code || "未知")))
        })
      })
    },

    /** 资源 URI（图片等显示用）：按 game.txt 的 dirs/ext 规则拼绝对路径 */
    resourceUri(type, name) {
      if (!name) return ""
      if (!rm) rm = new ResourceManager({ base })
      return rm.uri(type, name)
    },

    readScenario(scnId) {
      return new Promise((resolve, reject) => {
        const cfg = this.config || config || {}
        const scn = findScenario(cfg, scnId)
        if (!scn) { reject(new Error("未找到场景: " + scnId)); return }
        file.readText({
          uri: `${base}/scn/${scn.path}`,
          success: (data) => {
            try {
              resolve(JSON.parse(data.text))
            } catch (e) {
              reject(new Error("剧本 JSON 解析失败: " + scnId))
            }
          },
          fail: (err, code) => reject(new Error("剧本读取失败: " + ((err && err.code) || code || "未知")))
        })
      })
    },

    storageGet(key) {
      return new Promise((resolve) => {
        storage.get({
          key: keyOf(key),
          success: (data) => resolve(data === undefined ? null : data),
          fail: () => resolve(null),
          complete: () => {}
        })
      })
    },

    storageSet(key, value) {
      return new Promise((resolve) => {
        if (value === "" || value === null || value === undefined) {
          // 兼容层 set 不认空串删除，显式走 delete
          storage.delete({ key: keyOf(key), success: resolve, fail: resolve, complete: resolve })
          return
        }
        storage.set({
          key: keyOf(key),
          value,
          success: resolve,
          fail: resolve,
          complete: resolve
        })
      })
    },

    toast(msg) {
      prompt.showToast({ message: msg, duration: 1500 })
    },

    vibrate(mode = "short") {
      try {
        vibrator.vibrate({ mode })
      } catch (e) { /* 部分设备不支持，忽略 */ }
    },

    audio
  }
}

export default createAiotAdapter
