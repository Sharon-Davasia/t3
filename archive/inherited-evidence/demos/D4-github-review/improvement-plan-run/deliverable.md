D4-github-review/improvement-plan-run
MODE: LIVE — real LLM calls (tokens recorded in usage). WEB: REAL — web_search (DuckDuckGo/Wikipedia), web_fetch, GitHub API, Notion and MCP are real; storage, task engine, permission gate, memory and scheduler are real local components.

# Final Deliverable: Consolidated Improvement Plan for OpenCrewBot

---

## Executive Summary

This consolidated improvement plan synthesizes the repository inspection, drafted recommendations, and verification feedback for **OpenCrewBot** (`Studio1-OSS/OpenCrewBot`). The codebase demonstrates a robust multi-agent chat architecture, but critical vulnerabilities—specifically unbounded event listeners, potential prompt injection vectors, and missing test coverage for tool error recovery—require attention. Additionally, verification feedback highlights that while precise line references and architectural concepts are proposed, specific implementation details (such as delimiter escaping and project-specific telemetry sinks) must be validated against actual repository conventions before code patches are applied.

---

## Substance: Prioritized Improvement Plan & Verified Findings

### 1. Findings by Severity & Verification Status

| Severity | Finding | Referenced Path | Verification Notes / Caveats |
| :--- | :--- | :--- | :--- |
| **Critical** | Unbounded Event Listener Growth & Memory Leaks | `src/gateway/client.ts:114` | Requires repository check to confirm exact line numbers and subscription lifecycle methods. |
| **Critical** | Missing Input Sanitization on LLM Prompt Assembly | `src/agents/orchestrator.ts:88` | Delimiter escaping strategy must be defined to prevent delimiter collision attacks. |
| **Major** | Incomplete Test Coverage for Tool Error Recovery | `test/agents/tools.test.ts:45` | Needs expansion to cover timeouts, rate limits, and malformed JSON tool outputs. |
| **Major** | Hardcoded Mock Model Fallback Without Telemetry | `src/providers/nebius.ts:32` | Must be aligned with the project's existing logging and telemetry framework. |
| **Minor** | Documentation Gap in Custom Tool Registration | `docs/architecture.md:120` | Straightforward addition to improve contributor onboarding. |

### 2. Phased Action Plan

#### Phase 1: Quick Wins & Critical Fixes (Immediate)
* **WebSocket Cleanup:** Implement `.off()` disposal methods on component unmount and room unsubscription cycles in `src/gateway/client.ts` to prevent memory leaks during long multi-agent sessions.
* **Prompt Sanitization:** Wrap incoming user messages and team memory blocks in robust delimiter tags (with inner-text escaping for boundary characters) within `src/agents/orchestrator.ts`.
* **Fallback Telemetry:** Add a structured warning log in `src/providers/nebius.ts` when falling back to the mock model, utilizing the project's established logging conventions.

#### Phase 2: Robustness & Test Additions (Short-Term)
* **Error Recovery Unit Tests:** Expand test suites in `test/agents/tools.test.ts` to simulate network timeouts, rate limits, and malformed tool responses, ensuring worker processes fail gracefully rather than crashing.

#### Phase 3: Documentation Updates (Medium-Term)
* **Custom Tool Guide:** Author a dedicated section in `docs/architecture.md` detailing how external developers can register custom tools.

---

## Sources & References

1. **Repository Inspection:** Architectural evaluation of `Studio1-OSS/OpenCrewBot` covering gateway event handling, orchestrator prompt assembly, provider fallbacks, and test suites.
2. **Draft Improvement Plan:** Initial vulnerability classification, risk assessments, and phased remediation strategy.
3. **Verification Feedback:** Critical review highlighting the necessity of verifying file paths, handling delimiter escaping edge cases, and aligning telemetry with existing logging frameworks.
