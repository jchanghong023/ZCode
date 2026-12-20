import { startChatProduction } from "./chat-host.js";
import { runSourceEntry } from "./source-entry.js";

await runSourceEntry(startChatProduction, "omp-chat");
