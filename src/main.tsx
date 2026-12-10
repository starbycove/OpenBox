import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";

const TrayPopover = lazy(() =>
  import("./pages/TrayPopover").then((m) => ({ default: m.TrayPopover }))
);
const WindowsTrayPanel = lazy(() =>
  import("./pages/WindowsTrayPanel").then((m) => ({ default: m.WindowsTrayPanel }))
);
const MobileApp = lazy(() =>
  import("./MobileApp").then((m) => ({ default: m.MobileApp }))
);

async function detectMobileRuntime(isPreviewMobile: boolean): Promise<boolean> {
  if (isPreviewMobile) return true;
  if ("__TAURI_INTERNALS__" in window) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const platform = await invoke<string>("get_app_runtime_platform");
      if (platform === "android" || platform === "ios") {
        return true;
      }
    } catch {
      // Fallback to UA check when running on a mobile webview
      if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
        return true;
      }
    }
  }
  return false;
}

async function boot() {
  const params = new URLSearchParams(window.location.search);
  const isPreviewTray = import.meta.env.DEV && params.get("window") === "tray";
  const isPreviewMobile = import.meta.env.DEV && params.get("mode") === "mobile";

  // Plain-browser `pnpm dev`: fake the Tauri backend so the UI can be previewed.
  if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
    const { installTauriMock } = await import("./dev/mockTauri");
    installTauriMock(isPreviewTray ? "tray" : "main");
  }

  const isMobile = await detectMobileRuntime(isPreviewMobile);

  let isWindows = params.get("platform") === "windows";
  if (!isWindows && "__TAURI_INTERNALS__" in window) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      isWindows = (await invoke<string>("get_app_runtime_platform")) === "windows";
    } catch {
      isWindows = /Windows/i.test(navigator.userAgent);
    }
  }

  let isTrayWindow = !isMobile && isPreviewTray;
  if (!isMobile && !isTrayWindow && "__TAURI_INTERNALS__" in window) {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      isTrayWindow = getCurrentWindow().label === "tray";
    } catch {
      // ignore
    }
  }

  // The Mac menu-bar popover is a transparent canvas. The Windows tray panel is an opaque window.
  if (isTrayWindow && !isWindows && !isPreviewTray) {
    document.documentElement.classList.add("tray-transparent-window");
  }

  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      {isMobile ? (
        <Suspense fallback={null}>
          <MobileApp />
        </Suspense>
      ) : isTrayWindow ? (
        <Suspense fallback={null}>
          {isWindows ? <WindowsTrayPanel /> : <TrayPopover />}
        </Suspense>
      ) : (
        <App />
      )}
    </React.StrictMode>
  );
}

void boot();
