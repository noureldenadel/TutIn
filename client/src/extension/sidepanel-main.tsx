import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";

import { SidePanelApp } from "@/extension/sidepanel-app";
import "@/styles.css";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <SidePanelApp />
      <Toaster position="bottom-center" />
    </StrictMode>,
  );
}
