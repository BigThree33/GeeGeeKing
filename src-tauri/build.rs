fn main() {
    println!("cargo:rerun-if-changed=binaries");
    if let Ok(target) = std::env::var("TARGET") {
        let ext = if target.contains("windows") {
            ".exe"
        } else {
            ""
        };
        let sidecar = std::path::PathBuf::from("binaries")
            .join(format!("geegeeking-mcp-{target}{ext}"));
        if !sidecar.exists() {
            if let Some(parent) = sidecar.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            // 在单独执行 cargo test / clippy 尚未预构建 sidecar 时创建占位文件以通过 tauri-build 检查；
            // 正式打包通过 scripts/build-sidecar.mjs 编译真实 release 二进制覆盖该路径。
            let _ = std::fs::write(&sidecar, b"");
        }
    }
    tauri_build::build();
}
