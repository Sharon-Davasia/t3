MODE: MOCK-MODEL (scripted mock model; no LLM key configured)
WEB: REAL (memory is real local Markdown storage; restart is a real process kill)

# D6 — Memory demonstration report (2026-11-28)

Flow: teach a preference in chat → the agent's memory_add tool writes a real
Markdown file with provenance → the server process is force-killed → restarted →
the preference is still there → the file is edited by hand → the next run re-reads
it from disk (files are never cached).

| Step | Evidence file | What it proves |
|---|---|---|
| 1. Teach in chat ("remember that …") | step3-before-restart.json | the mock model still calls the REAL memory_add tool; entry has what/when/why/source |
| 2. Server killed | (taskkill of node PID, port 3000) | genuine crash, not a simulated one |
| 3. After restart | step4-after-restart.json | preference survived — persistence is the file itself, `True` check passed |
| 4. Hand edit | step5-hand-corrected.md (+ earlier step2-hand-edited.md) | plain Markdown, editable in any editor or Work → Memory |
| 5. Correction takes effect | tests/memory.test.ts ("reflects manual edits") | the next prompt is built from the re-read file — no cache |

Also demonstrated with the shared team memory: Work → Memory scopes
(user/project/decisions/task-history) are editable the same way (`/api/memory`).

Honest note: with no LLM key, the agent's *reply* is scripted (mock model), so
"the agent adapts its answer" is verified at the prompt level (the corrected
memory provably enters the next system prompt — unit-tested) rather than by a
live LLM rephrasing its output. With a key in .env the same flow produces live
model behaviour.

## Live-model addendum (2026-11-28, Gemini)

With a real LLM key, the same flow shows the agent's **own reply changing**:

| Step | Evidence | Reply (real tokens) |
|---|---|---|
| Ask before edit | step6-reply1.json | "always lead with an executive summary and include structured tables" (2,415 in / 17 out) |
| Hand-correct MEMORY.md | step5-hand-corrected.md | file edited: "keep every report under one page and always lead with a customer quote" |
| Ask after edit | step6-reply2.json | "lead reports with an executive summary, **keep them under one page, start with a customer quote**, and include tables" (2,551 in / 26 out) |

Files are re-read on every run — the correction took effect on the very next
turn without any restart or code change.
