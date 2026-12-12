import { createRoot } from "react-dom/client";
import { WebChat } from "./index.js";

document.documentElement.classList.add("dark", "theme-zai-dark");
createRoot(document.getElementById("root")!).render(<WebChat />);
