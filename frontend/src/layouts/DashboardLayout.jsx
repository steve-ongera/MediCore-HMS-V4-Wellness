// src/layouts/DashboardLayout.jsx
import { useContext, useState } from "react";
import Navbar from "../components/Navbar.jsx";
import Sidebar from "../components/Sidebar.jsx";
import FlashNotifications from "../components/FlashNotifications.jsx";
import ModuleGate from "../components/ModuleGate.jsx";
import { SidebarContext } from "../context/SidebarContext.jsx";

export default function DashboardLayout() {
  const { collapsed, toggleCollapsed } = useContext(SidebarContext);
  const [mobileOpen, setMobileOpen] = useState(false);

  const toggleSidebar = () => {
    if (window.innerWidth < 960) {
      setMobileOpen(!mobileOpen);
    } else {
      toggleCollapsed();
    }
  };

  const closeMobile = () => setMobileOpen(false);

  return (
    <div className={`app-shell ${collapsed ? "is-sidebar-collapsed" : ""} ${mobileOpen ? "is-sidebar-open" : ""}`}>
      <FlashNotifications />
      <Sidebar onNavigate={closeMobile} />
      <div className="app-main">
        <Navbar onToggleSidebar={toggleSidebar} />
        <main className="app-content">
          {/* Replaces <Outlet />: renders the page, or redirects to /dashboard
              if the URL belongs to a module this facility has switched off. */}
          <ModuleGate />
        </main>
      </div>
    </div>
  );
}