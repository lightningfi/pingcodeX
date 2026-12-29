import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "./styles.css";
import { AppRoot } from "./App";
import { ToastProvider } from "./components/Toast";

// Excalidraw is self-hosted: fonts are copied from the package's dist into
// frontend/public/excalidraw-assets and served by the same backend, so no
// request is ever made to esm.sh or another CDN.
(window as Window & { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH =
  "/excalidraw-assets/";

createRoot(document.getElementById("root") as HTMLElement).render(
  <BrowserRouter>
    <ToastProvider>
      <AppRoot />
    </ToastProvider>
  </BrowserRouter>,
);
