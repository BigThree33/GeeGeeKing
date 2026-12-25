//! 一键写入 / 修复 Codex 与 Antigravity 的 GeeGeeKing MCP 接入配置。
//!
//! - 只增改 `geegeeking` 这一项，其余配置原样保留（TOML 使用 toml_edit 保留注释与格式，JSON 保留键顺序）；
//! - 写入前为原文件留一份带时间戳的 `.bak` 备份，并通过临时文件 + 原子替换落盘；
//! - 统一以「UTF-8 无 BOM」写回，并保持原有换行风格，避免宿主因 BOM 静默解析失败。

use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
};
use toml_edit::{Array, DocumentMut, Item, Table};

use crate::storage::current_time_millis;

pub const SERVER_KEY: &str = "geegeeking";
const UTF8_BOM: &str = "\u{feff}";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentTarget {
    Codex,
    Antigravity,
}

impl AgentTarget {
    fn host_name(self) -> &'static str {
        match self {
            AgentTarget::Codex => "Codex",
            AgentTarget::Antigravity => "Antigravity",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SetupState {
    /// 已接入且指向当前 MCP 程序
    Ready,
    /// 配置文件不存在或尚未添加 geegeeking
    Missing,
    /// 已配置但指向旧路径或程序不存在
    Stale,
    /// 文件带 UTF-8 BOM，宿主可能整份解析失败
    Bom,
    /// 文件格式错误，无法安全自动修改
    Invalid,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSetupStatus {
    pub target: AgentTarget,
    pub config_path: String,
    pub file_exists: bool,
    pub has_bom: bool,
    pub state: SetupState,
    pub configured_command: Option<String>,
    pub expected_command: String,
    pub detail: String,
    pub can_apply: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyOutcome {
    pub status: AgentSetupStatus,
    pub backup_path: Option<String>,
    pub message: String,
}

/// 返回各智能体的默认全局配置文件路径。
pub fn default_config_path(target: AgentTarget) -> Result<PathBuf, String> {
    match target {
        AgentTarget::Codex => {
            if let Some(custom) = std::env::var_os("CODEX_HOME") {
                let dir = PathBuf::from(custom);
                if !dir.as_os_str().is_empty() {
                    return Ok(dir.join("config.toml"));
                }
            }
            dirs::home_dir()
                .map(|home| home.join(".codex").join("config.toml"))
                .ok_or_else(|| "无法定位用户主目录".to_string())
        }
        AgentTarget::Antigravity => dirs::home_dir()
            .map(|home| home.join(".gemini").join("config").join("mcp_config.json"))
            .ok_or_else(|| "无法定位用户主目录".to_string()),
    }
}

fn strip_bom(text: &str) -> (&str, bool) {
    match text.strip_prefix(UTF8_BOM) {
        Some(rest) => (rest, true),
        None => (text, false),
    }
}

fn normalize_command(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('"').trim_matches('\'');
    let unified = trimmed.replace('/', "\\");
    if cfg!(windows) {
        unified.to_lowercase()
    } else {
        unified
    }
}

fn same_command(a: &str, b: &str) -> bool {
    normalize_command(a) == normalize_command(b)
}

/// 解析结果：Ok(Some(cmd)) 已配置；Ok(None) 未配置；Err 格式错误。
fn read_configured_command(target: AgentTarget, body: &str) -> Result<Option<String>, String> {
    if body.trim().is_empty() {
        return Ok(None);
    }
    match target {
        AgentTarget::Codex => {
            let doc = body
                .parse::<DocumentMut>()
                .map_err(|e| format!("TOML 解析失败：{}", e.to_string().trim()))?;
            Ok(doc
                .get("mcp_servers")
                .and_then(|servers| servers.get(SERVER_KEY))
                .and_then(|entry| entry.get("command"))
                .and_then(Item::as_str)
                .map(ToString::to_string))
        }
        AgentTarget::Antigravity => {
            let value: serde_json::Value =
                serde_json::from_str(body).map_err(|e| format!("JSON 解析失败：{e}"))?;
            if !value.is_object() {
                return Err("JSON 顶层必须是对象".into());
            }
            Ok(value
                .get("mcpServers")
                .and_then(|servers| servers.get(SERVER_KEY))
                .and_then(|entry| entry.get("command"))
                .and_then(serde_json::Value::as_str)
                .map(ToString::to_string))
        }
    }
}

/// 检查指定配置文件的接入状态（只读，不做任何修改）。
pub fn inspect_target(
    target: AgentTarget,
    config_path: &Path,
    expected_command: &str,
    binary_ready: bool,
) -> AgentSetupStatus {
    let host = target.host_name();
    let mut status = AgentSetupStatus {
        target,
        config_path: config_path.to_string_lossy().to_string(),
        file_exists: false,
        has_bom: false,
        state: SetupState::Missing,
        configured_command: None,
        expected_command: expected_command.to_string(),
        detail: String::new(),
        can_apply: false,
    };

    let raw = match fs::read(config_path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            status.detail = "尚未创建配置文件，写入时会自动生成".into();
            status.can_apply = binary_ready;
            return status;
        }
        Err(err) => {
            status.state = SetupState::Invalid;
            status.detail = format!("无法读取配置文件：{err}");
            return status;
        }
    };
    status.file_exists = true;

    let Ok(text) = String::from_utf8(raw) else {
        status.state = SetupState::Invalid;
        status.detail = "配置文件不是 UTF-8 编码，无法安全自动修改".into();
        return status;
    };
    let (body, has_bom) = strip_bom(&text);
    status.has_bom = has_bom;

    match read_configured_command(target, body) {
        Err(err) => {
            status.state = SetupState::Invalid;
            status.detail = format!("配置文件格式有误，无法安全自动修改（{err}）");
        }
        Ok(configured) => {
            status.configured_command = configured.clone();
            let base_state = match configured.as_deref() {
                None => SetupState::Missing,
                Some(cmd) if same_command(cmd, expected_command) && Path::new(cmd).is_file() => {
                    SetupState::Ready
                }
                Some(_) => SetupState::Stale,
            };
            status.state = if has_bom { SetupState::Bom } else { base_state };
            status.detail = match (status.state, configured.as_deref()) {
                (SetupState::Bom, _) => format!(
                    "文件开头带 UTF-8 BOM，{host} 会解析失败导致其中的 MCP 服务全部不生效，修复时将去除 BOM"
                ),
                (SetupState::Ready, _) => "已接入，指向当前 GeeGeeKing 的 MCP 程序".into(),
                (SetupState::Stale, Some(cmd)) if !Path::new(cmd).is_file() => {
                    format!("已配置的 MCP 程序不存在：{cmd}")
                }
                (SetupState::Stale, Some(cmd)) => format!("已配置但指向其他路径：{cmd}"),
                _ => "配置文件中尚未添加 geegeeking".into(),
            };
        }
    }

    status.can_apply =
        binary_ready && !matches!(status.state, SetupState::Ready | SetupState::Invalid);
    status
}

fn upsert_codex(body: &str, expected_command: &str) -> Result<String, String> {
    let mut doc = if body.trim().is_empty() {
        DocumentMut::new()
    } else {
        body.parse::<DocumentMut>()
            .map_err(|e| format!("TOML 解析失败：{}", e.to_string().trim()))?
    };

    let servers_item = &mut doc["mcp_servers"];
    if servers_item.is_none() {
        let mut table = Table::new();
        table.set_implicit(true);
        *servers_item = Item::Table(table);
    }
    let parent_is_table = servers_item.is_table();
    let servers = servers_item
        .as_table_like_mut()
        .ok_or("配置中的 mcp_servers 不是表结构，无法自动写入")?;

    match servers.get_mut(SERVER_KEY).and_then(Item::as_table_like_mut) {
        Some(entry) => {
            entry.insert("command", toml_edit::value(expected_command));
            if !entry.contains_key("args") {
                entry.insert("args", toml_edit::value(Array::new()));
            }
        }
        None => {
            let mut table = Table::new();
            table.insert("command", toml_edit::value(expected_command));
            table.insert("args", toml_edit::value(Array::new()));
            let item = if parent_is_table {
                Item::Table(table)
            } else {
                Item::Value(toml_edit::Value::InlineTable(table.into_inline_table()))
            };
            servers.insert(SERVER_KEY, item);
        }
    }
    Ok(doc.to_string())
}

fn upsert_antigravity(body: &str, expected_command: &str) -> Result<String, String> {
    let mut root: serde_json::Value = if body.trim().is_empty() {
        serde_json::json!({})
    } else {
        serde_json::from_str(body).map_err(|e| format!("JSON 解析失败：{e}"))?
    };
    let root_obj = root.as_object_mut().ok_or("JSON 顶层必须是对象")?;
    let servers = root_obj
        .entry("mcpServers")
        .or_insert_with(|| serde_json::json!({}));
    let servers_obj = servers
        .as_object_mut()
        .ok_or("配置中的 mcpServers 不是对象，无法自动写入")?;

    match servers_obj
        .get_mut(SERVER_KEY)
        .and_then(serde_json::Value::as_object_mut)
    {
        Some(entry) => {
            entry.insert("command".into(), serde_json::json!(expected_command));
            entry
                .entry("args")
                .or_insert_with(|| serde_json::json!([]));
        }
        None => {
            servers_obj.insert(
                SERVER_KEY.into(),
                serde_json::json!({ "command": expected_command, "args": [] }),
            );
        }
    }
    let mut out = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    out.push('\n');
    Ok(out)
}

fn apply_line_endings(content: &str, use_crlf: bool) -> String {
    let unified = content.replace("\r\n", "\n");
    if use_crlf {
        unified.replace('\n', "\r\n")
    } else {
        unified
    }
}

fn write_atomically(path: &Path, content: &[u8]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("无法创建配置目录：{e}"))?;
    }
    let tmp = path.with_extension(format!(
        "{}.geegeeking-tmp",
        path.extension().and_then(|e| e.to_str()).unwrap_or("cfg")
    ));
    let result = (|| -> std::io::Result<()> {
        let mut file = File::create(&tmp)?;
        file.write_all(content)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, path)
    })();
    result.map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("写入配置文件失败：{e}")
    })
}

/// 写入或修复指定智能体的 geegeeking MCP 配置，返回最新状态与备份路径。
pub fn apply_target(
    target: AgentTarget,
    config_path: &Path,
    expected_command: &str,
    binary_ready: bool,
) -> Result<ApplyOutcome, String> {
    if !binary_ready {
        return Err(format!(
            "未找到可用的 MCP 程序：{expected_command}，请使用安装包版本或先构建 geegeeking-mcp"
        ));
    }

    let original = match fs::read(config_path) {
        Ok(bytes) => Some(bytes),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        Err(err) => return Err(format!("无法读取配置文件：{err}")),
    };
    let text = match &original {
        Some(bytes) => String::from_utf8(bytes.clone())
            .map_err(|_| "配置文件不是 UTF-8 编码，无法安全自动修改".to_string())?,
        None => String::new(),
    };
    let (body, _) = strip_bom(&text);
    let use_crlf = body.contains("\r\n");

    let updated = match target {
        AgentTarget::Codex => upsert_codex(body, expected_command)?,
        AgentTarget::Antigravity => upsert_antigravity(body, expected_command)?,
    };
    let updated = apply_line_endings(&updated, use_crlf);

    let backup_path = match &original {
        Some(bytes) => {
            let stamp = current_time_millis().unwrap_or(0);
            let file_name = config_path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "config".into());
            let backup = config_path.with_file_name(format!("{file_name}.geegeeking-{stamp}.bak"));
            fs::write(&backup, bytes).map_err(|e| format!("备份原配置失败：{e}"))?;
            Some(backup.to_string_lossy().to_string())
        }
        None => None,
    };

    write_atomically(config_path, updated.as_bytes())?;

    let status = inspect_target(target, config_path, expected_command, binary_ready);
    let restart_hint = match target {
        AgentTarget::Codex => "新开 Codex 对话或重启 Codex 后生效",
        AgentTarget::Antigravity => "重启 Antigravity 或在 MCP Servers 面板刷新后生效",
    };
    let message = format!("已写入 {} 接入配置，{restart_hint}", target.host_name());
    Ok(ApplyOutcome {
        status,
        backup_path,
        message,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "geegeeking-ai-setup-{}-{}",
                std::process::id(),
                seq
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn fake_binary(dir: &Path) -> String {
        let exe = dir.join("geegeeking-mcp.exe");
        fs::write(&exe, b"MZ").unwrap();
        exe.to_string_lossy().to_string()
    }

    #[test]
    fn codex_upsert_preserves_comments_and_other_servers() {
        let tmp = TempDir::new();
        let exe = fake_binary(&tmp.0);
        let cfg = tmp.0.join("config.toml");
        let original = "# 我的配置\r\nmodel = \"gpt\"\r\n\r\n[mcp_servers.fastctx]\r\ncommand = \"fastctx.exe\"\r\nargs = [\"serve\"]\r\n\r\n[desktop]\r\ntheme = \"dark\"\r\n";
        fs::write(&cfg, original).unwrap();

        let before = inspect_target(AgentTarget::Codex, &cfg, &exe, true);
        assert_eq!(before.state, SetupState::Missing);
        assert!(before.can_apply);

        let outcome = apply_target(AgentTarget::Codex, &cfg, &exe, true).unwrap();
        assert_eq!(outcome.status.state, SetupState::Ready);
        let backup = outcome.backup_path.expect("应生成备份");
        assert_eq!(fs::read_to_string(&backup).unwrap(), original);

        let written = fs::read_to_string(&cfg).unwrap();
        assert!(written.starts_with("# 我的配置\r\n"));
        assert!(written.contains("[mcp_servers.fastctx]"));
        assert!(written.contains("[mcp_servers.geegeeking]"));
        assert!(written.contains("theme = \"dark\""));
        assert!(!written.replace("\r\n", "").contains('\n'), "应保持 CRLF 换行");
        let doc = written.parse::<DocumentMut>().unwrap();
        assert_eq!(
            doc["mcp_servers"]["geegeeking"]["command"].as_str(),
            Some(exe.as_str())
        );
    }

    #[test]
    fn codex_stale_entry_is_repointed_and_extra_keys_kept() {
        let tmp = TempDir::new();
        let exe = fake_binary(&tmp.0);
        let cfg = tmp.0.join("config.toml");
        fs::write(
            &cfg,
            "[mcp_servers.geegeeking]\ncommand = 'C:\\old\\geegeeking-mcp.exe'\nargs = []\nstartup_timeout_sec = 30\n",
        )
        .unwrap();

        let before = inspect_target(AgentTarget::Codex, &cfg, &exe, true);
        assert_eq!(before.state, SetupState::Stale);

        apply_target(AgentTarget::Codex, &cfg, &exe, true).unwrap();
        let doc = fs::read_to_string(&cfg).unwrap().parse::<DocumentMut>().unwrap();
        assert_eq!(
            doc["mcp_servers"]["geegeeking"]["command"].as_str(),
            Some(exe.as_str())
        );
        assert_eq!(
            doc["mcp_servers"]["geegeeking"]["startup_timeout_sec"].as_integer(),
            Some(30)
        );
    }

    #[test]
    fn antigravity_bom_is_removed_and_key_order_preserved() {
        let tmp = TempDir::new();
        let exe = fake_binary(&tmp.0);
        let cfg = tmp.0.join("mcp_config.json");
        let original = "\u{feff}{\r\n  \"mcpServers\": {\r\n    \"zeta\": { \"command\": \"z\" },\r\n    \"alpha\": { \"command\": \"a\" }\r\n  }\r\n}\r\n";
        fs::write(&cfg, original).unwrap();

        let before = inspect_target(AgentTarget::Antigravity, &cfg, &exe, true);
        assert_eq!(before.state, SetupState::Bom);
        assert!(before.has_bom);

        let outcome = apply_target(AgentTarget::Antigravity, &cfg, &exe, true).unwrap();
        assert_eq!(outcome.status.state, SetupState::Ready);
        assert!(!outcome.status.has_bom);

        let bytes = fs::read(&cfg).unwrap();
        assert_ne!(&bytes[..3], b"\xEF\xBB\xBF", "写回后不应带 BOM");
        let written = String::from_utf8(bytes).unwrap();
        assert!(written.contains("\r\n"));
        let zeta = written.find("\"zeta\"").unwrap();
        let alpha = written.find("\"alpha\"").unwrap();
        let gee = written.find("\"geegeeking\"").unwrap();
        assert!(zeta < alpha && alpha < gee, "应保留原有键顺序并追加在末尾");
    }

    #[test]
    fn missing_file_is_created_and_invalid_file_is_untouched() {
        let tmp = TempDir::new();
        let exe = fake_binary(&tmp.0);

        let fresh = tmp.0.join("nested").join("mcp_config.json");
        let outcome = apply_target(AgentTarget::Antigravity, &fresh, &exe, true).unwrap();
        assert!(outcome.backup_path.is_none());
        assert_eq!(outcome.status.state, SetupState::Ready);

        let broken = tmp.0.join("broken.json");
        fs::write(&broken, "{ not json").unwrap();
        let status = inspect_target(AgentTarget::Antigravity, &broken, &exe, true);
        assert_eq!(status.state, SetupState::Invalid);
        assert!(!status.can_apply);
        assert!(apply_target(AgentTarget::Antigravity, &broken, &exe, true).is_err());
        assert_eq!(fs::read_to_string(&broken).unwrap(), "{ not json");
    }

    #[test]
    fn refuses_to_apply_without_usable_binary() {
        let tmp = TempDir::new();
        let cfg = tmp.0.join("config.toml");
        let status = inspect_target(AgentTarget::Codex, &cfg, "C:\\nope.exe", false);
        assert!(!status.can_apply);
        assert!(apply_target(AgentTarget::Codex, &cfg, "C:\\nope.exe", false).is_err());
        assert!(!cfg.exists());
    }
}
