# 📊 Antigravity Quota — Self-Learning & Forecasting Protocol

> **⚡ ZERO-TURN MCP RULE:** NEVER read `SKILL.md` or `.json` schema files before calling `antigravity-quota` tools. Call `call_mcp_tool(ServerName="antigravity-quota", ToolName=..., Arguments=...)` directly in Turn 1 using these exact signatures:
- `get_antigravity_quota_summary`: `{}`
- `get_antigravity_model_quotas`: `{}`
- `get_antigravity_user_status`: `{}`
- `get_quota_history`: `{}`
- `get_quota_learnings`: `{}`
- `start_quota_tracking`: `{ conversation_id: string, task_description: string, estimated_5h_percent: number, estimated_weekly_percent?: number, complexity?: "low"|"medium"|"high" }`
- `finish_quota_tracking`: `{ conversation_id: string, notes?: string }`

---

## 1. ⚡ Usage Rules
1. **No Spam on Routine Tasks:** Do NOT call quota tools on small questions or routine edits. Check once before heavy `/boost` or `/teamwork-preview` runs.
2. **Active `/quota` & Plan Forecasting:** When the user uses `/quota` or asks how much quota a plan/task will consume:
   - Call `get_quota_learnings` + `get_antigravity_quota_summary` directly via `call_mcp_tool` (outputs are compact `<1.2 KB` inline JSON).
   - Record the forecast before execution via `start_quota_tracking` and measure actual delta upon completion via `finish_quota_tracking`.
   - Always disclose `parallelActivity.parallelChatsDetected` and report both `raw5hUsedPercent` and `attributed5hUsedPercent`.
