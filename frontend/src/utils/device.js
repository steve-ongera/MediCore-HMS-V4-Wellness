// src/utils/device.js
// Detects the device once, keeps it up to date, and exposes it two ways:
//   1. As classes / data-attributes / CSS variables on <html>  -> for CSS
//        html.device-mobile | device-tablet | device-desktop
//        html.is-tiny-phone (<=360) | is-small-phone (<=400) | is-wide (>=1600)
//        html.is-touch | is-ios | is-android | is-standalone
//        html.is-landscape | is-portrait
//        html.is-keyboard-open   (on-screen keyboard is showing)
//        html.is-lite            (low-memory / slow-network / data-saver device)
//        html.is-reduced-motion
//        --app-vh  (1% of the real visible height)   --vv-h (visual viewport height)
//   2. As a React hook                                          -> for JSX
//        const { isMobile, isTablet, isDesktop, isTouch, isKeyboardOpen } = useDevice();
//
// NOTE: width / height inside useDevice() only refresh when the layout bucket
// changes (phone <-> tablet <-> desktop, rotation, keyboard...). This keeps React
// from re-rendering on every pixel of a window drag or URL-bar collapse.
// CSS variables, however, are refreshed continuously.

import { useSyncExternalStore } from "react";

// Keep these in sync with the breakpoints in mobile.css
export const BREAKPOINTS = {
  tiny: 360,    // <= 360  -> very small phones (Nokia, old Android, iPhone SE 1)
  small: 400,   // <= 400  -> small phones
  phone: 640,   // <= 640  -> mobile
  tablet: 960,  // <= 960  -> tablet
  wide: 1600,   // >= 1600 -> large monitors
};

const isBrowser = typeof window !== "undefined";

const SERVER_DEVICE = {
  type: "desktop", isMobile: false, isTablet: false, isDesktop: true,
  isTinyPhone: false, isSmallPhone: false, isWide: false,
  isTouch: false, isIOS: false, isAndroid: false, isStandalone: false,
  isLandscape: true, isPortrait: false, isKeyboardOpen: false,
  isLite: false, isReducedMotion: false, width: 1280, height: 800,
};

// Tallest innerHeight seen in the current orientation. Used to tell a
// shrinking URL bar apart from an on-screen keyboard.
let baseHeight = 0;
let lastLandscape = null;

function isTextField(el) {
  if (!el || !el.tagName) return false;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const t = (el.type || "text").toLowerCase();
    return !["checkbox", "radio", "button", "submit", "reset", "file", "range", "color", "image"].includes(t);
  }
  return !!el.isContentEditable;
}

function readLiteMode() {
  const nav = navigator;
  const lowMemory = typeof nav.deviceMemory === "number" && nav.deviceMemory <= 2;
  const lowCores = typeof nav.hardwareConcurrency === "number" && nav.hardwareConcurrency <= 2;
  const conn = nav.connection || nav.mozConnection || nav.webkitConnection;
  const saveData = !!(conn && conn.saveData);
  const slowNet = !!(conn && /(^|-)2g$/.test(conn.effectiveType || ""));
  return lowMemory || lowCores || saveData || slowNet;
}

function readDevice() {
  if (!isBrowser) return SERVER_DEVICE;

  const ua = navigator.userAgent || "";
  const width = window.innerWidth;
  const height = window.innerHeight;
  const vv = window.visualViewport;
  const vvHeight = vv ? vv.height : height;

  // iPadOS reports itself as "Macintosh", so also check for touch points
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);

  const isTouch =
    "ontouchstart" in window ||
    navigator.maxTouchPoints > 0 ||
    window.matchMedia("(pointer: coarse)").matches;

  const isStandalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true; // iOS "Add to Home Screen"

  // Layout type follows the viewport so it always matches the CSS breakpoints
  let type = "desktop";
  if (width <= BREAKPOINTS.phone) type = "mobile";
  else if (width <= BREAKPOINTS.tablet) type = "tablet";

  const isLandscape = width > height;

  // Reset the baseline whenever the phone is rotated
  if (lastLandscape !== isLandscape) {
    lastLandscape = isLandscape;
    baseHeight = height;
  }
  if (!isTextField(document.activeElement)) {
    // No field focused -> keyboard cannot be open; this is the true height
    baseHeight = Math.max(height, vvHeight);
  } else if (height > baseHeight) {
    baseHeight = height;
  }

  const isKeyboardOpen =
    isTouch &&
    isTextField(document.activeElement) &&
    baseHeight - vvHeight > 120;

  return {
    type,
    isMobile: type === "mobile",
    isTablet: type === "tablet",
    isDesktop: type === "desktop",
    isTinyPhone: width <= BREAKPOINTS.tiny,
    isSmallPhone: width <= BREAKPOINTS.small,
    isWide: width >= BREAKPOINTS.wide,
    isTouch,
    isIOS,
    isAndroid,
    isStandalone,
    isLandscape,
    isPortrait: !isLandscape,
    isKeyboardOpen,
    isLite: readLiteMode(),
    isReducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    width,
    height,
  };
}

// ---- tiny external store so React components re-render on change ----
let current = readDevice();
const listeners = new Set();

function applyClasses(info) {
  const root = document.documentElement;
  const toggle = (cls, on) => root.classList.toggle(cls, !!on);

  toggle("device-mobile", info.isMobile);
  toggle("device-tablet", info.isTablet);
  toggle("device-desktop", info.isDesktop);
  toggle("is-tiny-phone", info.isTinyPhone);
  toggle("is-small-phone", info.isSmallPhone);
  toggle("is-wide", info.isWide);
  toggle("is-touch", info.isTouch);
  toggle("is-ios", info.isIOS);
  toggle("is-android", info.isAndroid);
  toggle("is-standalone", info.isStandalone);
  toggle("is-landscape", info.isLandscape);
  toggle("is-portrait", info.isPortrait);
  toggle("is-keyboard-open", info.isKeyboardOpen);
  toggle("is-lite", info.isLite);
  toggle("is-reduced-motion", info.isReducedMotion);

  root.dataset.device = info.type;
}

// Reliable viewport heights on mobile browsers whose URL bar / keyboard resize
// the screen. Use as: height: calc(var(--app-vh) * 100)
function applyCssVars(info) {
  const root = document.documentElement;
  const vv = window.visualViewport;
  root.style.setProperty("--app-vh", `${info.height * 0.01}px`);
  root.style.setProperty("--vv-h", `${vv ? vv.height : info.height}px`);
}

function sameDevice(a, b) {
  return (
    a.type === b.type &&
    a.isTinyPhone === b.isTinyPhone &&
    a.isSmallPhone === b.isSmallPhone &&
    a.isWide === b.isWide &&
    a.isTouch === b.isTouch &&
    a.isLandscape === b.isLandscape &&
    a.isStandalone === b.isStandalone &&
    a.isKeyboardOpen === b.isKeyboardOpen &&
    a.isLite === b.isLite &&
    a.isReducedMotion === b.isReducedMotion
  );
}

function update() {
  const next = readDevice();
  applyCssVars(next);               // cheap, always fresh
  if (sameDevice(current, next)) return;
  current = next;
  applyClasses(current);
  listeners.forEach((fn) => fn());
}

let rafId = 0;
function scheduleUpdate() {
  cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(update);
}

// Focus changes settle a moment after the keyboard animates in/out
let focusTimer = 0;
function scheduleAfterFocus() {
  clearTimeout(focusTimer);
  focusTimer = setTimeout(scheduleUpdate, 120);
}

let started = false;

/** Call once, before React renders. Safe to call more than once. */
export function initDeviceDetection() {
  if (!isBrowser || started) return;
  started = true;

  current = readDevice();
  applyClasses(current);
  applyCssVars(current);

  const passive = { passive: true };
  window.addEventListener("resize", scheduleUpdate, passive);
  window.addEventListener("orientationchange", () => {
    baseHeight = 0;
    setTimeout(scheduleUpdate, 150);   // iOS reports the old size at first
  }, passive);
  window.addEventListener("pageshow", scheduleUpdate, passive);

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", scheduleUpdate, passive);
  }

  // Keyboard open / close
  document.addEventListener("focusin", scheduleAfterFocus, passive);
  document.addEventListener("focusout", scheduleAfterFocus, passive);

  const watch = (query) => {
    const mq = window.matchMedia(query);
    if (mq.addEventListener) mq.addEventListener("change", scheduleUpdate);
    else if (mq.addListener) mq.addListener(scheduleUpdate);
  };
  watch("(display-mode: standalone)");
  watch("(prefers-reduced-motion: reduce)");
  watch("(pointer: coarse)");

  const conn = navigator.connection;
  if (conn && conn.addEventListener) conn.addEventListener("change", scheduleUpdate);
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function getSnapshot() {
  return current;
}

function getServerSnapshot() {
  return SERVER_DEVICE;
}

/** React hook: const { isMobile, isTablet, isDesktop, isTouch, isIOS, ... } = useDevice(); */
export function useDevice() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}