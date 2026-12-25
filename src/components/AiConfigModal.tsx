import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";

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

type AgentTarget = "codex" | "antigravity";
type SetupState = "ready" | "missing" | "stale" | "bom" | "invalid";

interface AgentSetupStatus {
  target: AgentTarget;
  configPath: string;
  fileExists: boolean;
  hasBom: boolean;
  state: SetupState;
  configuredCommand: string | null;
  expectedCommand: string;
  detail: string;
  canApply: boolean;
}

interface ApplyOutcome {
  status: AgentSetupStatus;
  backupPath: string | null;
  message: string;
}

// 状态灯文案：绿色代表已接入，其余均提示可一键写入或需要手动处理。
const SETUP_STATE_LABELS: Record<SetupState, string> = {
  ready: "已接入",
  missing: "未接入",
  stale: "路径失效",
  bom: "编码异常",
  invalid: "格式错误",
};

// 一键按钮文案随状态变化：缺失时「写入」，路径或编码问题时「修复」。
function applyButtonLabel(state: SetupState): string {
  if (state === "missing") return "一键写入";
  if (state === "ready") return "已接入 ✓";
  return "一键修复";
}

function SetupStatusCard({
  status,
  isBusy,
  onApply,
  onRecheck,
}: {
  status: AgentSetupStatus | undefined;
  isBusy: boolean;
  onApply: () => void;
  onRecheck: () => void;
}) {
  if (!status) {
    return <div className="ai-setup-card">正在检测本机接入状态…</div>;
  }
  return (
    <div className="ai-setup-card" data-state={status.state}>
      <div className="ai-setup-head">
        <span className="ai-setup-pill" data-state={status.state}>
          {SETUP_STATE_LABELS[status.state]}
        </span>
        <button type="button" className="link-button" disabled={isBusy} onClick={onRecheck}>
          重新检测
        </button>
      </div>
      <p className="ai-setup-detail">{status.detail}</p>
      <div className="ai-setup-path" title={status.configPath}>
        配置文件：<code>{status.configPath}</code>
      </div>
      <button
        type="button"
        className="add-button ai-setup-apply"
        disabled={isBusy || !status.canApply}
        onClick={onApply}
      >
        {isBusy ? "写入中…" : applyButtonLabel(status.state)}
      </button>
      {status.state !== "ready" && !status.canApply && status.state !== "invalid" && (
        <p className="ai-setup-note">未找到可用的 MCP 程序，请使用安装包版本后再写入。</p>
      )}
      {status.canApply && (
        <p className="ai-setup-note">只增改 geegeeking 一项，写入前自动备份原文件并去除 BOM。</p>
      )}
    </div>
  );
}

export function AiConfigModal({ onClose, onToast }: AiConfigModalProps) {
  const [tab, setTab] = useState<"codex" | "antigravity">("codex");
  const [config, setConfig] = useState<AiIntegrationConfig | null>(null);
  const [loadError, setLoadError] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [setupStatuses, setSetupStatuses] = useState<AgentSetupStatus[]>([]);
  const [setupError, setSetupError] = useState("");
  const [busyTarget, setBusyTarget] = useState<AgentTarget | null>(null);

  const refreshSetupStatus = useCallback(async () => {
    try {
      const res = await invoke<AgentSetupStatus[]>("get_ai_setup_status");
      setSetupStatuses(res);
      setSetupError("");
    } catch (err) {
      setSetupError(String(err));
    }
  }, []);

  useEffect(() => {
    void refreshSetupStatus();
  }, [refreshSetupStatus]);

  async function applySetup(target: AgentTarget) {
    setBusyTarget(target);
    try {
      const outcome = await invoke<ApplyOutcome>("apply_ai_setup", { target });
      setSetupStatuses((prev) => {
        const others = prev.filter((s) => s.target !== target);
        return [...others, outcome.status];
      });
      setSetupError("");
      onToast(outcome.message);
    } catch (err) {
      setSetupError(String(err));
      onToast("写入失败，详情见面板提示");
    } finally {
      setBusyTarget(null);
    }
  }

  const currentStatus = setupStatuses.find((s) => s.target === tab);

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

        <SetupStatusCard
          status={currentStatus}
          isBusy={busyTarget === tab}
          onApply={() => void applySetup(tab)}
          onRecheck={() => void refreshSetupStatus()}
        />
        {setupError && <p className="message error">{setupError}</p>}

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
