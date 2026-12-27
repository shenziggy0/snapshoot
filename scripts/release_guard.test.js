import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workflowsDir = path.join(rootDir, '.github', 'workflows');
const macosPackageScriptPath = path.join(rootDir, 'scripts', 'package_macos.py');
const macosInstallHelpPath = path.join(rootDir, 'docs', 'install', 'macOS安装说明.txt');

export function checkReleaseWorkflows(workflowEntries) {
    const errors = [];

    for (const { name, content } of workflowEntries) {
        if (/pnpm\s+tauri\s+build[^\n]*--bundles\s+[^\n]*\bdmg\b/.test(content)) {
            errors.push(`${name}: macOS DMG 必须经由 scripts/package_macos.py 打包，禁止直接 --bundles dmg`);
        }
        if (/--bundles\s+app\b/.test(content) && !content.includes('scripts/package_macos.py')) {
            errors.push(`${name}: 构建了 macOS .app 但未调用 scripts/package_macos.py 签名与打包`);
        }
    }

    const releaseWorkflow = workflowEntries.find((entry) => entry.name === 'package.yml');
    if (!releaseWorkflow) {
        errors.push('缺少正式发布工作流 .github/workflows/package.yml');
    } else {
        const typecheckMatches = releaseWorkflow.content.match(/run:\s*pnpm\s+typecheck\b/g) || [];
        const testMatches = releaseWorkflow.content.match(/run:\s*pnpm\s+test\b/g) || [];
        if (typecheckMatches.length < 2) {
            errors.push(`package.yml: macOS 与 Windows 构建均须执行 pnpm typecheck（当前仅 ${typecheckMatches.length} 处）`);
        }
        if (testMatches.length < 2) {
            errors.push(`package.yml: macOS 与 Windows 构建均须执行 pnpm test（当前仅 ${testMatches.length} 处）`);
        }
    }

    return errors;
}

export function checkMacosPackageScript(scriptSource, helpFileExists, helpFileSize) {
    const errors = [];

    if (!scriptSource.includes('docs/install/macOS安装说明.txt')) {
        errors.push('scripts/package_macos.py 未引用 docs/install/macOS安装说明.txt');
    }
    if (!helpFileExists || helpFileSize <= 0) {
        errors.push('缺少非空的随包说明文件 docs/install/macOS安装说明.txt');
    }
    if (!/codesign["'][^)\n]*--verify["'][^)\n]*--deep["'][^)\n]*--strict/.test(scriptSource)) {
        errors.push('scripts/package_macos.py 缺少 codesign --verify --deep --strict 签名校验');
    }
    if (!/hdiutil["'][^)\n]*verify/.test(scriptSource)) {
        errors.push('scripts/package_macos.py 缺少 hdiutil verify 镜像校验');
    }

    return errors;
}

test('all GitHub workflows enforce typecheck, tests, and unified macOS DMG packaging', () => {
    const workflowEntries = fs
        .readdirSync(workflowsDir)
        .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
        .sort()
        .map((name) => ({
            name,
            content: fs.readFileSync(path.join(workflowsDir, name), 'utf8'),
        }));

    assert.deepEqual(checkReleaseWorkflows(workflowEntries), []);
});

test('macOS packaging script enforces inside-out codesign verification and bundles install help', () => {
    const scriptSource = fs.readFileSync(macosPackageScriptPath, 'utf8');
    const helpExists = fs.existsSync(macosInstallHelpPath);
    const helpSize = helpExists ? fs.statSync(macosInstallHelpPath).size : 0;

    assert.deepEqual(checkMacosPackageScript(scriptSource, helpExists, helpSize), []);
});

test('release guards reject direct dmg bundles, missing typecheck, and unverified packaging scripts', () => {
    const badWorkflowErrors = checkReleaseWorkflows([
        {
            name: 'package.yml',
            content: 'run: pnpm test\nrun: pnpm tauri build --bundles dmg',
        },
    ]);
    assert.ok(badWorkflowErrors.some((msg) => msg.includes('--bundles dmg')));
    assert.ok(badWorkflowErrors.some((msg) => msg.includes('pnpm typecheck')));

    const badScriptErrors = checkMacosPackageScript('hdiutil create', false, 0);
    assert.ok(badScriptErrors.some((msg) => msg.includes('macOS安装说明.txt')));
    assert.ok(badScriptErrors.some((msg) => msg.includes('codesign --verify --deep --strict')));
    assert.ok(badScriptErrors.some((msg) => msg.includes('hdiutil verify')));
});
