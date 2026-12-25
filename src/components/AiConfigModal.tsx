import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

interface AiIntegrationConfig {
  mcpBinaryPath: string;
  mcpBinaryExists: boolean;
  dataFilePath: string;
  codexConfigToml: string;
  codexHooksJson: string;
  antigravityMcpJson: string;
  agentRulesMarkdown: string;
}

interface AiConfigModalProps {
  onClose: () => void;
  onToast: (message: string) => void;
}

export function AiConfigModal({ onClose, onToast }: AiConfigModalProps) {
  const [tab, setTab] = useState<"codex" | "antigravity">("codex");
  const [config, setConfig] = useState<AiIntegrationConfig | null>(null);
  const [loadError, setLoadError] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void invoke<AiIntegrationConfig>("get_ai_integration_config")
      .then((res) => {
        if (!cancelled) setConfig(res);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function copyBlock(key: string, label: string, content: string) {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedKey(key);
      onToast(`已复制 ${label}`);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1_800);
    } catch {
      onToast("剪贴板复制失败，请手动全选复制");
    }
  }

  return (
    <section className="history-panel ai-config-panel" aria-label="AI 智能体接入配置">
      <div className="history-panel-content">
        <div className="history-header">
          <span>AI 接入配置（Codex / Antigravity）</span>
          <button type="button" className="link-button" onClick={onClose}>
            返回木堆
          </button>
        </div>

        <div className="ai-tab-bar" role="tablist">
          <button
            type="button"
            role="tab"
            className="preset-chip"
            aria-selected={tab === "codex"}
            aria-pressed={tab === "codex"}
            onClick={() => setTab("codex")}
          >
            Codex 接入
          </button>
          <button
            type="button"
            role="tab"
            className="preset-chip"
            aria-selected={tab === "antigravity"}
            aria-pressed={tab === "antigravity"}
            onClick={() => setTab("antigravity")}
          >
            Antigravity 接入
          </button>
        </div>

        {loadError && <p className="message error">{loadError}</p>}
        {!config && !loadError && <p className="message">正在生成配置路径…</p>}

        {config && (
          <>
            <div className="ai-path-hint">
              <div>
                MCP 程序：<code>{config.mcpBinaryPath}</code>
              </div>
              <div>
                数据文件：<code>{config.dataFilePath}</code>
              </div>
            </div>

            {tab === "codex" ? (
              <>
                <div className="ai-snippet-block">
                  <div className="ai-snippet-head">
                    <span>1. MCP 服务（~/.codex/config.toml）</span>
                    <button
                      type="button"
                      className="preset-chip"
                      onClick={() =>
                        void copyBlock("codex-toml", "Codex config.toml 配置", config.codexConfigToml)
                      }
                    >
                      {copiedKey === "codex-toml" ? "已复制 ✓" : "复制"}
                    </button>
                  </div>
                  <pre className="ai-code-box">{config.codexConfigToml}</pre>
                </div>

                <div className="ai-snippet-block">
                  <div className="ai-snippet-head">
                    <span>2. 用户级钩子（~/.codex/hooks.json）</span>
                    <button
                      type="button"
                      className="preset-chip"
                      onClick={() =>
                        void copyBlock("codex-hooks", "Codex hooks.json 配置", config.codexHooksJson)
                      }
                    >
                      {copiedKey === "codex-hooks" ? "已复制 ✓" : "复制"}
                    </button>
                  </div>
                  <pre className="ai-code-box">{config.codexHooksJson}</pre>
                </div>

                <div className="ai-snippet-block">
                  <div className="ai-snippet-head">
                    <span>3. 全局协同规约（~/.codex/AGENTS.md）</span>
                    <button
                      type="button"
                      className="preset-chip"
                      onClick={() =>
                        void copyBlock("codex-agents", "AGENTS.md 协同规约", config.agentRulesMarkdown)
                      }
                    >
                      {copiedKey === "codex-agents" ? "已复制 ✓" : "复制"}
                    </button>
                  </div>
                  <pre className="ai-code-box">{config.agentRulesMarkdown}</pre>
                </div>
              </>
            ) : (
              <>
                <div className="ai-snippet-block">
                  <div className="ai-snippet-head">
                    <span>1. MCP 服务（mcp_config.json）</span>
                    <button
                      type="button"
                      className="preset-chip"
                      onClick={() =>
                        void copyBlock(
                          "agy-mcp",
                          "Antigravity mcp_config.json",
                          config.antigravityMcpJson,
                        )
                      }
                    >
                      {copiedKey === "agy-mcp" ? "已复制 ✓" : "复制"}
                    </button>
                  </div>
                  <pre className="ai-code-box">{config.antigravityMcpJson}</pre>
                </div>

                <div className="ai-snippet-block">
                  <div className="ai-snippet-head">
                    <span>2. 全局协同规则（Rules / Skill）</span>
                    <button
                      type="button"
                      className="preset-chip"
                      onClick={() =>
                        void copyBlock("agy-rules", "Antigravity 协同规则", config.agentRulesMarkdown)
                      }
                    >
                      {copiedKey === "agy-rules" ? "已复制 ✓" : "复制"}
                    </button>
                  </div>
                  <pre className="ai-code-box">{config.agentRulesMarkdown}</pre>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
