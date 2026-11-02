import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { useAuth } from "../context/AuthContext";
import BranchSwitcher from "./BranchSwitcher.jsx";
import ChatDropdown from "./ChatDropdown.jsx";
import NotificationBell from "./NotificationBell.jsx";
import PageSearch from "./PageSearch.jsx";
import useFullscreen from "../hooks/useFullscreen.js";
import { useDevice } from "../utils/device";

// Below this width (px) the breadcrumbs are hidden instead of showing a tiny stub
const MIN_CRUMB_WIDTH = 160;

const UUID_RE = /^[0-9a-f]{8}(-?[0-9a-f]{4}){3}-?[0-9a-f]{12}$/i;

function safeDecode(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function crumbLabel(segment) {
  const decoded = safeDecode(segment);
  // Long IDs -> "191908e6…"
  if (UUID_RE.test(decoded)) return decoded.slice(0, 8) + "…";
  return decoded.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

// "/billing/payments" -> "Billing / Payments"
function useBreadcrumbs() {
  const { pathname } = useLocation();
  const segments = pathname.split("/").filter(Boolean);

  if (segments.length === 0) return [{ label: "Dashboard", full: "Dashboard", to: "/" }];

  return segments.map((segment, i) => ({
    label: crumbLabel(segment),
    full: safeDecode(segment),
    to: "/" + segments.slice(0, i + 1).join("/"),
  }));
}

function formatRole(role = "") {
  return role
    .split("_")
    .filter(Boolean)
    .map((w) => w[0] + w.slice(1).toLowerCase())
    .join(" ");
}

function initials(user) {
  if (!user) return "?";
  const a = user.first_name?.[0] || user.username?.[0] || "";
  const b = user.last_name?.[0] || "";
  return (a + b).toUpperCase() || "?";
}

export default function Navbar({ onToggleSidebar }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const crumbs = useBreadcrumbs();
  const { isMobile, isTouch } = useDevice();

  const [menuOpen, setMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const menuRef = useRef(null);

  // Hide breadcrumbs entirely when there isn't enough room for them
  const crumbsRef = useRef(null);
  const [crumbsFit, setCrumbsFit] = useState(true);

  const { isFullscreen, wantsFullscreen, enter, toggle } = useFullscreen();

  // The Fullscreen API does not exist on iPhone and is pointless on phones.
  const canFullscreen =
    !isMobile &&
    typeof document !== "undefined" &&
    (document.fullscreenEnabled || document.webkitFullscreenEnabled);

  useEffect(() => {
    const el = crumbsRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;

    const check = () => setCrumbsFit(el.clientWidth >= MIN_CRUMB_WIDTH);
    check();

    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Close the profile menu on a tap/click outside it. `pointerdown` covers
  // mouse, touch and pen in one event — `mousedown` is unreliable on phones.
  useEffect(() => {
    if (!menuOpen) return undefined;

    const onPointerDown = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false);
    };
    const onKeyDown = (e) => {
      if (e.key === "Escape") setMenuOpen(false);
    };

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  // Always close the menu when the page changes
  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  const go = useCallback(
    (to) => {
      setMenuOpen(false);
      navigate(to);
    },
    [navigate]
  );

  const handleLogout = async () => {
    if (loggingOut) return;
    setMenuOpen(false);
    setLoggingOut(true);
    try {
      await logout();
    } finally {
      setLoggingOut(false);
    }
  };

  const displayName = user?.first_name
    ? `${user.first_name} ${user.last_name || ""}`.trim()
    : user?.username;

  return (
    <>
      {/* Shown after a refresh if the user was in fullscreen before —
          browsers won't let us re-enter fullscreen without a click/tap */}
      {canFullscreen && wantsFullscreen && !isFullscreen && (
        <div className="fullscreen-resume-banner" onClick={enter} role="button" tabIndex={0}>
          <i className="bi bi-arrows-fullscreen  me-1" aria-hidden="true" />
          {isTouch ? "Tap to resume fullscreen" : "Click to resume fullscreen"}
        </div>
      )}

      {/* Slim progress bar while logging out */}
      <div
        className={`page-loader${loggingOut ? " is-active" : ""}`}
        role="progressbar"
        aria-label="Signing out"
        aria-hidden={!loggingOut}
      />

      <header className="navbar">
        <div className="navbar__left">
          <button
            type="button"
            className="navbar__toggle"
            onClick={onToggleSidebar}
            aria-label="Toggle sidebar"
          >
            <i className="bi bi-list" style={{ fontSize: 22 }} aria-hidden="true" />
          </button>

          <nav
            ref={crumbsRef}
            className={`navbar__breadcrumbs${crumbsFit ? "" : " is-hidden"}`}
            aria-label="Breadcrumb"
            aria-hidden={!crumbsFit}
          >
            {crumbs.map((crumb, i) => (
              <span key={crumb.to} className="navbar__crumb">
                {i > 0 && (
                  <i className="bi bi-chevron-right navbar__crumb-sep" aria-hidden="true" />
                )}
                {i === crumbs.length - 1 ? (
                  <span className="is-current" aria-current="page" title={crumb.full}>
                    {crumb.label}
                  </span>
                ) : (
                  <Link to={crumb.to} title={crumb.full}>
                    {crumb.label}
                  </Link>
                )}
              </span>
            ))}
          </nav>
        </div>

        {/* Global page search — filtered against the logged-in user's role.
            Hidden by CSS below 768px. */}
        <PageSearch />

        <div className="navbar__right">
          <BranchSwitcher />

          <ChatDropdown />

          {canFullscreen && (
            <button
              type="button"
              className="navbar__icon-btn navbar__fullscreen"
              aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
              onClick={toggle}
              title={isFullscreen ? "Exit fullscreen (Esc)" : "Enter fullscreen"}
            >
              <i
                className={`bi ${isFullscreen ? "bi-fullscreen-exit" : "bi-arrows-fullscreen"}`}
                style={{ fontSize: 17 }}
                aria-hidden="true"
              />
            </button>
          )}

          <NotificationBell />

          <div className="navbar__divider" />

          <div className="dropdown" ref={menuRef}>
            <button
              type="button"
              className="navbar__user"
              onClick={() => setMenuOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label="Account menu"
            >
              <span className="avatar avatar-sm">{initials(user)}</span>
              <span className="navbar__user-meta">
                <span className="navbar__user-name">{displayName}</span>
                <span className="navbar__user-role">{formatRole(user?.role)}</span>
              </span>
              <i className="bi bi-chevron-down text-faint" style={{ fontSize: 11 }} aria-hidden="true" />
            </button>

            {menuOpen && (
              <div className="dropdown-menu" role="menu">
                {/* On phones the name/role column is hidden, so show it here */}
                {isMobile && (
                  <>
                    <div className="dropdown-label">{displayName}</div>
                    <div className="dropdown-label" style={{ paddingTop: 0 }}>{formatRole(user?.role)}</div>
                    <div className="dropdown-divider" />
                  </>
                )}
                <button type="button" role="menuitem" className="dropdown-item" onClick={() => go("/profile")}>
                  <i className="bi bi-person-circle" aria-hidden="true" />
                  My Profile
                </button>
                <button type="button" role="menuitem" className="dropdown-item" onClick={() => go("/settings")}>
                  <i className="bi bi-gear" aria-hidden="true" />
                  Settings
                </button>
                <div className="dropdown-divider" />
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item is-danger"
                  onClick={handleLogout}
                  disabled={loggingOut}
                >
                  <i className="bi bi-box-arrow-right" aria-hidden="true" />
                  {loggingOut ? "Signing out…" : "Log out"}
                </button>
              </div>
            )}
          </div>
        </div>
      </header>
    </>
  );
}