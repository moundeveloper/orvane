import { createApp, h, nextTick, shallowRef } from "vue";
import ThinkingTrail from "../src/components/ThinkingTrail.vue";
import type { AgentActivity } from "../src/agentSessions";

export async function mountTrail() {
  let hiddenReads = 0;
  const items = shallowRef<AgentActivity[]>([]);
  const texts = Array.from({ length: 50 }, (_, i) => ({
    after: String(i),
    text: "Reply " + i,
  }));
  const root = document.createElement("div");
  document.body.appendChild(root);
  createApp({
    render: () => h(ThinkingTrail, { items: items.value, texts }),
  }).mount(root);
  for (let update = 0; update < 10; update++) {
    items.value = texts.map((_, index) => ({
      id: String(index),
      kind: "command",
      label: "Shell",
      status: "completed",
      get input() {
        if (index < 47) hiddenReads++;
        return { command: "echo " + index };
      },
    }));
    await nextTick();
  }
  return hiddenReads;
}
