/**
 * gamefile.js — 手环侧游戏文件接收模块（interconnect 模块，tag = 'file'）
 *
 * 协议对齐电子书 yeyu-band/src/utils/interconnfile.js（手环侧 980 行实现）
 * 与 yeyu-reader/band_protocol/phone/band_book_transfer.dart（手机侧），
 * 差异仅在于载荷从"章节文本"换成"游戏资源文件"，且按用户拍板使用独立
 * 的 `file_chunk` 命令（不套用 `stat: 'd'` 的章节 JSON 结构）。
 *
 * 落盘布局（与 gameStorage.js 一致，内容与存档物理隔离）：
 *   internal://files/vn/g/<gameId>/res/<path>        游戏资源文件
 *   internal://files/vn/g/<gameId>/meta.json         内容索引（断点续传 / 增量依据）
 *   internal://files/vn/g/<gameId>/s/*.json          存档槽 + 槽索引（gameStorage 维护）
 *   internal://files/vn/g/<gameId>/p.json            进度
 *   internal://files/vn/lib.json                     游戏库
 *
 * 命令（手机 → 手环，payload 为去掉 tag 后的其余字段）：
 *   startGameTransfer  {gameId,title,versionCode,files:[{path,size,blake3}],fileIndices?,meta?}
 *                       → ready {count, have:[{path,size,blake3}], usage, product}
 *   file_chunk         {path,chunk,totalChunks,data(base64)}
 *                       → file_chunk_received {path, chunk}
 *   file_complete      {path,size} → file_saved {path,savedCount,totalCount,progress}
 *   transfer_complete  {} → transfer_finished {complete, incomplete:[path]}
 *   cancel             {} → cancel
 *   get_game_files     {gameId} → game_files {files:[{path,size,blake3}],versionCode,totalSize}
 *   delete_game        {gameId} → success | error
 *   get_game_progress  {gameId} → game_progress {progress, saves}
 *   set_game_progress  {gameId,progress,saves} → success | error
 *   get_save_index     {gameId} → save_index {gameId, slots:[meta|null × 8]}（仅元信息，不含 gameState）
 *   get_save_slot      {gameId,index} → save_slot {gameId,index,entry}（entry 为完整存档或 null）
 *   set_save_slot      {gameId,index,entry} → success | error（entry 为 null 即清除该槽）
 *   delete_save_slot   {gameId,index} → success | error
 *   get_library        {} → game_library {games:[...]}
 *   get_storage_info   {} → storage_info {product,totalStorage,availableStorage,...}
 *   任意失败回 {type:'error', message, count:0}
 *
 * 全部用小米官方 @system.file / @system.device 接口，不用 @system.storage。
 */
import file from '@system.file';
import device from '@system.device';
import runAsyncFunc from './runAsyncFunc.js';
import { calculateStorageInfo } from './storageUtils.js';
import {
    getGames,
    upsertGame,
    removeGameFiles,
    getProgress,
    setProgress,
    getSaves,
    setSaves,
    getSaveIndex,
    getSaveSlot,
    setSaveSlot,
    deleteSaveSlot
} from './gameStorage.js';

const GAMES_ROOT = 'internal://files/vn/g/';

/** 每完成多少个文件刷一次索引（对齐电子书索引批量落盘的写放大控制） */
const FLUSH_EVERY = 16;

const B64_LOOKUP = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function validateGameId(id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(id)) {
        throw new Error('游戏 ID 无效');
    }
    return id;
}

const SLOT_COUNT = 8;

/** 存档槽序号：整数 0..7 */
function validateSlotIndex(value) {
    if (!Number.isInteger(value) || value < 0 || value >= SLOT_COUNT) {
        throw new Error('存档槽序号无效');
    }
    return value;
}

/**
 * 相对路径净化：只允许 res/ 下的普通相对路径。
 * 拒绝绝对路径、`..`、URL 分隔/编码字符与控制字符，防止写出游戏目录。
 */
function sanitizeRelPath(input) {
    if (typeof input !== 'string') throw new Error('文件路径无效');
    const raw = input.replace(/\\/g, '/').replace(/^\/+/, '');
    if (raw.length === 0 || raw.length > 256) throw new Error('文件路径长度非法');
    const parts = raw.split('/').filter((part) => part.length > 0);
    if (parts.length === 0) throw new Error('文件路径无效');
    for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (part === '.' || part === '..') throw new Error('文件路径非法');
        if (/[\u0000-\u001f?#%:\\]/.test(part)) throw new Error('文件路径包含非法字符');
    }
    return parts.join('/');
}

function base64ToUint8Array(base64) {
    if (typeof base64 !== 'string' || base64.length === 0) return new Uint8Array(0);
    const clean = base64.replace(/[\s\r\n]/g, '');
    const len = clean.length;
    if (len === 0) return new Uint8Array(0);
    let padding = 0;
    if (clean.charAt(len - 1) === '=') padding++;
    if (len > 1 && clean.charAt(len - 2) === '=') padding++;
    const outLen = Math.floor((len * 3) / 4) - padding;
    if (outLen <= 0) return new Uint8Array(0);
    const bytes = new Uint8Array(outLen);
    let p = 0;
    for (let i = 0; i < len; i += 4) {
        const c1 = B64_LOOKUP.indexOf(clean.charAt(i));
        const c2 = B64_LOOKUP.indexOf(clean.charAt(i + 1));
        const c3 = B64_LOOKUP.indexOf(clean.charAt(i + 2));
        const c4 = B64_LOOKUP.indexOf(clean.charAt(i + 3));
        if (c1 < 0 || c2 < 0) continue;
        if (p < outLen) bytes[p++] = (c1 << 2) | (c2 >> 4);
        if (c3 >= 0 && p < outLen) bytes[p++] = ((c2 & 15) << 4) | (c3 >> 2);
        if (c4 >= 0 && p < outLen) bytes[p++] = ((c3 & 3) << 6) | (c4 & 63);
    }
    return bytes;
}

export default class gamefile {
    static "__interconnModule__" = true;
    static name = 'file';

    session = null;
    writeState = new Map();
    callback = () => {};

    constructor({ addListener, send, setEventListener }) {
        this.send = send;

        addListener(async (payload) => {
            const stat = payload.stat;
            try {
                switch (stat) {
                    case 'startGameTransfer':
                        await this.startGameTransfer(payload);
                        break;
                    case 'file_chunk':
                        await this.saveFileChunk(payload);
                        break;
                    case 'file_complete':
                        await this.completeFile(payload);
                        break;
                    case 'transfer_complete':
                        await this.completeTransfer();
                        break;
                    case 'cancel':
                        await this.cancelTransfer();
                        break;
                    case 'get_game_files':
                        await this.getGameFiles(payload);
                        break;
                    case 'delete_game':
                        await this.deleteGame(payload);
                        break;
                    case 'get_game_progress':
                        await this.getGameProgress(payload);
                        break;
                    case 'set_game_progress':
                        await this.setGameProgress(payload);
                        break;
                    case 'get_save_index':
                        await this.handleSaveIndex(payload);
                        break;
                    case 'get_save_slot':
                        await this.handleSaveSlot(payload);
                        break;
                    case 'set_save_slot':
                        await this.handleSetSaveSlot(payload);
                        break;
                    case 'delete_save_slot':
                        await this.handleDeleteSaveSlot(payload);
                        break;
                    case 'get_library':
                        await this.getLibrary();
                        break;
                    case 'get_storage_info':
                        await this.getStorageInfo();
                        break;
                    default:
                        await this.send({
                            type: 'error',
                            message: '未知命令: ' + stat,
                            count: 0
                        });
                }
            } catch (e) {
                this.handleError(e, stat || '命令处理失败');
            }
        });

        setEventListener((event) => {
            if (event !== 'open') {
                // 断线：把已完成的索引落盘，清空会话状态，等手机端重连续传
                this.flushIndex(true).catch(() => {});
                const title = this.session ? this.session.title : '';
                this.resetState();
                this.callback({ msg: 'error', error: event, filename: title });
            }
        });
    }

    setCallback(callback) {
        this.callback = typeof callback === 'function' ? callback : () => {};
    }

    handleError(e, context) {
        const raw = (e && (e.message || e.msg || e.code)) || '未知错误';
        let message = context + ': ' + raw;
        if (/space|disk|full|storage|1300|ENOSPC/i.test(message)) {
            message = '存储空间不足';
        }
        this.send({ type: 'error', message, count: 0 }).catch(() => {});
        this.callback({ msg: 'error', error: message });
    }

    resetState() {
        this.session = null;
        this.writeState.clear();
    }

    /* ------------------------------ 路径 / IO ------------------------------ */

    gameDir(gameId) {
        return GAMES_ROOT + gameId + '/';
    }

    contentDir(gameId) {
        return GAMES_ROOT + gameId + '/res/';
    }

    contentUri(gameId, relPath) {
        return GAMES_ROOT + gameId + '/res/' + relPath;
    }

    async ensureDir(uri) {
        try {
            await runAsyncFunc(file.access, { uri });
        } catch (e) {
            await runAsyncFunc(file.mkdir, { uri, recursive: true });
        }
    }

    async deleteFile(uri) {
        try {
            await runAsyncFunc(file.delete, { uri });
        } catch (e) {}
    }

    async readIndex(gameId) {
        try {
            const data = await runAsyncFunc(file.readText, {
                uri: this.gameDir(gameId) + 'meta.json'
            });
            const parsed = JSON.parse(data.text);
            if (!parsed || !Array.isArray(parsed.files)) return { files: [] };
            return parsed;
        } catch (e) {
            return { files: [] };
        }
    }

    async writeIndex(gameId, index) {
        await this.ensureDir(this.gameDir(gameId));
        await runAsyncFunc(file.writeText, {
            uri: this.gameDir(gameId) + 'meta.json',
            text: JSON.stringify(index)
        });
    }

    /* --------------------------- 存储信息（复用） --------------------------- */

    async readStorage() {
        let product = null;
        let totalStorage = 0;
        let availableStorage = 0;
        try {
            const info = await runAsyncFunc(device.getInfo);
            product = info && info.product ? info.product : null;
        } catch (e) {}
        try {
            const total = await runAsyncFunc(device.getTotalStorage);
            if (total && typeof total.totalStorage === 'number') totalStorage = total.totalStorage;
        } catch (e) {}
        try {
            const avail = await runAsyncFunc(device.getAvailableStorage);
            if (avail && typeof avail.availableStorage === 'number') availableStorage = avail.availableStorage;
        } catch (e) {}
        const calc = calculateStorageInfo(totalStorage, availableStorage, product);
        return Object.assign({ product }, calc);
    }

    async getStorageInfo() {
        const info = await this.readStorage();
        await this.send(Object.assign({ type: 'storage_info' }, info));
    }

    /* ------------------------------ 传输会话 ------------------------------ */

    /**
     * 开始一次游戏文件传输。
     * 手环重建已有索引，回带 `have`（与清单完全一致的文件），手机只需补差。
     */
    async startGameTransfer(payload) {
        const gameId = validateGameId(payload.gameId);
        const files = Array.isArray(payload.files) ? payload.files : [];
        if (files.length === 0) throw new Error('文件清单为空');

        const meta = {};
        const allPaths = [];
        for (let i = 0; i < files.length; i++) {
            const f = files[i] || {};
            const path = sanitizeRelPath(f.path);
            if (meta[path]) throw new Error('文件清单存在重复路径: ' + path);
            meta[path] = {
                size: typeof f.size === 'number' && f.size >= 0 ? f.size : 0,
                blake3: typeof f.blake3 === 'string' ? f.blake3 : ''
            };
            allPaths.push(path);
        }

        let order = allPaths;
        if (Array.isArray(payload.fileIndices) && payload.fileIndices.length > 0) {
            const picked = [];
            for (let i = 0; i < payload.fileIndices.length; i++) {
                const idx = payload.fileIndices[i];
                if (typeof idx === 'number' && idx >= 0 && idx < allPaths.length) {
                    picked.push(allPaths[idx]);
                }
            }
            if (picked.length > 0) order = picked;
        }

        await this.ensureDir(this.gameDir(gameId));
        await this.ensureDir(this.contentDir(gameId));

        const oldIndex = await this.readIndex(gameId);
        const oldPaths = [];
        const stale = [];
        const indexMap = {};
        for (let i = 0; i < oldIndex.files.length; i++) {
            const entry = oldIndex.files[i];
            if (!entry || typeof entry.path !== 'string') continue;
            oldPaths.push(entry.path);
            const next = meta[entry.path];
            if (!next) {
                // 新清单里没有的旧文件：先记下来，传输收尾时才删除，
                // 期间继续留在索引里（标 stale），避免中断后变成孤儿文件。
                stale.push({
                    path: entry.path,
                    size: typeof entry.size === 'number' ? entry.size : 0,
                    blake3: typeof entry.blake3 === 'string' ? entry.blake3 : ''
                });
                continue;
            }
            // 清单里仍存在且内容一致的文件才保留索引；否则视为过期，需重传
            if (next.blake3 === entry.blake3 &&
                next.size === (typeof entry.size === 'number' ? entry.size : 0)) {
                indexMap[entry.path] = { size: entry.size, blake3: entry.blake3 };
            }
        }

        const have = [];
        for (let i = 0; i < allPaths.length; i++) {
            const path = allPaths[i];
            if (indexMap[path]) {
                have.push({
                    path,
                    size: indexMap[path].size,
                    blake3: indexMap[path].blake3
                });
            }
        }

        this.session = {
            gameId,
            title: typeof payload.title === 'string' && payload.title ? payload.title : gameId,
            versionCode: typeof payload.versionCode === 'number' ? payload.versionCode : 0,
            meta,
            all: allPaths,
            order,
            oldPaths,
            indexMap,
            stale,
            saved: new Set(),
            savedSinceFlush: 0
        };
        this.writeState.clear();

        const storage = await this.readStorage();
        this.callback({
            msg: 'start',
            gameId,
            filename: this.session.title,
            total: order.length
        });
        await this.send({
            type: 'ready',
            gameId,
            count: order.length,
            have,
            usage: storage.actualAvailable,
            product: storage.product
        });
    }

    /**
     * 单个文件分片（独立 `file_chunk` 命令）。
     * 幂等：重复分片直接回执；乱序 / 跨文件越界 / 首片缺失均报错。
     */
    async saveFileChunk(payload) {
        const s = this.session;
        if (!s) throw new Error('传输会话未开始');
        const path = sanitizeRelPath(payload.path);
        if (!s.meta[path]) throw new Error('文件不在传输清单内: ' + path);
        const chunk = typeof payload.chunk === 'number' ? payload.chunk : -1;
        const totalChunks = typeof payload.totalChunks === 'number' ? payload.totalChunks : 0;
        if (chunk < 0 || totalChunks <= 0 || chunk >= totalChunks) {
            throw new Error('分片序号非法');
        }

        let state = this.writeState.get(path);
        if (!state) {
            state = {
                started: false,
                completed: false,
                lastChunkNum: -1,
                totalChunks: 0,
                written: 0
            };
        }

        const uri = this.contentUri(s.gameId, path);

        // 已收完的文件：只有 chunk 0 才重新开始（覆盖重传），其余分片幂等回执
        if (state.completed && chunk !== 0) {
            await this.send({ type: 'file_chunk_received', path, chunk });
            return;
        }

        if (chunk === 0) {
            state.started = true;
            state.completed = false;
            state.lastChunkNum = -1;
            state.totalChunks = totalChunks;
            state.written = 0;
            await this.deleteFile(uri);
        } else {
            if (!state.started) throw new Error('首个分片缺失: ' + path);
            if (state.totalChunks !== totalChunks) throw new Error('分片总数不一致: ' + path);
            if (chunk <= state.lastChunkNum) {
                // 幂等：手环已收过这一片（重连后手机重发）
                await this.send({ type: 'file_chunk_received', path, chunk });
                return;
            }
            if (chunk !== state.lastChunkNum + 1) {
                throw new Error('分片顺序异常: 期望 ' + (state.lastChunkNum + 1) + ' 实际 ' + chunk);
            }
        }

        const bytes = base64ToUint8Array(payload.data);
        if (bytes.length > 0) {
            await runAsyncFunc(file.writeArrayBuffer, {
                uri,
                buffer: bytes,
                append: chunk > 0
            });
            state.written += bytes.length;
        } else if (chunk === 0 && totalChunks === 1) {
            // 空文件：建一个 0 字节文件，保证 file_complete 时路径可读
            await runAsyncFunc(file.writeText, { uri, text: '' });
        }

        state.lastChunkNum = chunk;
        if (chunk === totalChunks - 1) state.completed = true;
        this.writeState.set(path, state);

        await this.send({ type: 'file_chunk_received', path, chunk });
    }

    /**
     * 单个文件接收完成：校验总字节数、写索引（节流）、回 file_saved。
     */
    async completeFile(payload) {
        const s = this.session;
        if (!s) throw new Error('传输会话未开始');
        const path = sanitizeRelPath(payload.path);
        const meta = s.meta[path];
        if (!meta) throw new Error('文件不在传输清单内: ' + path);
        const state = this.writeState.get(path);
        if (!state || !state.started) throw new Error('文件传输未开始: ' + path);
        if (!state.completed) throw new Error('文件分片未接收完整: ' + path);
        if (typeof payload.size === 'number' && payload.size !== state.written) {
            throw new Error('文件大小不一致: ' + path + ' 期望 ' + payload.size + ' 实际 ' + state.written);
        }
        if (meta.size && meta.size !== state.written) {
            throw new Error('文件大小与清单不一致: ' + path + ' 期望 ' + meta.size + ' 实际 ' + state.written);
        }

        s.indexMap[path] = { size: state.written, blake3: meta.blake3 };
        s.saved.add(path);
        s.savedSinceFlush += 1;
        await this.flushIndex(false);

        const total = s.order.length;
        const savedCount = s.saved.size;
        const percent = total > 0 ? Math.round((savedCount / total) * 100) : 100;
        this.callback({
            msg: 'progress',
            gameId: s.gameId,
            filename: s.title,
            savedCount,
            totalCount: total,
            percent
        });
        await this.send({
            type: 'file_saved',
            path,
            savedCount,
            totalCount: total,
            progress: percent
        });
    }

    /**
     * 索引落盘。非强制时按 FLUSH_EVERY 节流；断线 / 结束 / 取消时强制。
     */
    async flushIndex(force) {
        const s = this.session;
        if (!s) return;
        if (!force && s.savedSinceFlush < FLUSH_EVERY) return;
        s.savedSinceFlush = 0;
        const files = [];
        let totalSize = 0;
        for (let i = 0; i < s.all.length; i++) {
            const path = s.all[i];
            const entry = s.indexMap[path];
            if (!entry) continue;
            files.push({ path, size: entry.size, blake3: entry.blake3 });
            totalSize += entry.size;
        }
        // 待清理的旧版本文件继续留档（stale），传输收尾删除后再从索引移除
        for (let i = 0; i < s.stale.length; i++) {
            const entry = s.stale[i];
            files.push({ path: entry.path, size: entry.size, blake3: entry.blake3, stale: true });
        }
        await this.writeIndex(s.gameId, {
            schema: 1,
            gameId: s.gameId,
            title: s.title,
            versionCode: s.versionCode,
            updatedAt: Date.now(),
            totalSize,
            files
        });
    }

    /**
     * 一次传输收尾：落索引、清旧版本遗留文件、更新游戏库，回 transfer_finished。
     */
    async completeTransfer() {
        const s = this.session;
        if (!s) throw new Error('传输会话未开始');
        await this.flushIndex(true);

        // 新清单里已不存在的旧文件（游戏更新后的残留）删除，然后重写干净索引
        for (let i = 0; i < s.stale.length; i++) {
            await this.deleteFile(this.contentUri(s.gameId, s.stale[i].path));
        }
        if (s.stale.length > 0) {
            s.stale = [];
            await this.flushIndex(true);
        }

        const incomplete = [];
        for (let i = 0; i < s.all.length; i++) {
            const path = s.all[i];
            const entry = s.indexMap[path];
            if (!entry) incomplete.push(path);
        }
        const complete = incomplete.length === 0;

        let totalSize = 0;
        for (let i = 0; i < s.all.length; i++) {
            const entry = s.indexMap[s.all[i]];
            if (entry) totalSize += entry.size;
        }

        const gameId = s.gameId;
        const title = s.title;
        if (complete) {
            await upsertGame({
                id: gameId,
                title,
                versionCode: s.versionCode,
                installedAt: Date.now(),
                fileCount: s.all.length,
                size: totalSize
            }).catch(() => {});
        }

        this.resetState();
        if (typeof global !== 'undefined' && typeof global.runGC === 'function') {
            try {
                global.runGC();
            } catch (e) {}
        }

        await this.send({ type: 'transfer_finished', gameId, complete, incomplete });
        this.callback({ msg: complete ? 'success' : 'partial', filename: title, gameId, complete });
    }

    async cancelTransfer() {
        await this.flushIndex(true).catch(() => {});
        this.send({ type: 'cancel' }).catch(() => {});
        this.callback({ msg: 'cancel' });
        this.resetState();
    }

    /* ------------------------------ 查询 / 管理 ------------------------------ */

    async getGameFiles(payload) {
        const gameId = validateGameId(payload.gameId);
        const index = await this.readIndex(gameId);
        await this.send({
            type: 'game_files',
            gameId,
            versionCode: index.versionCode || 0,
            files: index.files || [],
            totalSize: index.totalSize || 0
        });
    }

    async getLibrary() {
        const games = await getGames();
        await this.send({ type: 'game_library', games });
    }

    async deleteGame(payload) {
        const gameId = validateGameId(payload.gameId);
        if (this.session && this.session.gameId === gameId) this.resetState();
        await removeGameFiles(gameId);
        await this.send({ type: 'success', message: '删除成功', count: 0 });
    }

    async getGameProgress(payload) {
        const gameId = validateGameId(payload.gameId);
        const progress = await getProgress(gameId);
        const saves = await getSaves(gameId);
        await this.send({
            type: 'game_progress',
            gameId,
            progress,
            saves
        });
    }

    async setGameProgress(payload) {
        const gameId = validateGameId(payload.gameId);
        if (payload.progress && typeof payload.progress === 'object') {
            await setProgress(gameId, payload.progress);
        }
        if (Array.isArray(payload.saves)) {
            await setSaves(gameId, payload.saves);
        }
        await this.send({ type: 'success', message: '同步成功', count: 0 });
    }

    /** 8 槽元信息（只读 index.json，<1KB）：手机端存档列表用 */
    async handleSaveIndex(payload) {
        const gameId = validateGameId(payload.gameId);
        const slots = await getSaveIndex(gameId);
        await this.send({ type: 'save_index', gameId, slots });
    }

    /** 单槽完整存档（含 gameState）：按需取，避免整包 8 槽传输 */
    async handleSaveSlot(payload) {
        const gameId = validateGameId(payload.gameId);
        const index = validateSlotIndex(payload.index);
        const entry = await getSaveSlot(gameId, index);
        await this.send({ type: 'save_slot', gameId, index, entry });
    }

    /** 写单槽：entry 为 null 时清除该槽 */
    async handleSetSaveSlot(payload) {
        const gameId = validateGameId(payload.gameId);
        const index = validateSlotIndex(payload.index);
        const entry = payload.entry && typeof payload.entry === 'object' ? payload.entry : null;
        await setSaveSlot(gameId, index, entry);
        await this.send({
            type: 'success',
            message: entry ? '存档已写入' : '存档已清除',
            count: 0
        });
    }

    async handleDeleteSaveSlot(payload) {
        const gameId = validateGameId(payload.gameId);
        const index = validateSlotIndex(payload.index);
        await deleteSaveSlot(gameId, index);
        await this.send({ type: 'success', message: '存档已删除', count: 0 });
    }
}
