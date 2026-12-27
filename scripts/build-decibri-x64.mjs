/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 인텔 맥(x86_64)용 USB 소리 입력 부품(decibri)을 원본에서 직접 만듭니다.
 * decibri는 npm에 애플 실리콘 맥용만 올리고 인텔 맥용은 올리지 않아서,
 * 같은 버전의 원본을 받아 인텔용으로 교차 빌드합니다. (Apache-2.0)
 * 필요한 것: 사용자 폴더에 깔린 Rust(rustup)와 x86_64-apple-darwin 대상.
 * 결과물은 macos/build/decibri-darwin-x64/에 두고 git에 올리지 않습니다.
 */

import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = path.join(ROOT, 'macos', 'build');
const SRC = path.join(BUILD, 'decibri-src');
export const DECIBRI_X64_DIR = path.join(BUILD, 'decibri-darwin-x64');

/** engine이 쓰는 decibri 버전과 그 원본 꼬리표·커밋. 버전을 올리면 같이 바꿉니다 */
const DECIBRI_VERSION = '5.8.0';
const DECIBRI_TAG = 'npm-v5.8.0';
const DECIBRI_COMMIT = '555d416b55480cfba1cb7e45bd34bfae7bfb558a';
const DECIBRI_REPO = 'https://github.com/decibri/decibri.git';
const RUST_TARGET = 'x86_64-apple-darwin';
const NODE_FILE = 'decibri.darwin-x64.node';

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} 실패`);
  }
}

function output(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  return result.status === 0 ? result.stdout.trim() : '';
}

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

function findRustTool(name) {
  const home = process.env.HOME || '';
  const candidates = [home ? path.join(home, '.cargo', 'bin', name) : '', name].filter(Boolean);
  for (const candidate of candidates) {
    if (spawnSync(candidate, ['--version'], { encoding: 'utf8' }).status === 0) return candidate;
  }
  return '';
}

/** Xcode 빌드 단계의 환경 변수가 Rust 빌드에 섞이지 않게 꼭 필요한 것만 넘깁니다 */
function cleanEnv() {
  const home = process.env.HOME || '';
  return {
    HOME: home,
    PATH: [path.join(home, '.cargo', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
    DEVELOPER_DIR: process.env.DEVELOPER_DIR || '/Applications/Xcode.app/Contents/Developer',
    MACOSX_DEPLOYMENT_TARGET: '13.0',
  };
}

async function installedDecibriVersion() {
  const candidates = [
    path.join(ROOT, 'engine', 'node_modules', 'decibri', 'package.json'),
    path.join(ROOT, 'node_modules', 'decibri', 'package.json'),
  ];
  for (const file of candidates) {
    if (await exists(file)) return JSON.parse(await readFile(file, 'utf8')).version;
  }
  return '';
}

async function ensureSource(env) {
  if (!(await exists(path.join(SRC, '.git')))) {
    await rm(SRC, { recursive: true, force: true });
    run('git', ['clone', '--depth', '1', '--branch', DECIBRI_TAG, DECIBRI_REPO, SRC], { env });
  }
  const head = output('git', ['-C', SRC, 'rev-parse', 'HEAD'], { env });
  if (head !== DECIBRI_COMMIT) {
    throw new Error(`decibri 원본 커밋이 다릅니다(${head || '없음'}). ${SRC}를 지우고 다시 하세요.`);
  }
}

/**
 * 인텔용 decibri 패키지 폴더를 준비하고 그 경로를 돌려줍니다.
 * 이미 같은 커밋으로 만든 결과가 있으면 다시 빌드하지 않습니다.
 */
export async function ensureDecibriX64() {
  const installed = await installedDecibriVersion();
  if (installed && installed !== DECIBRI_VERSION) {
    throw new Error(
      `engine의 decibri가 ${installed}입니다. scripts/build-decibri-x64.mjs의 버전·꼬리표·커밋을 같이 올리세요.`,
    );
  }
  const stampFile = path.join(DECIBRI_X64_DIR, 'BUILT_FROM');
  if (
    (await exists(path.join(DECIBRI_X64_DIR, NODE_FILE))) &&
    (await exists(stampFile)) &&
    (await readFile(stampFile, 'utf8')).trim() === DECIBRI_COMMIT
  ) {
    return DECIBRI_X64_DIR;
  }

  const cargo = findRustTool('cargo');
  if (!cargo) {
    throw new Error(
      '인텔 맥용 소리 입력 부품을 만들 Rust가 없습니다. rustup으로 Rust와 x86_64-apple-darwin 대상을 설치하세요.',
    );
  }
  const env = cleanEnv();
  const rustup = findRustTool('rustup');
  if (rustup) run(rustup, ['target', 'add', RUST_TARGET], { env });

  await ensureSource(env);
  run(cargo, ['build', '--release', '--locked', '-p', 'decibri-node', '--target', RUST_TARGET], { cwd: SRC, env });

  const built = path.join(SRC, 'target', RUST_TARGET, 'release', 'libdecibri_node.dylib');
  await rm(DECIBRI_X64_DIR, { recursive: true, force: true });
  await mkdir(DECIBRI_X64_DIR, { recursive: true });
  const dest = path.join(DECIBRI_X64_DIR, NODE_FILE);
  await cp(built, dest);
  run('install_name_tool', ['-id', `@rpath/${NODE_FILE}`, dest], { env });
  await cp(path.join(SRC, 'LICENSE'), path.join(DECIBRI_X64_DIR, 'LICENSE'));
  const pkg = {
    name: '@decibri/decibri-darwin-x64',
    version: DECIBRI_VERSION,
    os: ['darwin'],
    cpu: ['x64'],
    main: NODE_FILE,
    license: 'Apache-2.0',
    description: 'decibri native binary for macOS x64 (Smart Mix에서 원본으로 직접 빌드)',
  };
  await writeFile(path.join(DECIBRI_X64_DIR, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  await writeFile(stampFile, `${DECIBRI_COMMIT}\n`, 'utf8');
  return DECIBRI_X64_DIR;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  ensureDecibriX64()
    .then((dir) => console.log(`인텔 맥용 소리 입력 부품을 준비했습니다: ${dir}`))
    .catch((error) => {
      console.error(error instanceof Error ? error.message : '인텔 맥용 소리 입력 부품을 만들지 못했습니다.');
      process.exit(1);
    });
}
