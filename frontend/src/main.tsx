import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "./styles.css";
import { AppRoot } from "./App";
import { ToastProvider } from "./components/Toast";

createRoot(document.getElementById("root") as HTMLElement).render(
  <BrowserRouter>
    <ToastProvider>
      <AppRoot />
    </ToastProvider>
  </BrowserRouter>,
);
