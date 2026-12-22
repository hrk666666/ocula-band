/**
 * gameStorage.js — VN 引擎多游戏存档 / 进度 / 游戏库存储（布局 v2）
 *
 * 全部走 @system.file，不使用 @system.storage（部分设备兼容有问题）。
 * 命名空间统一收在 internal://files/vn/ 下，便于辨识与整目录清理：
 *
 *   internal://files/vn/lib.json                游戏库清单（带 version 迁移）
 *   internal://files/vn/g/<gameId>/res/...      游戏内容文件（gamefile.js 写入）
 *   internal://files/vn/g/<gameId>/meta.json    内容索引（path/size/blake3）
 *   internal://files/vn/g/<gameId>/p.json       进度/书签（双端同步）
 *   internal://files/vn/g/<gameId>/s/index.json 槽元信息 [8]，列表页一次读取
 *   internal://files/vn/g/<gameId>/s/<n>.json   第 n 槽完整存档（含 gameState）
 *
 * 相比 v1 的单文件 saves.json（8 槽整读整写）：
 *  - 写放大：自动存档从"读全量 + 写全量（整 8 槽）"降为"写 1 个槽 + 写 <1KB 索引"；
 *  - 读放大：存档列表只读 index.json（元信息），加载时才读目标槽；
 *  - 原子性：单槽独立文件，断电只可能影响当前槽，不会波及其他槽。
 *
 * 关键语义：
 *  - 所有写操作 await file.writeText 落盘后才返回，保证"保存成功"提示时数据已在闪存。
 *  - 内存缓存 global.__vn_lib_cache__，读放大收敛到首次一次 readText。
 */
import file from '@system.file';
import runAsyncFunc from './runAsyncFunc.js';

const ROOT = 'internal://files/vn/';
const LIBRARY_URI = ROOT + 'lib.json';
const LIBRARY_VERSION = 2;
const DEFAULT_LIBRARY = { version: LIBRARY_VERSION, games: [] };
const SLOT_COUNT = 8;

if (typeof global.__vn_lib_cache__ === 'undefined') {
    global.__vn_lib_cache__ = null;
}

function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
}

function gameDir(gameId) {
    return `${ROOT}g/${gameId}/`;
}

/** 游戏内容目录（与 gamefile.js 的 res 目录一致） */
function contentDir(gameId) {
    return `${gameDir(gameId)}res/`;
}

function slotDir(gameId) {
    return `${gameDir(gameId)}s/`;
}

function slotUri(gameId, index) {
    return `${slotDir(gameId)}${index}.json`;
}

function slotIndexUri(gameId) {
    return `${slotDir(gameId)}index.json`;
}

function progressUri(gameId) {
    return `${gameDir(gameId)}p.json`;
}

/**
 * 确保游戏目录与三个文件已建立。首次启动或新增游戏时调用。
 * @param {string} gameId
 */
export async function ensureGameDir(gameId) {
    await runAsyncFunc(file.mkdir, { uri: slotDir(gameId), recursive: true }).catch(() => {});
    await runAsyncFunc(file.mkdir, { uri: contentDir(gameId), recursive: true }).catch(() => {});
}

/**
 * 读取游戏库清单。不存在 / 格式不兼容时回退到默认空库（不跳帮助页，静默重建）。
 */
export async function loadLibrary() {
    if (global.__vn_lib_cache__) {
        return clone(global.__vn_lib_cache__);
    }
    try {
        const data = await runAsyncFunc(file.readText, { uri: LIBRARY_URI });
        const parsed = JSON.parse(data.text);
        if (Array.isArray(parsed) || !parsed.version || parsed.version < LIBRARY_VERSION) {
            global.__vn_lib_cache__ = clone(DEFAULT_LIBRARY);
            return clone(global.__vn_lib_cache__);
        }
        global.__vn_lib_cache__ = parsed;
        return clone(parsed);
    } catch (e) {
        global.__vn_lib_cache__ = clone(DEFAULT_LIBRARY);
        return clone(global.__vn_lib_cache__);
    }
}

async function saveLibrary(library) {
    global.__vn_lib_cache__ = clone(library);
    await runAsyncFunc(file.writeText, {
        uri: LIBRARY_URI,
        text: JSON.stringify(library)
    });
}

/** 游戏库列表 */
export async function getGames() {
    const lib = await loadLibrary();
    return clone(lib.games || []);
}

/** 全量替换游戏库（手机端同步书库时用） */
export async function updateGames(games) {
    const lib = await loadLibrary();
    lib.games = games || [];
    await saveLibrary(lib);
}

/** 追加或更新单个游戏条目 */
export async function upsertGame(game) {
    const lib = await loadLibrary();
    const idx = lib.games.findIndex(g => g.id === game.id);
    if (idx === -1) {
        lib.games.push(game);
    } else {
        lib.games.splice(idx, 1, { ...lib.games[idx], ...game });
    }
    await saveLibrary(lib);
}

/** 从库中移除游戏（不清内容包文件，删除游戏由 removeGameFiles 负责） */
export async function removeGame(gameId) {
    const lib = await loadLibrary();
    const next = (lib.games || []).filter(g => g.id !== gameId);
    if (next.length !== lib.games.length) {
        lib.games = next;
        await saveLibrary(lib);
    }
}

/** 物理删除某游戏的整个目录（内容包 + 存档 + 进度） */
export async function removeGameFiles(gameId) {
    await runAsyncFunc(file.rmdir, { uri: gameDir(gameId), recursive: true }).catch(() => {});
    await removeGame(gameId);
}

/* ------------------------------ 存档索引 / 单槽 ------------------------------ */

async function readJson(uri, fallback) {
    try {
        const data = await runAsyncFunc(file.readText, { uri });
        return JSON.parse(data.text);
    } catch (e) {
        return clone(fallback);
    }
}

async function writeJson(uri, value) {
    await runAsyncFunc(file.writeText, { uri, text: JSON.stringify(value) });
}

function emptySlots() {
    const out = [];
    for (let i = 0; i < SLOT_COUNT; i++) out.push(null);
    return out;
}

/**
 * 从完整存档条目提取槽元信息（列表页只认这几个字段，不含 gameState）。
 * gameState 可能很大（变量表 / 已读行），剥离后 index.json 才能保持 <1KB。
 */
function metaOf(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const head = (entry.gameState && entry.gameState.chapterName) || null;
    return {
        date: entry.date || '',
        chapterName: entry.chapterName || head || '存档',
        preview: entry.preview || '',
        ts: Number.isFinite(entry.ts) ? entry.ts : 0
    };
}

/** 读取 8 槽元信息（一次 readText；不存在返回全 null） */
export async function getSaveIndex(gameId) {
    const raw = await readJson(slotIndexUri(gameId), null);
    const list = raw && Array.isArray(raw.slots) ? raw.slots : null;
    if (!list) return emptySlots();
    const out = emptySlots();
    for (let i = 0; i < SLOT_COUNT && i < list.length; i++) {
        const m = list[i];
        out[i] = m && typeof m === 'object' ? m : null;
    }
    return out;
}

async function writeSaveIndex(gameId, slots) {
    await ensureGameDir(gameId);
    await writeJson(slotIndexUri(gameId), { v: 1, slots: slots.map(metaOf) });
}

/** 修改单槽元信息（内部用：不写槽文件，只更新索引项） */
async function patchIndexSlot(gameId, index, meta) {
    const slots = await getSaveIndex(gameId);
    slots[index] = meta || null;
    await writeSaveIndex(gameId, slots);
}

/** 读取单个槽的完整条目（含 gameState），空槽返回 null */
export async function getSaveSlot(gameId, index) {
    if (!Number.isInteger(index) || index < 0 || index >= SLOT_COUNT) return null;
    const entry = await readJson(slotUri(gameId, index), null);
    return entry && typeof entry === 'object' ? entry : null;
}

/**
 * 写单个槽：只写 `<n>.json` 与 <1KB 索引，不再整读整写 8 槽。
 * 顺序为先槽后索引：断电时最坏是索引项偏旧（槽数据完好），再存一次即修正。
 */
export async function setSaveSlot(gameId, index, entry) {
    if (!Number.isInteger(index) || index < 0 || index >= SLOT_COUNT) {
        throw new Error('存档槽越界');
    }
    await ensureGameDir(gameId);
    if (!entry) {
        await runAsyncFunc(file.delete, { uri: slotUri(gameId, index) }).catch(() => {});
        await patchIndexSlot(gameId, index, null);
        return;
    }
    await writeJson(slotUri(gameId, index), entry);
    await patchIndexSlot(gameId, index, metaOf(entry));
}

/** 删除单槽 */
export async function deleteSaveSlot(gameId, index) {
    await setSaveSlot(gameId, index, null);
}

/** 批量读 8 槽完整条目（兼容接口；列表页请用 getSaveIndex） */
export async function getSaves(gameId) {
    const out = emptySlots();
    for (let i = 0; i < SLOT_COUNT; i++) {
        out[i] = await getSaveSlot(gameId, i);
    }
    return out;
}

/** 批量写 8 槽（兼容接口；单槽写入请用 setSaveSlot） */
export async function setSaves(gameId, saves) {
    const list = Array.isArray(saves) ? saves : [];
    await ensureGameDir(gameId);
    const metas = emptySlots();
    for (let i = 0; i < SLOT_COUNT; i++) {
        const entry = list[i];
        if (entry) {
            await writeJson(slotUri(gameId, i), entry);
            metas[i] = metaOf(entry);
        } else {
            await runAsyncFunc(file.delete, { uri: slotUri(gameId, i) }).catch(() => {});
        }
    }
    await writeSaveIndex(gameId, metas);
}

/* --------------------------- 进度 / 书签（同步用） --------------------------- */

const EMPTY_PROGRESS = { scnId: null, lineIndex: 0, ts: 0, bookmarks: [] };

/** 读取进度，做标量清洗 */
export async function getProgress(gameId) {
    const raw = await readJson(progressUri(gameId), EMPTY_PROGRESS);
    const p = { ...EMPTY_PROGRESS, ...(raw || {}) };
    p.lineIndex = Number.isFinite(p.lineIndex) ? Math.max(0, Math.floor(p.lineIndex)) : 0;
    p.ts = Number.isFinite(p.ts) ? p.ts : 0;
    if (!Array.isArray(p.bookmarks)) p.bookmarks = [];
    return p;
}

/** 写入进度（双端同步落地点） */
export async function setProgress(gameId, progress) {
    await ensureGameDir(gameId);
    const clean = {
        scnId: progress.scnId ?? null,
        lineIndex: Number.isFinite(progress.lineIndex) ? Math.max(0, Math.floor(progress.lineIndex)) : 0,
        ts: Number.isFinite(progress.ts) ? progress.ts : Date.now(),
        bookmarks: Array.isArray(progress.bookmarks) ? progress.bookmarks : [],
        ...(progress.gameState ? { gameState: progress.gameState } : {})
    };
    await writeJson(progressUri(gameId), clean);
}

/** 读取内容包配置（game.txt）：内置示例读 /common，外置游戏读 res/game.txt */
export async function getGameConfig(gameId) {
    const gid = gameId || '__default__';
    const uri = gid === '__default__'
        ? '/common/game.txt'
        : `${contentDir(gid)}game.txt`;
    try {
        const res = await runAsyncFunc(file.readText, { uri });
        const cfg = JSON.parse(res.text);
        return cfg && typeof cfg === 'object' ? cfg : null;
    } catch (e) {
        return null;
    }
}

export default {
    ensureGameDir, contentDir, getGameConfig,
    loadLibrary, getGames, updateGames, upsertGame, removeGame, removeGameFiles,
    getSaveIndex, getSaveSlot, setSaveSlot, deleteSaveSlot, getSaves, setSaves,
    getProgress, setProgress
};
