// src/layouts/AuthLayout.jsx
import { Outlet, useLocation } from "react-router-dom";

// Routes that show the background image. Everything else on AuthLayout
// (e.g. Unauthorized) renders on a plain white background by default.
const ROUTES_WITH_BACKGROUND = ["/login"];

// Pages that render their own full-screen card (e.g. Login uses .login-page
// + .login-card). They must NOT be wrapped in .auth-layout-simple__panel,
// otherwise an empty white panel shows up behind / above their card.
const ROUTES_WITH_OWN_CARD = ["/login"];

export default function AuthLayout() {
  const { pathname } = useLocation();
  const showBackground = ROUTES_WITH_BACKGROUND.includes(pathname);
  const hasOwnCard = ROUTES_WITH_OWN_CARD.includes(pathname);

  const backgroundStyle = showBackground
    ? {
        backgroundImage: "url(/background_image.png)",
        backgroundSize: "cover",
        backgroundPosition: "center",
        backgroundRepeat: "no-repeat",
      }
    : undefined;

  return (
    <div className="auth-layout-simple" style={backgroundStyle}>
      {hasOwnCard ? (
        <Outlet />
      ) : (
        <div className="auth-layout-simple__panel">
          <Outlet />
        </div>
      )}
    </div>
  );
}