import { useEffect, useState } from "react";
import { toast } from "../../context/ToastContext";
import { getUsers, createUser, updateUser, deleteUser, getDepartments } from "../../services/api";
import DataTable from "../../components/DataTable";
import SearchBar from "../../components/SearchBar";
import Pagination from "../../components/Pagination";
import StatusBadge from "../../components/StatusBadge";
import ConfirmDialog from "../../components/ConfirmDialog";
import Modal from "../../components/Modal";
import { formatDate, initials } from "../../utils/formatters";

const ROLE_OPTIONS = [
  { value: "SUPER_ADMIN", label: "Super Admin" },
  { value: "RECEPTIONIST", label: "Receptionist" },
  { value: "CASHIER", label: "Cashier" },
  { value: "NURSE", label: "Nurse" },
  { value: "DOCTOR", label: "Doctor" },
  { value: "LAB_TECHNOLOGIST", label: "Laboratory Technologist" },
  { value: "RADIOLOGIST", label: "Radiologist" },
  { value: "PHARMACIST", label: "Pharmacist" },
  { value: "ACCOUNTANT", label: "Accountant" },
  { value: "MORTUARY_ATTENDANT", label: "Mortuary Attendant"},
  { value: "HR_OFFICER", label: "HR Officer"},
  { value: "PROCUREMENT_OFFICER", label: "Procurement Officer"},
  { value: "AMBULANCE_DISPATCHER", label: "Ambulance Dispatcher"},
  { value: "IT_SUPPORT_OFFICER", label: "IT Support Officer"},
];

const roleLabel = (value) => ROLE_OPTIONS.find((r) => r.value === value)?.label || value;

const EMPTY_FORM = {
  username: "",
  email: "",
  first_name: "",
  last_name: "",
  role: "RECEPTIONIST",
  phone: "",
  department: "",
  password: "",
};

const STAFF_FORM_ID = "staff-form";

const toArray = (data) => (Array.isArray(data) ? data : data?.results ?? []);

export default function Users() {
  const [users, setUsers] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("");

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);

  const [pendingAction, setPendingAction] = useState(null);

  const pageSize = 20;

  useEffect(() => {
    getDepartments().then((data) => setDepartments(toArray(data))).catch(() => {});
  }, []);

  useEffect(() => {
    loadUsers();
  }, [page, search, roleFilter]);

  const loadUsers = async () => {
    setLoading(true);
    try {
      const params = { page, page_size: pageSize };
      if (search) params.search = search;
      if (roleFilter) params.role = roleFilter;
      const data = await getUsers(params);
      setUsers(data.results || toArray(data));
      setTotal(data.count ?? toArray(data).length);
    } catch (err) {
      toast.error(err.message || "Failed to load staff");
    } finally {
      setLoading(false);
    }
  };

  const openCreateForm = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setFormError("");
    setShowForm(true);
  };

  const openEditForm = (user) => {
    setEditingId(user.id);
    setForm({
      username: user.username,
      email: user.email || "",
      first_name: user.first_name || "",
      last_name: user.last_name || "",
      role: user.role,
      phone: user.phone || "",
      department: user.department || "",
      password: "",
    });
    setFormError("");
    setShowForm(true);
  };

  const closeForm = () => {
    setShowForm(false);
    setEditingId(null);
    setFormError("");
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setFormError("");
    try {
      if (editingId) {
        const { password, ...payload } = form;
        await updateUser(editingId, payload);
        toast.success("Staff member updated");
      } else {
        await createUser(form);
        toast.success("Staff member added");
      }
      closeForm();
      loadUsers();
    } catch (err) {
      setFormError(err.message || "Failed to save staff member");
    } finally {
      setSaving(false);
    }
  };

  const requestToggleActive = (user) => setPendingAction({ type: "toggle", user });
  const requestDelete = (user) => setPendingAction({ type: "delete", user });

  const confirmPendingAction = async () => {
    if (!pendingAction) return;
    const { type, user } = pendingAction;
    try {
      if (type === "toggle") {
        await updateUser(user.id, { is_active_staff: !user.is_active_staff });
        toast.success(user.is_active_staff ? "Staff member deactivated" : "Staff member reactivated");
      } else {
        await deleteUser(user.id);
        toast.success("Staff member deleted");
      }
      loadUsers();
    } catch (err) {
      toast.error(err.message || "Action failed");
    } finally {
      setPendingAction(null);
    }
  };

  const columns = [
    {
      key: "full_name",
      label: "Name",
      render: (row) => (
        <div className="table-row-avatar">
          <span className="avatar avatar-sm">
            {initials(row.full_name || row.username) || "?"}
          </span>
          <div>
            <div className="cell-primary">{row.full_name || `${row.first_name} ${row.last_name}`.trim() || row.username}</div>
            <div className="text-2xs text-tertiary">{row.email || "—"}</div>
          </div>
        </div>
      ),
    },
    {
      key: "username",
      label: "Username",
      render: (row) => <span className="cell-mono">{row.username}</span>,
    },
    {
      key: "role",
      label: "Role",
      render: (row) => <StatusBadge status={roleLabel(row.role)} variant="neutral" />,
    },
    {
      key: "department",
      label: "Department",
      render: (row) => departments.find((d) => d.id === row.department)?.name || "—",
    },
    {
      key: "phone",
      label: "Phone",
      render: (row) => row.phone || "—",
    },
    {
      key: "date_joined",
      label: "Joined",
      render: (row) => (row.date_joined ? formatDate(row.date_joined) : "—"),
    },
    {
      key: "status",
      label: "Status",
      render: (row) => (
        <button
          className="btn-icon-only-labeled"
          onClick={() => requestToggleActive(row)}
          title={row.is_active_staff ? "Deactivate" : "Reactivate"}
        >
          <StatusBadge
            status={row.is_active_staff ? "Active" : "Deactivated"}
            variant={row.is_active_staff ? "success" : "secondary"}
          />
        </button>
      ),
    },
    {
      key: "actions",
      label: "",
      render: (row) => (
        <div className="flex gap-1 justify-end">
          <button className="btn-icon-only" onClick={() => openEditForm(row)} title="Edit staff member">
            <i className="bi bi-pencil"></i>
          </button>
          <button
            className="btn-icon-only"
            style={{ color: "var(--danger-strong)" }}
            onClick={() => requestDelete(row)}
            title="Delete staff member"
          >
            <i className="bi bi-trash"></i>
          </button>
        </div>
      ),
    },
  ];

  if (loading && users.length === 0) {
    return (
      <div className="loading-screen">
        <div className="spinner spinner-lg"></div>
        <span className="loading-screen__label">Loading staff...</span>
      </div>
    );
  }

  return (
    <>
      <div className="page-header">
        <div>
          <div className="page-eyebrow">Settings</div>
          <h1 className="page-title">Staff</h1>
          <p className="page-subtitle">Manage staff accounts, roles, and access</p>
        </div>
        <div className="page-header__actions">
          <button className="btn btn-primary" onClick={openCreateForm}>
            <i className="bi bi-person-plus  me-1"></i>
            Add Staff
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div className="flex items-center gap-3 flex-wrap" style={{ flex: 1 }}>
            <SearchBar
              placeholder="Search by name, username, email, or phone..."
              onSearch={(val) => {
                setSearch(val);
                setPage(1);
              }}
              delay={400}
            />
          </div>
          <div className="flex items-center gap-3">
            <select
              className="select"
              value={roleFilter}
              onChange={(e) => {
                setRoleFilter(e.target.value);
                setPage(1);
              }}
              style={{ minWidth: "160px" }}
            >
              <option value="">All roles</option>
              {ROLE_OPTIONS.map((r) => (
                <option key={r.value} value={r.value}>{r.label}</option>
              ))}
            </select>
            <span className="text-tertiary text-sm" style={{ whiteSpace: "nowrap" }}>
              {total} staff member{total !== 1 ? "s" : ""}
            </span>
          </div>
        </div>

        <div className="card-body p-0">
          <DataTable
            columns={columns}
            data={users}
            loading={loading}
            emptyMessage="No staff found. Add a staff member to get started."
          />

          <Pagination page={page} count={total} pageSize={pageSize} onPageChange={setPage} />
        </div>
      </div>

      {/* Staff Modal (shared Modal component) */}
      <Modal
        show={showForm}
        onClose={closeForm}
        title={editingId ? "Edit Staff Member" : "Add Staff Member"}
        description={editingId ? "Update staff member details" : "Create a new staff account"}
        size="lg"
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={closeForm} disabled={saving}>
              Cancel
            </button>
            {/* Submits the form below via the form attribute, so native `required` validation still runs */}
            <button type="submit" form={STAFF_FORM_ID} className="btn btn-primary" disabled={saving}>
              {saving ? (
                <>
                  <span
                    className="spinner spinner-sm"
                    style={{
                      display: "inline-block",
                      width: "16px",
                      height: "16px",
                      marginRight: "var(--space-2)",
                    }}
                  ></span>
                  Saving...
                </>
              ) : (
                editingId ? "Update Staff" : "Add Staff"
              )}
            </button>
          </>
        }
      >
        <form id={STAFF_FORM_ID} onSubmit={handleSubmit}>
          {formError && (
            <div
              className="alert alert-danger"
              style={{
                padding: "var(--space-3) var(--space-4)",
                background: "var(--danger-soft)",
                color: "var(--danger-strong)",
                borderRadius: "var(--radius-md)",
                marginBottom: "var(--space-4)",
                fontSize: "var(--fs-sm)",
              }}
            >
              {formError}
            </div>
          )}

          <div className="field-row">
            <div className="field">
              <label className="field-label" htmlFor="staff_first_name">
                First Name <span className="required">*</span>
              </label>
              <input
                id="staff_first_name"
                className="input"
                value={form.first_name}
                onChange={(e) => setForm({ ...form, first_name: e.target.value })}
                placeholder="John"
                required
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="staff_last_name">
                Last Name <span className="required">*</span>
              </label>
              <input
                id="staff_last_name"
                className="input"
                value={form.last_name}
                onChange={(e) => setForm({ ...form, last_name: e.target.value })}
                placeholder="Doe"
                required
              />
            </div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="staff_username">
              Username <span className="required">*</span>
            </label>
            <input
              id="staff_username"
              className="input"
              value={form.username}
              onChange={(e) => setForm({ ...form, username: e.target.value })}
              placeholder="johndoe"
              disabled={!!editingId}
              required
            />
            {editingId && (
              <span className="field-hint">Username cannot be changed</span>
            )}
          </div>

          <div className="field">
            <label className="field-label" htmlFor="staff_email">Email Address</label>
            <input
              id="staff_email"
              type="email"
              className="input"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              placeholder="john@hospital.com"
            />
          </div>

          <div className="field-row">
            <div className="field">
              <label className="field-label" htmlFor="staff_role">
                Role <span className="required">*</span>
              </label>
              <select
                id="staff_role"
                className="select"
                value={form.role}
                onChange={(e) => setForm({ ...form, role: e.target.value })}
                required
              >
                {ROLE_OPTIONS.map((r) => (
                  <option key={r.value} value={r.value}>{r.label}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="staff_department">Department</label>
              <select
                id="staff_department"
                className="select"
                value={form.department}
                onChange={(e) => setForm({ ...form, department: e.target.value })}
              >
                <option value="">None</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="staff_phone">Phone Number</label>
            <div className="input-group">
              <span className="input-addon">+254</span>
              <input
                id="staff_phone"
                className="input"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder="712345678"
              />
            </div>
          </div>

          {!editingId && (
            <div className="field">
              <label className="field-label" htmlFor="staff_password">
                Password <span className="required">*</span>
              </label>
              <input
                id="staff_password"
                type="password"
                className="input"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                placeholder="Min 8 characters"
                minLength={8}
                required
              />
              <span className="field-hint">Must be at least 8 characters</span>
            </div>
          )}
        </form>
      </Modal>

      <ConfirmDialog
        show={!!pendingAction}
        onClose={() => setPendingAction(null)}
        onConfirm={confirmPendingAction}
        title={pendingAction?.type === "delete" ? "Delete Staff Member" : "Change Staff Status"}
        message={
          pendingAction?.type === "delete"
            ? "Are you sure you want to delete this staff member? This action cannot be undone."
            : `Are you sure you want to ${pendingAction?.user?.is_active_staff ? "deactivate" : "reactivate"} this staff member?`
        }
        variant={pendingAction?.type === "delete" ? "danger" : "warning"}
      />
    </>
  );
}