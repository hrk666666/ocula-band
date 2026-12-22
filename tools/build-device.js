#!/usr/bin/env node
/**
 * build-device.js — 按设备组装并构建 VN 引擎 rpk
 *
 * 设计（对齐电子书 yeyu-band 的"共享内核 + 设备差异化页面"分支模型）：
 *   src/                    共享基线（引擎内核 + utils + 页面逻辑）
 *   devices/<id>/pages/     设备专属页面覆盖（可选，存在则整文件覆盖基线）
 *   devices/devices.json    设备矩阵（designWidth / features / package）
 *
 * 流程：
 *   1. 复制 src/ → .build/<device>/src/（实体拷贝，不依赖 symlink，规避平台差异）
 *   2. 读 devices.json，patch manifest.json：designWidth / features / package / versionName
 *   3. 若 devices/<id>/pages/ 下有同名 ux，覆盖基线页面
 *   4. 在临时工程根生成 package.json / quickapp.config.js / sign（软链到工程根）
 *   5. 调用 aiot build，产物迁出到 dist/<device>/
 *
 * 用法：
 *   node tools/build-device.js            # 构建全部设备
 *   node tools/build-device.js o62        # 只构建 o62
 *   node tools/build-device.js o62 --release  # 生产模式（需 sign/ 密钥）
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DEVICES_FILE = path.join(ROOT, 'devices', 'devices.json');
const SRC = path.join(ROOT, 'src');
const BUILD_ROOT = path.join(ROOT, '.build');
const DIST_ROOT = path.join(ROOT, 'dist');
const AIOT = process.env.AIOT_BIN || path.join(ROOT, '..', 'tools', 'node_modules', '.bin', 'aiot');

// 版权内容（原厂立绘/剧本/背景/角色图）与内置示例的大素材不进 rpk：
// 游戏内容走手机端 .vpkg 传输（落到 internal://files/vn/g/<id>/res/），
// rpk 只带引擎与 UI 资源（约 300 KB）。旧工作副本在 .excluded/（不入库、不打包）。
const RPK_EXCLUDE = new Set([
  'common/ev',
  'common/scn',
  'common/ch',
  'common/bg',
  'common/sd',
  'common/audio',
  'common/game.txt'
]);

function isExcluded(rel) {
  if (RPK_EXCLUDE.has(rel)) return true;
  for (const p of RPK_EXCLUDE) {
    if (rel === p || rel.startsWith(p + '/')) return true;
  }
  return false;
}

function copyDir(src, dst, rel = '') {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const relChild = rel ? `${rel}/${entry.name}` : entry.name;
    if (isExcluded(relChild)) {
      console.log(`  [skip] ${relChild}`);
      continue;
    }
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d, relChild);
    else fs.copyFileSync(s, d);
  }
}

function patchManifest(device, base) {
  const manifestPath = path.join(BUILD_ROOT, device.id, 'src', 'manifest.json');
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  if (base.package) m.package = base.package;
  if (base.deviceTypeList) m.deviceTypeList = base.deviceTypeList;
  m.config = m.config || {};
  m.config.designWidth = device.designWidth;

  const features = Array.from(new Set([...(base.features || []), ...(device.featureExtra || [])]));
  m.features = features.map(name => ({ name }));

  if (base.minPlatformVersion) m.minPlatformVersion = base.minPlatformVersion;
  // 设备标识写进 versionName 便于产物辨识与握手诊断：26.6.1.o62
  // 手机端按 a.b（26.6）判定兼容，c 段及之后不限。
  m.versionName = `${m.versionName}.${device.id}`;
  fs.writeFileSync(manifestPath, JSON.stringify(m, null, 2) + '\n');
}

function applyPageOverrides(device) {
  const overDir = path.join(ROOT, 'devices', device.id, 'pages');
  if (!fs.existsSync(overDir)) return;
  const dstPages = path.join(BUILD_ROOT, device.id, 'src', 'pages');
  for (const file of fs.readdirSync(overDir)) {
    const s = path.join(overDir, file);
    const d = path.join(dstPages, file);
    if (fs.statSync(s).isFile()) {
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(s, d);
      console.log(`  [override] ${device.id}/pages/${file}`);
    }
  }
}

function setupProjectRoot(device) {
  const proj = path.join(BUILD_ROOT, device.id);
  // package.json：沿用工程根，但去掉 scripts 里的 install 钩子依赖
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  pkg.name = `vn-engine-${device.id}`;
  fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
  // quickapp.config.js
  fs.copyFileSync(path.join(ROOT, 'quickapp.config.js'), path.join(proj, 'quickapp.config.js'));
  // sign：优先工程根 sign/，否则用 tools 自带测试密钥
  const signDst = path.join(proj, 'sign');
  if (!fs.existsSync(signDst)) {
    const rootSign = path.join(ROOT, 'sign');
    if (fs.existsSync(rootSign)) copyDir(rootSign, signDst);
  }
  // node_modules 软链：让 aiot 在临时工程内能解析依赖
  const nmLink = path.join(proj, 'node_modules');
  if (!fs.existsSync(nmLink)) {
    const toolNm = path.join(ROOT, '..', 'tools', 'node_modules');
    fs.symlinkSync(toolNm, nmLink, 'dir');
  }
}

function buildDevice(device, base, release) {
  console.log(`\n=== 构建设备 ${device.id} (${device.label}) designWidth=${device.designWidth} ===`);
  const proj = path.join(BUILD_ROOT, device.id);
  fs.rmSync(proj, { recursive: true, force: true });
  copyDir(SRC, path.join(proj, 'src'));
  patchManifest(device, base);
  applyPageOverrides(device);
  setupProjectRoot(device);

  const cmd = release ? 'release' : 'build';
  // release 显式带 --enable-jsc：quickapp.config.js 的 cli.enableJsc 也会生效，
  // 这里再写一次参数，避免配置合并行为变化时静默退回明文 js。
  const args = release ? ['release', '--enable-jsc'] : ['build'];
  try {
    execFileSync(AIOT, args, {
      cwd: proj,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      env: { ...process.env }
    });
  } catch (e) {
    console.error(`  aiot ${cmd} 失败:`, (e.stderr || e.stdout || e.message || '').toString().slice(-800));
    return false;
  }

  // 找产物 rpk，迁出到 dist/<device>/
  const distSrc = path.join(proj, 'dist');
  const outDir = path.join(DIST_ROOT, device.id);
  fs.mkdirSync(outDir, { recursive: true });
  if (fs.existsSync(distSrc)) {
    for (const f of fs.readdirSync(distSrc)) {
      fs.copyFileSync(path.join(distSrc, f), path.join(outDir, f));
      console.log(`  ✓ ${path.relative(ROOT, path.join(outDir, f))}`);
    }
  }
  return true;
}

function main() {
  const cfg = JSON.parse(fs.readFileSync(DEVICES_FILE, 'utf8'));
  const only = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : null;
  const release = process.argv.includes('--release');
  const targets = only ? cfg.devices.filter(d => d.id === only) : cfg.devices;

  if (only && targets.length === 0) {
    console.error(`未知设备: ${only}`);
    console.error('可选:', cfg.devices.map(d => d.id).join(', '));
    process.exit(1);
  }

  fs.mkdirSync(BUILD_ROOT, { recursive: true });
  fs.mkdirSync(DIST_ROOT, { recursive: true });

  let ok = 0;
  for (const d of targets) {
    if (buildDevice(d, cfg._base, release)) ok++;
  }
  console.log(`\n完成: ${ok}/${targets.length} 设备构建成功`);
  process.exit(ok === targets.length ? 0 : 1);
}

main();
