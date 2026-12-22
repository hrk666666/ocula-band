/**
 * storageUtils.js — 设备可用空间计算（移植自电子书 yeyu-band/src/utils/storageUtils.js）
 *
 * 各机型系统保留空间不同，直接用 getAvailableStorage 会低估手环真实可用空间，
 * 导致传输前误判"空间不足"。保留量按机型实测值扣减，未知机型按 0 处理。
 */

export function getReservedStorage(product) {
    if (!product) return 0;
    if (product === "REDMI Watch 6") return 120 * 1024 * 1024;
    if (product === "REDMI Watch 5") return 120 * 1024 * 1024;
    if (product === "Xiaomi Smart Band 9") return 64 * 1024 * 1024;
    if (product === "Xiaomi Smart Band 9 Pro") return 64 * 1024 * 1024;
    if (product === "Xiaomi Smart Band 8 Pro") return 84 * 1024 * 1024;
    if (product === "o65m") return 1024 * 1024 * 1024;
    if (product && product.indexOf("Xiaomi Smart Band 10") !== -1) return 90 * 1024 * 1024;
    return 0;
}

export function calculateStorageInfo(totalStorage, availableStorage, product) {
    const reservedStorage = getReservedStorage(product);
    const usedStorage = totalStorage - availableStorage;
    const actualAvailable = totalStorage - reservedStorage - usedStorage;
    return {
        totalStorage,
        availableStorage,
        reservedStorage,
        usedStorage,
        actualAvailable
    };
}

export function isStorageLow(actualAvailable) {
    return actualAvailable < 2 * 1024 * 1024;
}

export default { getReservedStorage, calculateStorageInfo, isStorageLow };
