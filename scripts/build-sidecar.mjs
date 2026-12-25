import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tauriDir = join(rootDir, "src-tauri");

const rustcInfo = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
const hostMatch = rustcInfo.match(/^host:\s*(\S+)/m);
if (!hostMatch) {
  throw new Error("无法从 rustc -vV 解析目标三元组");
}
const targetTriple = hostMatch[1];
const ext = process.platform === "win32" ? ".exe" : "";

execFileSync(
  "cargo",
  ["build", "--manifest-path", join(tauriDir, "Cargo.toml"), "-p", "geegeeking-mcp", "--release"],
  { stdio: "inherit", cwd: rootDir },
);

const builtBinary = join(tauriDir, "target", "release", `geegeeking-mcp${ext}`);
if (!existsSync(builtBinary)) {
  throw new Error(`未找到编译产物：${builtBinary}`);
}

const binariesDir = join(tauriDir, "binaries");
mkdirSync(binariesDir, { recursive: true });
const destBinary = join(binariesDir, `geegeeking-mcp-${targetTriple}${ext}`);
copyFileSync(builtBinary, destBinary);
console.log(`Sidecar ready: ${destBinary}`);
