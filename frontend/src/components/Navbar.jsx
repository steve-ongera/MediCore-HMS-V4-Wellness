import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { useAuth } from "../context/AuthContext";
import BranchSwitcher from "./BranchSwitcher.jsx";
import ChatDropdown from "./ChatDropdown.jsx";
import NotificationBell from "./NotificationBell.jsx";
import PageSearch from "./PageSearch.jsx";
import useFullscreen from "../hooks/useFullscreen.js";
import { useDevice } from "../utils/device";

// "/billing/payments" -> "Billing / Payments"
function useBreadcrumbs() {
  const { pathname } = useLocation();
  const segments = pathname.split("/").filter(Boolean);

  if (segments.length === 0) return [{ label: "Dashboard", to: "/" }];

  return segments.map((segment, i) => ({
    label: segment.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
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

  const { isFullscreen, wantsFullscreen, enter, toggle } = useFullscreen();

  // The Fullscreen API does not exist on iPhone and is pointless on phones.
  const canFullscreen =
    !isMobile &&
    typeof document !== "undefined" &&
    (document.fullscreenEnabled || document.webkitFullscreenEnabled);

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

          <nav className="navbar__breadcrumbs" aria-label="Breadcrumb">
            {crumbs.map((crumb, i) => (
              <span key={crumb.to} style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                {i > 0 && <i className="bi bi-chevron-right" style={{ fontSize: 10 }} aria-hidden="true" />}
                {i === crumbs.length - 1 ? (
                  <span className="is-current" aria-current="page">{crumb.label}</span>
                ) : (
                  <Link to={crumb.to}>{crumb.label}</Link>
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