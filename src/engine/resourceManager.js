/**
 * resourceManager.js — 资源管理器
 *
 * 平台无关。职责：
 *  - 按内容包配置解析资源 URI（背景/事件图/立绘/音频）
 *  - 从剧本数据扫描资源引用，产出"场景预加载清单"（懒加载/体积治理）
 *  - 提供 URI 归一化接口，UI 层据此渲染 image 组件
 *
 * 内容包 `resources` 约定（多游戏外置包必须能自描述）：
 *   base: "/common"（内置）或 "internal://files/vn/g/<id>/res"（外置）
 *   dirs: { bg, sd, ev, ch, audio }  各类资源的目录名（旧包 sd 可能在 ev 目录）
 *   ext:  { bg, ch, ev, sd, audio }  可选，覆盖默认扩展名；
 *         未给出时：bg=jpg、ch=png、sd=png、audio=mp3；
 *         ev 未给出时按名称前缀判定（ev 前缀 → jpg，其余 sd/ef/画面 前缀 → png），
 *         全 jpg 的包（如星空列车 ev 任意前缀）用 ext.ev="jpg" 显式指定。
 */

export const RES_TYPES = {
  bg: { dir: "bg", ext: "jpg" },
  sd: { dir: "sd", ext: "png" },
  ev: { dir: "ev", ext: null }, // 未指定 ext.ev 时按名称前缀判定
  ch: { dir: "ch", ext: "png" },
  audio: { dir: "audio", ext: "mp3" }
}

const DEFAULT_DIRS = { bg: "bg", sd: "sd", ev: "ev", ch: "ch", audio: "audio" }
const DIR_KEYS = Object.keys(DEFAULT_DIRS)

export class ResourceManager {
  /**
   * @param {Object} config 内容包 `resources` 配置（也兼容旧签名：直接传目录映射
   *   `{ base, bg, sd, ev, ch, audio }`）：
   *   { base, dirs: {bg,sd,ev,ch,audio}, ext: {bg,ch,ev,sd,audio} }
   */
  constructor(config = {}) {
    const cfg = config && typeof config === "object" ? config : {}
    this.base = typeof cfg.base === "string" && cfg.base ? cfg.base : "/common"

    const dirs = { ...DEFAULT_DIRS }
    if (cfg.dirs && typeof cfg.dirs === "object") {
      for (const key of DIR_KEYS) {
        if (typeof cfg.dirs[key] === "string" && cfg.dirs[key]) dirs[key] = cfg.dirs[key]
      }
    } else {
      // 旧签名：目录映射直接挂在 config 顶层
      for (const key of DIR_KEYS) {
        if (typeof cfg[key] === "string" && cfg[key]) dirs[key] = cfg[key]
      }
    }
    this.dirs = dirs

    const ext = {}
    if (cfg.ext && typeof cfg.ext === "object") {
      for (const key of DIR_KEYS) {
        if (typeof cfg.ext[key] === "string" && cfg.ext[key]) ext[key] = cfg.ext[key]
      }
    }
    this.ext = ext
  }

  /** 切换内容包根路径（多游戏 / 外置包场景） */
  setBase(base) {
    if (typeof base === "string" && base) this.base = base
  }

  /** 某类资源取扩展名：显式 ext → ev 前缀规则 → 默认 */
  extOf(type, name) {
    if (this.ext[type]) return this.ext[type]
    if (type === "ev") return String(name || "").startsWith("ev") ? "jpg" : "png"
    const t = RES_TYPES[type] || RES_TYPES.bg
    return t.ext || "jpg"
  }

  /** 资源 URI：uri("bg", "空_青空") -> "<base>/bg/空_青空.jpg" */
  uri(type, name) {
    const t = RES_TYPES[type] || RES_TYPES.bg
    const dir = this.dirs[type] || t.dir
    return `${this.base}/${dir}/${name}.${this.extOf(type, name)}`
  }

  /** 剧本内引用（供预加载清单） */
  scanScript(scriptData) {
    const refs = { bg: new Set(), sd: new Set(), ev: new Set(), ch: new Set(), audio: new Set() }
    if (!Array.isArray(scriptData)) return refs
    for (const node of scriptData) {
      if (!Array.isArray(node)) continue
      const t = node[0]
      switch (t) {
        case 2: // 背景
          if (node[1]) refs.bg.add(node[1])
          break
        case 3: // 对话内立绘
          if (Array.isArray(node[3])) {
            for (const item of node[3]) {
              if (Array.isArray(item) && item[0] && item[0] !== "*") refs.ch.add(item[0])
            }
          }
          break
        case 5: // 事件 CG（sd* 为 SD 图，其余为事件图）
          if (node[1]) {
            if (node[1].startsWith("sd")) refs.sd.add(node[1])
            else refs.ev.add(node[1])
          }
          break
        case 7: // 立绘指令（fadeout 的 key 可能是占位，不加载）
          if (node[1] && node[1] !== "*" && node[3] !== "fadeout") refs.ch.add(node[1])
          break
        case 8: // 音乐
          if (node[1]) refs.audio.add(node[1])
          break
        default:
          break
      }
    }
    return refs
  }

  /** 场景预加载清单（URI 数组，供 UI 提前加载） */
  preloadList(scriptData) {
    const refs = this.scanScript(scriptData)
    const out = []
    for (const type of ["bg", "sd", "ev", "ch"]) {
      for (const name of refs[type]) out.push(this.uri(type, name))
    }
    return out
  }
}

export default ResourceManager
