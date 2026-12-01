import { createApp } from "vue";
import { createPinia } from "pinia";

import App from "./App.vue";
import "./style.css";
import "./selectPopover.css";
import "./editor.css";
import "./scrollbars.css";
import router from "./router";
import { startPerfRecorder } from "./perfRecorder";

const app = createApp(App);

app.use(createPinia());
app.use(router);

app.mount("#app");
// Frames that freeze the window go to .orvane/perf-log.jsonl.
startPerfRecorder();
