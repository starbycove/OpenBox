import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "@/api";
import { resolveQuickSites, sanitizeQuickSites } from "@/lib/quickSites";
import {
  TRAY_BUBBLE_SETTINGS_CHANGED_EVENT,
  sanitizeTrayBubbleSettings,
} from "@/lib/trayBubbleConfig";
import type { QuickSite, TrayBubbleSettings } from "@/types";

/**
 * The shared quick-launch site list (stored with the tray bubble settings),
 * kept in sync across windows, plus a saver that persists a new list.
 */
export function useQuickSites(): {
  sites: QuickSite[];
  loaded: boolean;
  saveSites: (next: QuickSite[] | null) => Promise<void>;
} {
  const [settings, setSettings] = useState<TrayBubbleSettings | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let mounted = true;
    api
      .getTrayBubbleSettings()
      .then((res) => {
        if (mounted) setSettings(sanitizeTrayBubbleSettings(res));
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setLoaded(true);
      });
    const unlisten = listen<TrayBubbleSettings>(TRAY_BUBBLE_SETTINGS_CHANGED_EVENT, (event) => {
      setSettings(sanitizeTrayBubbleSettings(event.payload));
    });
    return () => {
      mounted = false;
      void unlisten.then((fn) => fn()).catch(() => {});
    };
  }, []);

  const saveSites = useCallback(async (next: QuickSite[] | null) => {
    // Re-read so we never clobber speed/sound changes made in another window.
    const current = sanitizeTrayBubbleSettings(
      await api.getTrayBubbleSettings().catch(() => null)
    );
    const payload: TrayBubbleSettings = { ...current, quickSites: next ? sanitizeQuickSites(next) : null };
    const saved = await api.setTrayBubbleSettings(payload);
    setSettings(sanitizeTrayBubbleSettings(saved));
  }, []);

  return { sites: resolveQuickSites(settings), loaded, saveSites };
}
