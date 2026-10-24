import { createContext, useContext, useEffect, useState, useCallback } from "react";
import { useAuth } from "./AuthContext";
import { getEnabledModules } from "../services/api";

const ModulesContext = createContext({
  disabledPaths: [],
  loaded: true,
  isPathEnabled: () => true,
  refreshModules: () => {},
});

export function ModulesProvider({ children }) {
  const { user } = useAuth();
  const [disabledPaths, setDisabledPaths] = useState([]);
  const [loaded] = useState(true); // fail open: never block the UI

  const refreshModules = useCallback(async () => {
    try {
      const data = await getEnabledModules();
      setDisabledPaths(data.disabled_paths || []);
    } catch {
      setDisabledPaths([]);
    }
  }, []);

  useEffect(() => {
    if (user) refreshModules();
    else setDisabledPaths([]);
  }, [user, refreshModules]);

  const isPathEnabled = useCallback(
    (path) => !disabledPaths.some((p) => path === p || path.startsWith(p + "/")),
    [disabledPaths]
  );

  return (
    <ModulesContext.Provider value={{ disabledPaths, loaded, isPathEnabled, refreshModules }}>
      {children}
    </ModulesContext.Provider>
  );
}

export function useModules() {
  return useContext(ModulesContext);
}