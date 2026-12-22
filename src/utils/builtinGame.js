/**
 * builtinGame.js — 打包内置内容包（`/common`）的只读取描述
 *
 * 内置示例不写进 lib.json：`__default__` 这条记录由打包资源推导而来
 * （`file.readText` 支持应用资源路径 `/common/game.txt`，官方文档已注明）。
 * 读取失败（资源被裁掉 / 路径异常）返回 null，书架只显示传输来的游戏。
 */
import file from '@system.file';
import runAsyncFunc from './runAsyncFunc.js';

const BUILTIN_GAME_TXT = '/common/game.txt';
const BUILTIN_ID = '__default__';

let cache = null;

/** 内置游戏条目；不存在时返回 null。 */
export async function getBuiltinGame() {
  if (cache) return cache;
  try {
    const res = await runAsyncFunc(file.readText, { uri: BUILTIN_GAME_TXT });
    const cfg = JSON.parse(res.text);
    const title = cfg && typeof cfg.title === 'string' && cfg.title ? cfg.title : '内置示例';
    cache = { id: BUILTIN_ID, title, builtin: true };
    return cache;
  } catch (e) {
    return null;
  }
}
