/**
 * handshake.js — 手环端握手（`__hs__`），协议逐条对齐电子书 yeyu-band/src/utils/handshake.js
 *
 * 握手流程（两端同一套计数，0 → 1 → 2，最多回三次，防止互刷）：
 *   任意一端发 { tag:'__hs__', count:0, version, versionName }
 *   对端收到 count=0 回 count=1；收到 count>0 即视为连上并回 count+1（<3 才回）
 *
 * 版本兼容规则：
 *   数值门槛：手机 version < 126430（= V26.4.3）判为版本过低，手环不建立会话；
 *   手环每次回包带 versionName（26.6.1.<机型码>），手机侧再用 a.b 比对（26.6 系列）。
 *
 * 看门狗：收到任意一包重设 15s；超时清空握手态，下一次发送自动重来一轮。
 * 不用官方文档未记载的 getApkStatus（电子书端在用，本引擎禁用）。
 */
import interconn from './interconn.js';
import { versionCode, versionName } from '../manifest.json';

const HS_TAG = '__hs__';
const MIN_PHONE_VERSION = 126430;
const MIN_PHONE_VERSION_NAME = 'V26.4.3';
const TIMEOUT = 15000;

export default class InterHandshake extends interconn {
    promise = null;
    resolve = null;
    watchdog = null;
    handshaked = false;
    incompatible = null;
    _callback = () => {};
    _incompatCallback = null;

    constructor() {
        super();
        this.conn.onmessage = (packet) => {
            const parsed = this._parse(packet);
            if (!parsed) return;
            clearTimeout(this.watchdog);
            this.watchdog = setTimeout(() => {
                this.promise = null;
                this.resolve = null;
                this.handshaked = false;
            }, TIMEOUT);
            if (parsed.tag === HS_TAG) {
                this._onHandshake(parsed);
                return;
            }
            this._dispatch(parsed);
        };

        this.addEventListener((event) => {
            if (event !== 'open') {
                // 连接断开：清空握手态，下一次 send 自动重来一轮
                this.resolve = null;
                this.promise = null;
                this.handshaked = false;
                clearTimeout(this.watchdog);
                this.watchdog = null;
                return;
            }
            this.handshaked = false;
            if (!this.promise) {
                this.promise = this._newPromise();
                this.promise.catch(() => {});
            }
        });
    }

    _onHandshake(payload) {
        const count = typeof payload.count === 'number' ? payload.count : 0;
        const version = typeof payload.version === 'number' ? payload.version : 0;

        if (!version || version < MIN_PHONE_VERSION) {
            this.incompatible = {
                reason: 'phone_too_old',
                version,
                need: MIN_PHONE_VERSION,
                needName: MIN_PHONE_VERSION_NAME
            };
            this.handshaked = false;
            if (typeof this._incompatCallback === 'function') {
                this._incompatCallback(this.incompatible);
            }
            return;
        }
        this.incompatible = null;

        if (count > 0) {
            this.handshaked = true;
            if (this.promise) {
                if (this.resolve) this.resolve();
                this.resolve = null;
            } else {
                this.promise = Promise.resolve();
                this._callback();
            }
        }

        const next = count + 1;
        if (next < 3) {
            super.send(HS_TAG, {
                count: next,
                version: versionCode,
                versionName
            }).catch(() => {});
        }
    }

    /**
     * 业务发送：未握手时先完成一轮握手。
     */
    async send(tag, payload) {
        if (!this.promise) {
            this.promise = this._newPromise();
            this.promise.catch(() => {});
        }
        await this.promise;
        return await super.send(tag, payload);
    }

    /**
     * 应用启动时主动发起一轮握手（手机端不一定先发包）。
     */
    kick() {
        if (this.promise || this.handshaked) return;
        this.promise = this._newPromise();
        this.promise.catch(() => {});
    }

    _newPromise() {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.promise = null;
                this.resolve = null;
                this.handshaked = false;
                reject(new Error('handshake timeout'));
            }, TIMEOUT);
            this.resolve = () => {
                clearTimeout(timer);
                resolve();
            };
            super.send(HS_TAG, {
                count: 0,
                version: versionCode,
                versionName
            }).catch((err) => {
                clearTimeout(timer);
                this.promise = null;
                this.resolve = null;
                reject(err);
            });
        });
    }

    setHandshakeListener(callback) {
        this._callback = callback || (() => {});
    }

    setIncompatibleListener(callback) {
        this._incompatCallback = callback;
    }

    get connected() {
        return this.handshaked;
    }
}
