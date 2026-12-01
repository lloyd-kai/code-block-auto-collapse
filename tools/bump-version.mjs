// 一键同步插件版本号到所有关联文件，避免手动修改遗漏导致 validate 失败。
//
// 同步范围：
//   1. manifest.json（version，及可选 minAppVersion）
//   2. package.json（version）
//   3. package-lock.json（顶层 version 与 packages[""].version）
//   4. versions.json（追加或重置为当前版本映射）
//   5. README.md（英文 Version 行、中文 版本 行及 ZIP 引用）
//
// 用法：
//   npm run bump -- 0.1.0
//   npm run bump -- 0.1.0 --reset-versions
//   npm run bump -- 0.2.0 --min-app 1.13.0 --dry-run
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER_RE = /^\d+\.\d+\.\d+$/;

function parseArgs(argv) {
	let version = "";
	let minAppVersion = "";
	let resetVersions = false;
	let dryRun = false;

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--reset-versions") {
			resetVersions = true;
		} else if (arg === "--dry-run") {
			dryRun = true;
		} else if (arg === "--min-app") {
			minAppVersion = argv[i + 1] ?? "";
			i += 1;
		} else if (arg === "-h" || arg === "--help") {
			printUsage();
			process.exit(0);
		} else if (!arg.startsWith("-") && !version) {
			version = arg;
		} else {
			console.error(`无法识别的参数：${arg}`);
			printUsage();
			process.exit(1);
		}
	}

	if (!version) {
		console.error("缺少目标版本号。");
		printUsage();
		process.exit(1);
	}
	if (!SEMVER_RE.test(version)) {
		console.error(`版本号必须为纯数字三段式（例如 0.1.0），当前为：${JSON.stringify(version)}`);
		process.exit(1);
	}
	if (minAppVersion && !SEMVER_RE.test(minAppVersion)) {
		console.error(`minAppVersion 必须为纯数字三段式，当前为：${JSON.stringify(minAppVersion)}`);
		process.exit(1);
	}

	return { version, minAppVersion, resetVersions, dryRun };
}

function printUsage() {
	console.log("用法：npm run bump -- <x.y.z> [--min-app <x.y.z>] [--reset-versions] [--dry-run]");
}

function detectIndent(text) {
	const match = text.match(/^(\t|  +)"/m);
	return match ? match[1] : "  ";
}

function writeIfChanged(filePath, nextContent, dryRun, updated) {
	const prevContent = existsSync(filePath) ? readFileSync(filePath, "utf8") : "";
	if (prevContent === nextContent) return;
	if (!dryRun) writeFileSync(filePath, nextContent, "utf8");
	updated.push(filePath);
}

const { version, minAppVersion, resetVersions, dryRun } = parseArgs(process.argv.slice(2));
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const updated = [];

// 1. manifest.json
const manifestPath = join(root, "manifest.json");
const manifestRaw = readFileSync(manifestPath, "utf8");
const manifest = JSON.parse(manifestRaw);
const prevVersion = manifest.version;
const effectiveMinApp = minAppVersion || manifest.minAppVersion;
manifest.version = version;
manifest.minAppVersion = effectiveMinApp;
writeIfChanged(manifestPath, `${JSON.stringify(manifest, null, detectIndent(manifestRaw))}\n`, dryRun, updated);

// 2. package.json
const pkgPath = join(root, "package.json");
const pkgRaw = readFileSync(pkgPath, "utf8");
const pkg = JSON.parse(pkgRaw);
pkg.version = version;
writeIfChanged(pkgPath, `${JSON.stringify(pkg, null, detectIndent(pkgRaw))}\n`, dryRun, updated);

// 3. package-lock.json
const lockPath = join(root, "package-lock.json");
if (existsSync(lockPath)) {
	const lockRaw = readFileSync(lockPath, "utf8");
	const lock = JSON.parse(lockRaw);
	lock.version = version;
	if (lock.packages && lock.packages[""]) {
		lock.packages[""].version = version;
	}
	writeIfChanged(lockPath, `${JSON.stringify(lock, null, detectIndent(lockRaw))}\n`, dryRun, updated);
}

// 4. versions.json
const versionsPath = join(root, "versions.json");
const versionsRaw = existsSync(versionsPath) ? readFileSync(versionsPath, "utf8") : "{}\n";
const existingVersions = JSON.parse(versionsRaw);
const nextVersions = resetVersions
	? { [version]: effectiveMinApp }
	: { [version]: effectiveMinApp, ...existingVersions };
nextVersions[version] = effectiveMinApp;
writeIfChanged(versionsPath, `${JSON.stringify(nextVersions, null, detectIndent(versionsRaw))}\n`, dryRun, updated);

// 5. README.md（英文半篇、中文半篇以及发布 ZIP 文件名）
const readmePath = join(root, "README.md");
if (existsSync(readmePath)) {
	const readmeRaw = readFileSync(readmePath, "utf8");
	let nextReadme = readmeRaw
		.replace(/^(\*\*Version )\d+\.\d+\.\d+(\*\*)/m, `$1${version}$2`)
		.replace(/^(\*\*版本 )\d+\.\d+\.\d+(\*\*)/m, `$1${version}$2`)
		.replace(/code-block-auto-collapse-\d+\.\d+\.\d+\.zip/g, `code-block-auto-collapse-${version}.zip`);

	if (!new RegExp(`^\\*\\*Version ${version.replace(/\./g, "\\.")}\\*\\*`, "m").test(nextReadme)) {
		console.warn("警告：README.md 英文半篇未匹配到 **Version x.y.z** 行");
	}
	if (!new RegExp(`^\\*\\*版本 ${version.replace(/\./g, "\\.")}\\*\\*`, "m").test(nextReadme)) {
		console.warn("警告：README.md 中文半篇未匹配到 **版本 x.y.z** 行");
	}
	writeIfChanged(readmePath, nextReadme, dryRun, updated);
}

const modeLabel = dryRun ? "（dry-run 预览）" : "";
console.log(`版本同步${modeLabel}：${prevVersion} -> ${version}（minAppVersion: ${effectiveMinApp}）`);
if (updated.length === 0) {
	console.log("所有文件已是目标版本，无需修改。");
} else {
	for (const filePath of updated) {
		console.log(`  - ${filePath.slice(root.length + 1)}`);
	}
}
console.log("提示：请同步更新 CHANGELOG.md，然后运行 npm run preflight 验证。");
