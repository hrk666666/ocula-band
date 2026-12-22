/**
 * handshake.js — 手环端握手（`__hs__`）
 *
 * 逐行对齐弦电子书手环端 src/utils/handshake.js（o66 分支原版）：
 *   - 只发 { count, version }，不带 versionName
 *   - 收到 version 缺失或 < 126430（V26.4.3）判为手机端版本过低，不回包、不建立会话
 *   - count > 0 即视为已连接；count++ < 2 时回 { count, version: versionCode }
 *   - 任意入站消息重置 15s 看门狗，超时清空 promise 与 handshaked
 *   - 链路断开（非 open 事件）清空 promise / resolve / handshaked
 *
 * 目遇在保持协议一致的前提下，保留两个本地挂钩：
 *   setIncompatibleListener 供 push 页展示版本过低提示（原版走 pages/confirm 页）
 *   kick() 供 app.ux 在手机端先连后拉起本应用时主动发起第一轮握手
 */
import interconn from './interconn.js';
import { versionCode } from "../manifest.json";

const MIN_PHONE_VERSION = 126430;
const MIN_PHONE_VERSION_NAME = "V26.4.3";
const type = "__hs__";
const TIMEOUT = 15000;

export default class InterHandshake extends interconn {
    promise = null;
    resolve = null;
    timeout = null;
    handshaked = false;
    incompatible = null;
    callback = () => { };
    incompatCallback = () => { };

    constructor() {
        super();
        this.conn.onmessage = ({ data }) => {
            clearTimeout(this.timeout);
            this.timeout = setTimeout(() => {
                this.promise = this.resolve = null;
                this.handshaked = false;
            }, TIMEOUT);
            let packet;
            try {
                packet = JSON.parse(data);
            } catch (e) {
                return;
            }
            if (!packet || typeof packet !== 'object') return;
            const tag = packet.tag;
            const payload = {};
            for (const key in packet) {
                if (key !== 'tag') payload[key] = packet[key];
            }
            if (this.callbacks[tag]) {
                this.callbacks[tag](payload);
            }
        };

        this.addListener(type, ({ count, version }) => {
            if ((version && version < MIN_PHONE_VERSION) || !version) {
                this.incompatible = {
                    version: version || 0,
                    need: MIN_PHONE_VERSION,
                    needName: MIN_PHONE_VERSION_NAME
                };
                this.handshaked = false;
                this.incompatCallback(this.incompatible);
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
                    this.callback();
                }
            }
            if (count++ < 2) super.send(type, { count, version: versionCode }).catch(() => {});
        });

        this.addEventListener((e) => {
            if (e !== "open") {
                this.resolve = null;
                this.promise = null;
                this.handshaked = false;
                clearTimeout(this.timeout);
                return;
            }
            this.handshaked = false;
            if (!this.promise) {
                this.promise = this._newPromise();
                this.promise.catch(() => {});
            }
        });
    }

    async send(...args) {
        if (!this.promise) {
            this.promise = this._newPromise();
            this.promise.catch(() => {});
        }
        await this.promise;
        return await super.send(...args);
    }

    /** 手机端先连接、再把本应用拉到前台时不会再有 open 事件，由此主动发起握手 */
    kick() {
        if (this.promise || this.handshaked) return;
        this.promise = this._newPromise();
        this.promise.catch(() => {});
    }

    setHandshakeListener(callback) {
        this.callback = callback || (() => {});
    }

    setIncompatibleListener(callback) {
        this.incompatCallback = callback || (() => {});
    }

    get connected() { return this.handshaked; }

    _newPromise() {
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                this.promise = this.resolve = null;
                this.handshaked = false;
                reject(new Error("timeout"));
            }, TIMEOUT);

            this.resolve = () => {
                clearTimeout(timeout);
                resolve();
            };
            super.send(type, { count: 0, version: versionCode }).catch((err) => {
                clearTimeout(timeout);
                this.promise = this.resolve = null;
                reject(err);
            });
        });
    }
}
