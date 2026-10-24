// components/ModuleGate.jsx
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useModules } from "../context/ModulesContext";

export default function ModuleGate() {
  const { pathname } = useLocation();
  const { isPathEnabled, loaded } = useModules();
  if (!loaded) return null;
  if (!isPathEnabled(pathname)) return <Navigate to="/dashboard" replace />;
  return <Outlet />;
}