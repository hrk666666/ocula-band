/**
 * interconn.js — @system.interconnect 薄封装（手环侧）
 *
 * 只用小米官方 Vela 快应用文档列出的接口：
 *   interconnect.instance()
 *   connect.getReadyState({ success, fail })   status: 1 连接成功 / 2 连接断开
 *   connect.diagnosis({ timeout, success, fail })  status: 0 OK / 204 超时 / 1001 未安装 / 1000 其他
 *   connect.send({ data, success, fail })      data 为 Object
 *   connect.onmessage / onopen / onclose / onerror
 * 不使用官方文档未记载的 getApkStatus（电子书端在用，本引擎禁用）。
 *
 * 消息格式与电子书 / 手机端协议一致：整包是 `{ tag, ...payload }` 的扁平对象，
 * 手环按 `tag` 路由到注册的模块回调。tag 集合：
 *   __hs__  握手（handshake.js 处理）
 *   file    文件 / 存档 / 设置命令（gamefile.js 注册）
 *
 * 模拟器（velasim）不提供 system.interconnect，instance() 可能抛异常并让整个
 * 应用启动失败。真机走原路径，仅在能力缺失时退化成本地空连接，界面照常渲染。
 */
import interconnect from '@system.interconnect';

function offlineConn() {
    function fail(params) {
        if (params && typeof params.fail === 'function') {
            params.fail({ data: 'interconnect unavailable' }, 1000);
        }
    }
    return {
        onmessage: null,
        onclose: null,
        onerror: null,
        onopen: null,
        send(params) { fail(params); },
        getReadyState(params) { fail(params); },
        diagnosis(params) { fail(params); },
        close() {}
    };
}

export default class interconn {
    callbacks = {};
    eventListeners = [];

    constructor() {
        try {
            this.conn = interconnect.instance();
        } catch (e) {
            this.conn = offlineConn();
        }
        this.conn.onmessage = (packet) => {
            const parsed = this._parse(packet);
            if (!parsed) return;
            this._dispatch(parsed);
        };
        this.conn.onclose = () => this._emitEvent('close');
        this.conn.onerror = () => this._emitEvent('error');
        this.conn.onopen = () => this._emitEvent('open');
    }

    _parse(packet) {
        const text = packet && packet.data !== undefined ? packet.data : packet;
        if (typeof text !== 'string') return null;
        try {
            const obj = JSON.parse(text);
            if (!obj || typeof obj !== 'object') return null;
            return obj;
        } catch (e) {
            return null;
        }
    }

    _dispatch(parsed) {
        const tag = parsed.tag;
        const payload = {};
        for (const key in parsed) {
            if (key !== 'tag') payload[key] = parsed[key];
        }
        const callback = this.callbacks[tag];
        if (typeof callback === 'function') {
            callback(payload);
        }
    }

    _emitEvent(name) {
        const listeners = this.eventListeners.slice();
        for (let i = 0; i < listeners.length; i++) {
            try {
                listeners[i](name);
            } catch (e) {
                console.error('interconn event listener error: ' + (e && e.message));
            }
        }
    }

    /**
     * @param {string} tag
     * @param {Function} callback
     */
    addListener(tag, callback) {
        this.callbacks[tag] = callback;
    }

    removeListener(tag) {
        delete this.callbacks[tag];
    }

    addEventListener(callback) {
        this.eventListeners.push(callback);
        return this.eventListeners.length - 1;
    }

    removeEventListener(index) {
        this.eventListeners.splice(index, 1);
    }

    /**
     * 出站：整包对象交给平台，由平台序列化后发给手机端。
     * @param {string} tag
     * @param {Object} payload
     * @returns {Promise<void>}
     */
    send(tag, payload) {
        const data = typeof payload === 'object' && payload !== null
            ? Object.assign({}, payload, { tag })
            : { msg: payload, tag };
        return new Promise((resolve, reject) => {
            this.conn.send({
                data,
                success: resolve,
                fail: (res) => reject(new Error((res && res.data) || 'interconnect send failed'))
            });
        });
    }

    /**
     * 官方 getReadyState：status 1 连接成功 / 2 连接断开。
     * @returns {Promise<Object>} { status, code? }
     */
    getReadyState() {
        return new Promise((resolve) => {
            try {
                this.conn.getReadyState({
                    success: (res) => resolve({ status: (res && res.status) || 0 }),
                    fail: (res, code) => resolve({ status: 0, code })
                });
            } catch (e) {
                resolve({ status: 0, code: 1000 });
            }
        });
    }

    /**
     * 官方 diagnosis：0 OK / 204 连接超时 / 1001 手机应用未安装 / 1000 其他。
     * @param {number} [timeout] 毫秒，默认 3000
     * @returns {Promise<Object>} { status, code? }
     */
    diagnosis(timeout) {
        return new Promise((resolve) => {
            try {
                this.conn.diagnosis({
                    timeout: timeout || 3000,
                    success: (res) => resolve({ status: (res && res.status) || 0 }),
                    fail: (res, code) => resolve({ status: 1000, code })
                });
            } catch (e) {
                resolve({ status: 1000, code: 1000 });
            }
        });
    }

    /**
     * 注册一个 interconnModule（静态 __interconnModule__ = true）。
     * 模块拿到的是绑定好自身 tag 的 send / addListener。
     */
    register(module) {
        if (typeof module !== 'function') throw new Error('module must be a function');
        if (!module.__interconnModule__) throw new Error('module must be a interconnModule');
        return new module({
            send: (payload) => this.send(module.name, payload),
            addListener: (callback) => this.addListener(module.name, callback),
            conn: this.conn,
            removeListener: () => this.removeListener(module.name),
            setEventListener: (listener) => this.addEventListener(listener)
        });
    }
}

export class interconnModule {
    static "__interconnModule__" = true;
}
