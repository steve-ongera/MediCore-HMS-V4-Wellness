import { useEffect, useMemo, useState } from "react";
import { toast } from "../../context/ToastContext";
import { useAuth } from "../../context/AuthContext";
import { useModules } from "../../context/ModulesContext";
import { getModuleSettings, saveModuleSettings, getBranches } from "../../services/api";
import LoadingSpinner from "../../components/LoadingSpinner";

export default function ModuleSettings() {
  const { isGroupAdmin } = useAuth();
  const { refreshModules } = useModules();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [modules, setModules] = useState([]);   // [{key,label,group,description,is_enabled}]
  const [branches, setBranches] = useState([]);
  const [branchId, setBranchId] = useState("");  // "" = all branches (group default)

  useEffect(() => {
    if (isGroupAdmin) {
      getBranches({ page_size: 200 })
        .then((d) => setBranches(d?.results || d || []))
        .catch(() => {});
    }
  }, [isGroupAdmin]);

  useEffect(() => {
    setLoading(true);
    getModuleSettings(isGroupAdmin && branchId ? { branch: branchId } : {})
      .then((d) => setModules(d.modules))
      .catch((e) => toast.error(e.message || "Failed to load modules"))
      .finally(() => setLoading(false));
  }, [branchId, isGroupAdmin]);

  const grouped = useMemo(() => {
    const g = {};
    modules.forEach((m) => (g[m.group] ||= []).push(m));
    return g;
  }, [modules]);

  const toggle = (key) =>
    setModules((prev) => prev.map((m) => (m.key === key ? { ...m, is_enabled: !m.is_enabled } : m)));

  const setGroup = (group, value) =>
    setModules((prev) => prev.map((m) => (m.group === group ? { ...m, is_enabled: value } : m)));

  const handleSave = async () => {
    setSaving(true);
    try {
      await saveModuleSettings({
        branch: isGroupAdmin ? branchId || null : undefined,
        modules: Object.fromEntries(modules.map((m) => [m.key, m.is_enabled])),
      });
      await refreshModules();
      toast.success("Modules updated. Your sidebar has been refreshed.");
    } catch (e) {
      toast.error(e.message || "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  if (loading && modules.length === 0) return <LoadingSpinner />;

  return (
    <>
      <div className="page-header">
        <div>
          <div className="page-eyebrow">Administration</div>
          <h1 className="page-title">Modules</h1>
          <p className="page-subtitle">
            Untick the departments your facility doesn't use. They'll disappear from the sidebar and
            search for all staff. Existing data is kept and returns if you re-enable a module.
          </p>
        </div>
        <div className="page-header__actions">
          <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
            {saving ? "Saving..." : "Save changes"}
          </button>
        </div>
      </div>

      {isGroupAdmin && (
        <div className="card" style={{ marginBottom: "var(--space-3)" }}>
          <div className="card-body">
            <label className="field-label">Apply to</label>
            <select className="select" style={{ maxWidth: 320 }} value={branchId}
                    onChange={(e) => setBranchId(e.target.value)}>
              <option value="">All branches (default)</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name} only</option>)}
            </select>
          </div>
        </div>
      )}

      {Object.entries(grouped).map(([group, items]) => (
        <div className="card" key={group} style={{ marginBottom: "var(--space-3)" }}>
          <div className="card-header">
            <h5 className="card-title">{group}</h5>
            <div className="flex gap-2">
              <button className="btn btn-secondary btn-sm" onClick={() => setGroup(group, true)}>All</button>
              <button className="btn btn-secondary btn-sm" onClick={() => setGroup(group, false)}>None</button>
            </div>
          </div>
          <div className="card-body" style={{ display: "grid", gap: "var(--space-2)",
               gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))" }}>
            {items.map((m) => (
              <label key={m.key} className="flex items-center gap-2" style={{ cursor: "pointer" }}>
                <input type="checkbox" checked={m.is_enabled} onChange={() => toggle(m.key)} />
                <span>{m.label}</span>
              </label>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}