import { createApp, h } from "vue";
import ThinkingTrail from "../src/components/ThinkingTrail.vue";
import type { AgentActivity } from "../src/agentSessions";

// A trail whose last step is still running: its title shimmers.
export function mountRunningTrail() {
  const items: AgentActivity[] = [
    { id: "1", kind: "command", label: "Shell", status: "completed", input: { command: "echo done" } },
    { id: "2", kind: "command", label: "Shell", status: "running", input: { command: "pnpm exec playwright test tests/agent-sessions.spec.ts --workers=1" } },
  ] as AgentActivity[];
  const root = document.createElement("div");
  root.style.width = "420px";
  document.body.appendChild(root);
  createApp({ render: () => h(ThinkingTrail, { items }) }).mount(root);
}
