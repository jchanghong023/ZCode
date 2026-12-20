import { startAIReqProduction } from "./aireq-host.js";
import { runSourceEntry } from "./source-entry.js";

await runSourceEntry(startAIReqProduction, "aireq");
