/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 맥 앱 안에 넣을 현장 엔진을 모읍니다.
 * Node 실행 파일, 엔진, 화면, 실행에 필요한 모듈을 앱 자원 폴더에 둡니다.
 * 결과물은 git에 올리지 않습니다.
 */

import { spawnSync } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { chmod, cp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { ensureDecibriX64 } from './build-decibri-x64.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE_VERSION = '22.14.0';
const CACHE = path.join(ROOT, 'macos', 'build', 'node-dist');

function argValue(flag) {
  const index = process.argv.indexOf(flag);
  if (index < 0 || index + 1 >= process.argv.length) return '';
  return process.argv[index + 1];
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} 실패`);
  }
}

function findTool(name) {
  const home = process.env.HOME || '';
  const candidates = [
    `/opt/homebrew/bin/${name}`,
    `/usr/local/bin/${name}`,
    home ? path.join(home, '.local', 'bin', name) : '',
    name,
  ].filter(Boolean);
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['--version'], { encoding: 'utf8' });
    if (probe.status === 0) return candidate;
  }
  throw new Error(`${name}을 찾지 못했습니다.`);
}

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

async function download(url, dest) {
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`Node를 받지 못했습니다: ${url}`);
  }
  await mkdir(path.dirname(dest), { recursive: true });
  await pipeline(response.body, createWriteStream(dest));
}

async function ensureNode(arch) {
  const folder = `node-v${NODE_VERSION}-darwin-${arch}`;
  const binary = path.join(CACHE, folder, 'bin', 'node');
  if (await exists(binary)) return binary;
  const tarName = `${folder}.tar.gz`;
  const tarPath = path.join(CACHE, tarName);
  if (!(await exists(tarPath))) {
    await download(`https://nodejs.org/dist/v${NODE_VERSION}/${tarName}`, tarPath);
  }
  run('tar', ['-xzf', tarPath, '-C', CACHE]);
  if (!(await exists(binary))) {
    throw new Error(`Node ${arch} 실행 파일이 없습니다.`);
  }
  return binary;
}

function realPackage(name) {
  const candidates = [
    path.join(ROOT, 'engine', 'node_modules', name),
    path.join(ROOT, 'node_modules', name),
  ];
  return candidates;
}

async function resolvePackage(name) {
  for (const candidate of realPackage(name)) {
    if (await exists(candidate)) {
      return path.resolve(candidate);
    }
  }
  const pnpmRoot = path.join(ROOT, 'node_modules', '.pnpm');
  if (await exists(pnpmRoot)) {
    const prefix = `${name.replace('/', '+')}@`;
    const entries = await readdir(pnpmRoot);
    const match = entries.find((entry) => entry.startsWith(prefix));
    if (match) {
      const nested = path.join(pnpmRoot, match, 'node_modules', name);
      if (await exists(nested)) return nested;
    }
  }
  throw new Error(`실행 모듈 ${name}을 찾지 못했습니다. 먼저 pnpm install을 하세요.`);
}

async function copyPackage(name, destRoot) {
  const source = await resolvePackage(name);
  const dest = path.join(destRoot, name);
  await mkdir(path.dirname(dest), { recursive: true });
  await cp(source, dest, { recursive: true, dereference: true });
}

async function copyShared(destRoot) {
  const dest = path.join(destRoot, '@console-ai-hub', 'shared');
  await mkdir(dest, { recursive: true });
  await cp(path.join(ROOT, 'shared', 'package.json'), path.join(dest, 'package.json'));
  await cp(path.join(ROOT, 'shared', 'dist'), path.join(dest, 'dist'), { recursive: true });
}

async function walkFiles(dir, found = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkFiles(full, found);
      continue;
    }
    found.push(full);
  }
  return found;
}

function shouldSign(file) {
  return file.endsWith('.node') || file.endsWith('.dylib');
}

function signNested(file, identity, entitlements, identifier) {
  const ident = identifier ? ['--identifier', identifier] : [];
  if (!identity || identity === '-') {
    run('codesign', ['--force', '--sign', '-', '--entitlements', entitlements, ...ident, file]);
    return;
  }
  const timestamp = identity.includes('Development') ? '--timestamp=none' : '--timestamp';
  run('codesign', [
    '--force',
    '--options',
    'runtime',
    timestamp,
    '--entitlements',
    entitlements,
    ...ident,
    '--sign',
    identity,
    file,
  ]);
}

async function main() {
  const app = argValue('--app');
  const out = app
    ? path.join(app, 'Contents', 'Resources')
    : (argValue('--out') || path.join(ROOT, 'macos', 'build', 'engine-bundle'));
  const helpersOut = app
    ? path.join(app, 'Contents', 'Helpers')
    : path.join(out, 'Helpers');
  const identity = process.env.EXPANDED_CODE_SIGN_IDENTITY || process.env.CODE_SIGN_IDENTITY || '';
  const entitlements = path.join(ROOT, 'macos', 'SmartMix', 'Node.entitlements');
  const pnpm = findTool('pnpm');

  run(pnpm, ['build'], { cwd: ROOT });

  const engineOut = path.join(out, 'engine');
  const uiOut = path.join(out, 'ui', 'dist');
  await rm(engineOut, { recursive: true, force: true });
  await rm(path.join(out, 'ui'), { recursive: true, force: true });
  await rm(helpersOut, { recursive: true, force: true });
  await mkdir(path.join(engineOut, 'dist'), { recursive: true });
  await mkdir(path.join(engineOut, 'node_modules'), { recursive: true });
  await mkdir(uiOut, { recursive: true });
  await mkdir(helpersOut, { recursive: true });

  await cp(path.join(ROOT, 'engine', 'package.json'), path.join(engineOut, 'package.json'));
  await cp(path.join(ROOT, 'engine', 'dist'), path.join(engineOut, 'dist'), { recursive: true });
  await cp(path.join(ROOT, 'ui', 'dist'), uiOut, { recursive: true });
  await copyShared(path.join(engineOut, 'node_modules'));
  await copyPackage('ws', path.join(engineOut, 'node_modules'));
  await copyPackage('node-osc', path.join(engineOut, 'node_modules'));
  await copyPackage('decibri', path.join(engineOut, 'node_modules'));
  await copyPackage('@decibri/decibri-darwin-arm64', path.join(engineOut, 'node_modules'));
  // 인텔 맥(아이맥 등)은 npm에 부품이 없어 원본으로 직접 만든 것을 넣습니다
  const decibriX64 = await ensureDecibriX64();
  await cp(decibriX64, path.join(engineOut, 'node_modules', '@decibri', 'decibri-darwin-x64'), {
    recursive: true,
    filter: (src) => path.basename(src) !== 'BUILT_FROM',
  });

  const armNode = await ensureNode('arm64');
  const x64Node = await ensureNode('x64');
  const helperApp = path.join(helpersOut, 'SmartMixEngine.app');
  const helperMacOS = path.join(helperApp, 'Contents', 'MacOS');
  await mkdir(helperMacOS, { recursive: true });
  await cp(
    path.join(ROOT, 'macos', 'SmartMix', 'EngineHelper-Info.plist'),
    path.join(helperApp, 'Contents', 'Info.plist'),
  );
  const helperBin = path.join(helperMacOS, 'SmartMixEngine');
  run('lipo', ['-create', armNode, x64Node, '-output', helperBin]);
  await chmod(helperBin, 0o755);
  await writeFile(path.join(engineOut, 'BUNDLED'), 'Smart Mix bundled engine\n', 'utf8');

  const nested = (await walkFiles(engineOut)).filter(shouldSign);
  for (const file of nested) {
    signNested(file, identity, entitlements);
  }
  // TestFlight는 서명 이름과 도우미 앱의 번들 ID가 같아야 받습니다.
  const helperId = 'com.anyplan75.smartmix.mac.engine';
  signNested(helperBin, identity, entitlements, helperId);
  signNested(helperApp, identity, entitlements, helperId);
  console.log(`맥 앱 엔진을 모았습니다: ${out}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : '맥 앱 엔진을 모으지 못했습니다.');
  process.exit(1);
});
