import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";

const TrayPopover = lazy(() =>
  import("./pages/TrayPopover").then((m) => ({ default: m.TrayPopover }))
);

async function boot() {
  const isPreviewTray =
    import.meta.env.DEV &&
    new URLSearchParams(window.location.search).get("window") === "tray";

  // Plain-browser `pnpm dev`: fake the Tauri backend so the UI can be previewed.
  if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
    const { installTauriMock } = await import("./dev/mockTauri");
    installTauriMock(isPreviewTray ? "tray" : "main");
  }

  let isTrayWindow = isPreviewTray;
  if (!isTrayWindow && "__TAURI_INTERNALS__" in window) {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      isTrayWindow = getCurrentWindow().label === "tray";
    } catch {
      // ignore
    }
  }

  if (isTrayWindow && !isPreviewTray) {
    document.documentElement.classList.add("tray-transparent-window");
  }

  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      {isTrayWindow ? (
        <Suspense fallback={null}>
          <TrayPopover />
        </Suspense>
      ) : (
        <App />
      )}
    </React.StrictMode>
  );
}

void boot();
