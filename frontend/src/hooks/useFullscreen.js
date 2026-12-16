import { useCallback, useEffect, useState } from "react";

const STORAGE_KEY = "app_fullscreen_intent";

// Standard API first, then the webkit version (older iPad / Safari)
const fsElement = () =>
  document.fullscreenElement || document.webkitFullscreenElement || null;

export default function useFullscreen() {
  const [isFullscreen, setIsFullscreen] = useState(() => !!fsElement());
  // Tracks whether the user *wants* fullscreen, even across a refresh
  // where the browser force-exits real fullscreen.
  const [wantsFullscreen, setWantsFullscreen] = useState(
    () => localStorage.getItem(STORAGE_KEY) === "1"
  );

  useEffect(() => {
    const handleChange = () => {
      const active = !!fsElement();
      setIsFullscreen(active);
      // If the browser exited fullscreen (e.g. user pressed Escape),
      // clear the stored intent too.
      if (!active) {
        localStorage.removeItem(STORAGE_KEY);
        setWantsFullscreen(false);
      }
    };
    const events = ["fullscreenchange", "webkitfullscreenchange"];
    events.forEach((e) => document.addEventListener(e, handleChange));
    return () => events.forEach((e) => document.removeEventListener(e, handleChange));
  }, []);

  const enter = useCallback(async () => {
    try {
      const el = document.documentElement;
      const request = el.requestFullscreen || el.webkitRequestFullscreen;
      await request.call(el);
      localStorage.setItem(STORAGE_KEY, "1");
      setWantsFullscreen(true);
    } catch (err) {
      console.error("Failed to enter fullscreen:", err);
    }
  }, []);

  const exit = useCallback(async () => {
    try {
      if (fsElement()) {
        const leave = document.exitFullscreen || document.webkitExitFullscreen;
        await leave.call(document);
      }
    } finally {
      localStorage.removeItem(STORAGE_KEY);
      setWantsFullscreen(false);
    }
  }, []);

  const toggle = useCallback(() => {
    if (fsElement()) {
      exit();
    } else {
      enter();
    }
  }, [enter, exit]);

  return { isFullscreen, wantsFullscreen, enter, exit, toggle };
}