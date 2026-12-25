use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiIntegrationConfig {
    pub mcp_binary_path: String,
    pub mcp_binary_exists: bool,
    pub data_file_path: String,
    pub codex_config_toml: String,
    pub codex_hooks_json: String,
    pub antigravity_mcp_json: String,
    pub agent_rules_markdown: String,
}

pub fn resolve_mcp_binary_path() -> PathBuf {
    let exe_name = if cfg!(windows) {
        "geegeeking-mcp.exe"
    } else {
        "geegeeking-mcp"
    };

    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(dir) = current_exe.parent() {
            let sibling = dir.join(exe_name);
            if sibling.exists() {
                return sibling;
            }
            // 开发模式下若从子目录运行，向上探测一层 target/debug 或 target/release
            if let Some(parent_dir) = dir.parent() {
                let parent_sibling = parent_dir.join(exe_name);
                if parent_sibling.exists() {
                    return parent_sibling;
                }
            }
            return sibling;
        }
    }

    PathBuf::from(exe_name)
}

fn escape_toml_single_quoted(path: &str) -> String {
    // TOML 字面量字符串（单引号）无需转义反斜杠；若路径自身含单引号则退回双引号转义。
    if path.contains('\'') {
        let escaped = path.replace('\\', "\\\\").replace('"', "\\\"");
        format!("\"{escaped}\"")
    } else {
        format!("'{path}'")
    }
}

pub fn build_ai_integration_config(mcp_exe: &Path, todos_file: &Path) -> AiIntegrationConfig {
    let mcp_path_str = mcp_exe.to_string_lossy().to_string();
    let data_path_str = todos_file.to_string_lossy().to_string();
    let exists = mcp_exe.is_file()
        && std::fs::metadata(mcp_exe)
            .map(|m| m.len() > 0)
            .unwrap_or(false);

    let toml_cmd = escape_toml_single_quoted(&mcp_path_str);
    let codex_config_toml = format!(
        "# 粘贴至 ~/.codex/config.toml（Windows: %USERPROFILE%\\.codex\\config.toml）\n\
[mcp_servers.geegeeking]\n\
command = {toml_cmd}\n\
args = []"
    );

    let hook_user_cmd = format!("\"{mcp_path_str}\" hook user-prompt");
    let hook_stop_cmd = format!("\"{mcp_path_str}\" hook stop");
    let codex_hooks_value = serde_json::json!({
        "hooks": {
            "UserPromptSubmit": [
                {
                    "matcher": "",
                    "hooks": [
                        {
                            "type": "command",
                            "command": hook_user_cmd,
                            "timeout": 10
                        }
                    ]
                }
            ],
            "Stop": [
                {
                    "hooks": [
                        {
                            "type": "command",
                            "command": hook_stop_cmd,
                            "timeout": 15
                        }
                    ]
                }
            ]
        }
    });
    let codex_hooks_json =
        serde_json::to_string_pretty(&codex_hooks_value).unwrap_or_default();

    let agy_value = serde_json::json!({
        "mcpServers": {
            "geegeeking": {
                "command": mcp_path_str,
                "args": []
            }
        }
    });
    let antigravity_mcp_json = serde_json::to_string_pretty(&agy_value).unwrap_or_default();

    let agent_rules_markdown = "## GeeGeeKing 待办协同规约\n\
- 当接到需要执行多步编码、设计还原、排查或构建的任务时，主动调用 `begin_task` 创建任务与子步骤（用户明确给出截止时间时传入 `deadline`，未给出时省略以使用默认 18:30 / 24:00 规则）。只是回答简单提问时不要建单。\n\
- 子任务不设截止时间；每完成一个子步骤立即调用 `update_step` 更新进度。\n\
- 需要用户补充信息、提供授权或拍板时，先调用 `request_user` 记录待用户处理事项，再向用户提问。\n\
- 任务做完并完成自测后，必须调用 `submit_for_review` 提交完成摘要 `summary` 与验证证据 `evidence`，交由用户在 GeeGeeKing 桌面端点击验收浇灭。"
        .to_string();

    AiIntegrationConfig {
        mcp_binary_path: mcp_path_str,
        mcp_binary_exists: exists,
        data_file_path: data_path_str,
        codex_config_toml,
        codex_hooks_json,
        antigravity_mcp_json,
        agent_rules_markdown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_valid_codex_and_antigravity_snippets() {
        let exe = Path::new(r"C:\Users\Demo\AppData\Local\GeeGeeKing\geegeeking-mcp.exe");
        let data = Path::new(r"C:\Users\Demo\AppData\Roaming\com.gegeeking.app\todos.json");
        let cfg = build_ai_integration_config(exe, data);

        assert!(cfg.codex_config_toml.contains("[mcp_servers.geegeeking]"));
        assert!(cfg
            .codex_config_toml
            .contains(r"command = 'C:\Users\Demo\AppData\Local\GeeGeeKing\geegeeking-mcp.exe'"));

        let parsed_hooks: serde_json::Value =
            serde_json::from_str(&cfg.codex_hooks_json).unwrap();
        assert!(parsed_hooks["hooks"]["Stop"].is_array());
        assert!(parsed_hooks["hooks"]["UserPromptSubmit"].is_array());

        let parsed_agy: serde_json::Value =
            serde_json::from_str(&cfg.antigravity_mcp_json).unwrap();
        assert_eq!(
            parsed_agy["mcpServers"]["geegeeking"]["command"],
            r"C:\Users\Demo\AppData\Local\GeeGeeKing\geegeeking-mcp.exe"
        );
    }
}
