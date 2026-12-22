import { webBundle } from "./bundle.js";

export default webBundle(process.env.AIREQ_WEB_MODE ?? "development");
