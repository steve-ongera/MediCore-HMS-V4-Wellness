/**
 * ============================================================================
 * Medicore HMIS — API service layer  (src/services/api.js)
 * ============================================================================
 *
 * Single source of truth for every HTTP call the React frontend makes to the
 * Django REST Framework backend.
 *
 * HOW THIS FILE IS ORGANISED
 *   1. Axios client, interceptors (auth header, branch header, token refresh)
 *   2. Small helpers (unwrap, qs, toFormData)
 *   3. Endpoint wrappers, grouped by module (Auth, Patients, Pharmacy, ...)
 *
 * CONVENTIONS (read before adding a new endpoint)
 *   - Every wrapper is a one-liner: `export const verbNoun = (args) => unwrap(client.<method>(url))`.
 *   - List endpoints take a `params` object and build the query string with `qs()`.
 *   - Detail/update/delete endpoints take the resource `id` as first argument.
 *   - Custom DRF actions (`@action`) are POSTs to `/<resource>/<id>/<action>/`.
 *   - Every URL ends with a trailing slash — Django's APPEND_SLASH depends on it.
 *   - Always go through `unwrap()` so callers get plain data / a normalised Error.
 *   - File uploads must use FormData (see `toFormData`) + multipart header.
 *
 * ERROR HANDLING
 *   `unwrap()` rethrows a standard `Error` with:
 *     .message -> human-readable text (safe to show in a toast)
 *     .status  -> HTTP status code
 *     .errors  -> raw DRF `errors` payload (use for field-level form errors)
 *
 * NOTE FOR REVIEWERS
 *   This file was reorganised for readability only. No endpoint, URL, or
 *   behaviour was changed. Known oddities (typos, duplicate aliases) are
 *   flagged with "NOTE:" comments rather than silently fixed, because other
 *   screens may already depend on them.
 */
import axios from "axios";

// ===========================================================================
// 1. CLIENT CONFIGURATION
// ===========================================================================

// API root. Prefer the Vite env var in deployed environments; fall back to
// "same host, port 8000" so local dev works on any LAN IP without config.
const BASE_URL =
  import.meta.env.VITE_API_BASE_URL ||
  `${window.location.protocol}//${window.location.hostname}:8000/api`;

const client = axios.create({
  baseURL: BASE_URL,
  headers: { "Content-Type": "application/json" },
});

// ---------------------------------------------------------------------------
// Request interceptor
//   - Attaches the JWT access token.
//   - Attaches the active branch (multi-branch hospitals) so the backend can
//     scope queries to it via the `X-Branch-Context` header.
// ---------------------------------------------------------------------------
client.interceptors.request.use((config) => {
  const token = localStorage.getItem("access_token");
  if (token) config.headers.Authorization = `Bearer ${token}`;

  const currentBranch = localStorage.getItem("current_branch_id");
  if (currentBranch) {
    config.headers["X-Branch-Context"] = currentBranch;
  }

  return config;
});

// ---------------------------------------------------------------------------
// Response interceptor: automatic JWT refresh on 401
//
// Flow:
//   1. A request fails with 401.
//   2. The FIRST failing request triggers a refresh call; `isRefreshing`
//      blocks any others from doing the same.
//   3. Other requests that fail meanwhile are parked in `refreshQueue` and
//      replayed with the new token once the refresh succeeds (or rejected
//      together if it fails).
//   4. `_retry` guarantees a request is only retried once (no infinite loops).
// ---------------------------------------------------------------------------
let isRefreshing = false;
let refreshQueue = [];

// Settle every parked request: reject them all on error, otherwise resolve
// them with the fresh access token.
const processQueue = (error, token = null) => {
  refreshQueue.forEach(({ resolve, reject }) => (error ? reject(error) : resolve(token)));
  refreshQueue = [];
};

// Silent logout: no modal, just clear credentials and go to the login page.
// Only fires when the refresh token is missing or genuinely invalid.
function forceLogout() {
  localStorage.clear();
  if (window.location.pathname !== "/login") {
    window.location.href = "/login";
  }
}

client.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;

    // Never try to refresh on the auth endpoints themselves — a 401 there
    // means bad credentials / bad OTP, not an expired session.
    const isAuthRoute =
      originalRequest.url?.includes("/auth/login") ||
      originalRequest.url?.includes("/auth/refresh") ||
      originalRequest.url?.includes("/auth/verify-otp");

    if (error.response?.status === 401 && !originalRequest._retry && !isAuthRoute) {
      // A refresh is already in flight: wait for it, then replay this request.
      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          refreshQueue.push({ resolve, reject });
        }).then((token) => {
          originalRequest.headers.Authorization = `Bearer ${token}`;
          return client(originalRequest);
        });
      }

      originalRequest._retry = true;
      isRefreshing = true;

      const refreshToken = localStorage.getItem("refresh_token");
      if (!refreshToken) {
        isRefreshing = false;
        forceLogout();
        return Promise.reject(error);
      }

      try {
        // Use bare `axios` (not `client`) so this call skips our interceptors.
        const { data } = await axios.post(`${BASE_URL}/auth/refresh/`, { refresh: refreshToken });
        localStorage.setItem("access_token", data.access);
        // If the backend rotates refresh tokens, keep the new one.
        if (data.refresh) localStorage.setItem("refresh_token", data.refresh);
        client.defaults.headers.Authorization = `Bearer ${data.access}`;
        processQueue(null, data.access);
        originalRequest.headers.Authorization = `Bearer ${data.access}`;
        return client(originalRequest);
      } catch (refreshError) {
        processQueue(refreshError, null);
        forceLogout();
        return Promise.reject(refreshError);
      } finally {
        isRefreshing = false;
      }
    }

    return Promise.reject(error);
  }
);

// ===========================================================================
// 2. HELPERS
// ===========================================================================

/**
 * Unwraps an axios promise.
 *  - Success: resolves with `response.data` (not the whole axios response).
 *  - Failure: throws a plain Error built from the DRF envelope
 *    `{ success, status_code, errors }`, with `.status` and `.errors` attached.
 * Message priority: errors.detail -> errors (string) -> errors (JSON) -> axios message -> fallback.
 */
const unwrap = (promise) =>
  promise.then((res) => res.data).catch((err) => {
    const payload = err.response?.data;
    const message =
      payload?.errors?.detail ||
      (typeof payload?.errors === "string" ? payload.errors : null) ||
      (payload?.errors && JSON.stringify(payload.errors)) ||
      err.message ||
      "Something went wrong";
    const wrapped = new Error(message);
    wrapped.status = err.response?.status;
    wrapped.errors = payload?.errors;
    throw wrapped;
  });

/**
 * Builds a query string from an object, skipping undefined / null / "" values.
 *   qs({ page: 2, search: "john", status: "" }) -> "?page=2&search=john"
 *   qs({})                                       -> ""
 */
const qs = (params = {}) => {
  const clean = Object.fromEntries(
    Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "")
  );
  const s = new URLSearchParams(clean).toString();
  return s ? `?${s}` : "";
};

/**
 * Builds multipart FormData for endpoints that accept file uploads.
 * Skips undefined / null values. (Function declaration, so it is hoisted and
 * safe to use by the upload wrappers below.)
 */
function toFormData(obj) {
  const form = new FormData();
  Object.entries(obj).forEach(([key, value]) => {
    if (value !== undefined && value !== null) form.append(key, value);
  });
  return form;
}

// ===========================================================================
// 3. ENDPOINTS
// ===========================================================================

// ===========================================================================
// AUTH
// ===========================================================================
export const login = (username, password) => unwrap(client.post("/auth/login/", { username, password }));
export const logout = (refresh) => unwrap(client.post("/auth/logout/", { refresh }));
export const getMe = () => unwrap(client.get("/auth/me/"));
export const changePassword = (payload) => unwrap(client.post("/auth/change-password/", payload));

// Two-factor (OTP) step of the login flow
export const verifyLoginOTP = (payload) => unwrap(client.post("/auth/verify-otp/", payload));
export const resendLoginOTP = (payload) => unwrap(client.post("/auth/resend-otp/", payload));

// ===========================================================================
// SECURITY & AUDIT
// ===========================================================================
export const getLoginAttempts = (params) => unwrap(client.get(`/login-attempts/${qs(params)}`));
export const getUserSessions = (params) => unwrap(client.get(`/user-sessions/${qs(params)}`));
export const getActiveSessions = () => unwrap(client.get("/user-sessions/active/"));
export const getSecurityAuditLogs = (params) => unwrap(client.get(`/security-audit-logs/${qs(params)}`));
export const getAccountLockouts = (params) => unwrap(client.get(`/account-lockouts/${qs(params)}`));
export const unlockAccount = (id) => unwrap(client.post(`/account-lockouts/${id}/unlock/`));

// General audit trail + transaction log
export const getAuditLogs = (params) => unwrap(client.get(`/audit-logs/${qs(params)}`));
export const getAllTransactions = (params) => unwrap(client.get(`/transactions/${qs(params)}`));

// ===========================================================================
// ADMINISTRATION: USERS (Super Admin), DEPARTMENTS, BRANCHES, SETTINGS
// ===========================================================================
export const getUsers = (params) => unwrap(client.get(`/users/${qs(params)}`));
export const getUser = (id) => unwrap(client.get(`/users/${id}/`));
export const createUser = (payload) => unwrap(client.post("/users/", payload));
export const updateUser = (id, payload) => unwrap(client.patch(`/users/${id}/`, payload));
export const deleteUser = (id) => unwrap(client.delete(`/users/${id}/`));
export const resetUserPassword = (id, newPassword) =>
  unwrap(client.post(`/users/${id}/reset-password/`, { new_password: newPassword }));
export const toggleUserActive = (id) => unwrap(client.post(`/users/${id}/toggle-active/`));

export const getDepartments = (params) => unwrap(client.get(`/departments/${qs(params)}`));
export const createDepartment = (payload) => unwrap(client.post("/departments/", payload));
export const updateDepartment = (id, payload) => unwrap(client.patch(`/departments/${id}/`, payload));
export const deleteDepartment = (id) => unwrap(client.delete(`/departments/${id}/`));

// Branches (multi-branch support; active branch is sent via X-Branch-Context)
export const getMyAccessibleBranches = () => unwrap(client.get("/branches/my-accessible/"));
export const getBranches = (params) => unwrap(client.get(`/branches/${qs(params)}`));
export const createBranch = (payload) => unwrap(client.post("/branches/", payload));
export const updateBranch = (id, payload) => unwrap(client.patch(`/branches/${id}/`, payload));
export const assignBranchStaff = (payload) => unwrap(client.post("/branch-staff-assignments/", payload));

// Feature-module toggles (which HMIS modules are enabled for the facility)
export const getModuleSettings = (params) => unwrap(client.get(`/modules/settings/${qs(params)}`));
export const saveModuleSettings = (payload) => unwrap(client.put("/modules/settings/", payload));
export const getEnabledModules = () => unwrap(client.get("/modules/enabled/"));

// Facility licence (singleton resource — no id in the URL)
export const getFacilityLicense = () => unwrap(client.get("/facility-license/"));
export const updateFacilityLicense = (payload) => unwrap(client.patch("/facility-license/", payload));

// ===========================================================================
// PATIENTS
// ===========================================================================
export const getPatients = (params) => unwrap(client.get(`/patients/${qs(params)}`));
export const getPatient = (id) => unwrap(client.get(`/patients/${id}/`));
export const createPatient = (payload) => unwrap(client.post("/patients/", payload));
export const updatePatient = (id, payload) => unwrap(client.patch(`/patients/${id}/`, payload));
export const deletePatient = (id) => unwrap(client.delete(`/patients/${id}/`));
// `browse: true` is sent as ?browse=true (lets the backend return a broader list); omitted when false.
export const searchPatient = (query, { browse = false } = {}) =>
  unwrap(client.get(`/patients/search/${qs({ q: query, browse: browse ? "true" : undefined })}`));
export const getPatientVisits = (id) => unwrap(client.get(`/patients/${id}/visits/`));
export const getPatientSummary = (id) => unwrap(client.get(`/patients/${id}/summary/`));
export const getFollowUpStatus = (patientId) => unwrap(client.get(`/patients/${patientId}/follow-up-status/`));
export const getPatientConsultationHistory = (patientId, params) =>
  unwrap(client.get(`/patients/${patientId}/consultation-history/${qs(params)}`));
export const getPatientBilling = (patientId) => unwrap(client.get(`/patients/${patientId}/billing/`));

// Allergies & medical history notes
export const createAllergy = (payload) => unwrap(client.post("/allergies/", payload));
export const deleteAllergy = (id) => unwrap(client.delete(`/allergies/${id}/`));
export const createMedicalHistoryNote = (payload) => unwrap(client.post("/medical-history/", payload));
export const deleteMedicalHistoryNote = (id) => unwrap(client.delete(`/medical-history/${id}/`));

// Resolves a scanned patient QR/barcode payload to a record
export const scanQRCode = (rawText) => unwrap(client.post("/qr-scan/", { raw_text: rawText }));

// ===========================================================================
// VISITS
// ===========================================================================
export const getVisits = (params) => unwrap(client.get(`/visits/${qs(params)}`));
export const getVisit = (id) => unwrap(client.get(`/visits/${id}/`));
export const registerVisit = (payload) => unwrap(client.post("/visits/", payload));
export const updateVisit = (id, payload) => unwrap(client.patch(`/visits/${id}/`, payload));
// NOTE: getVisitDetail hits the same URL as getVisit; kept as an alias for existing callers.
export const getVisitDetail = (id) => unwrap(client.get(`/visits/${id}/`));
export const deleteVisit = (id) => unwrap(client.delete(`/visits/${id}/`));

// ===========================================================================
// QUEUE
// ===========================================================================
export const getQueue = (params) => unwrap(client.get(`/queue/${qs(params)}`));
export const getMyQueue = (queueType) => unwrap(client.get(`/queue/my-queue/${qs({ queue_type: queueType })}`));
export const callNextInQueue = (id) => unwrap(client.post(`/queue/${id}/call-next/`));
export const updateQueueEntry = (id, payload) => unwrap(client.patch(`/queue/${id}/`, payload));

// ===========================================================================
// NURSE / TRIAGE (OUTPATIENT VITALS)
// ===========================================================================
export const getVitals = (params) => unwrap(client.get(`/vitals/${qs(params)}`));
export const saveVitals = (payload) => unwrap(client.post("/vitals/", payload));
export const getLatestVitals = (params) => unwrap(client.get(`/vitals/latest/${qs(params)}`));

// ===========================================================================
// ICD-10 DIAGNOSIS CODES
// ===========================================================================
// Lookup / autocomplete used by clinical forms
export const lookupIcd10 = (query) => unwrap(client.get(`/icd10/lookup/${qs({ q: query })}`));
export const autocompleteIcd10 = (query) => unwrap(client.get(`/icd10/autocomplete/${qs({ q: query })}`));
export const quickAddIcd10 = (payload) => unwrap(client.post("/icd10/quick-add/", payload));

// Admin management of ICD-10 codes (CRUD)
export const getICD10CodesPaginated = (params) => unwrap(client.get(`/icd10/${qs(params)}`));
export const getICD10CodeDetail = (id) => unwrap(client.get(`/icd10/${id}/`));
export const createICD10Code = (payload) => unwrap(client.post("/icd10/", payload));
export const updateICD10Code = (id, payload) => unwrap(client.patch(`/icd10/${id}/`, payload));
export const deleteICD10Code = (id) => unwrap(client.delete(`/icd10/${id}/`));
// Plain search variant (uses DRF `?search=`, unlike `lookupIcd10` which uses `?q=`)
export const searchICD10Codes = (search) => unwrap(client.get(`/icd10/${qs({ search })}`));

// Medical-records coding review (verify / correct diagnoses entered by clinicians)
export const getUnverifiedDiagnoses = () => unwrap(client.get("/icd-coding-review/unverified/"));
export const getUncodedDiagnoses = () => unwrap(client.get("/icd-coding-review/uncoded/"));
export const verifyDiagnosisCoding = (id) => unwrap(client.post(`/icd-coding-review/${id}/verify/`));
export const correctDiagnosisCoding = (id, payload) => unwrap(client.post(`/icd-coding-review/${id}/correct/`, payload));

// ===========================================================================
// DOCTOR / CONSULTATION
// ===========================================================================
export const getConsultations = (params) => unwrap(client.get(`/consultations/${qs(params)}`));
export const getConsultation = (id) => unwrap(client.get(`/consultations/${id}/`));
export const startConsultation = (payload) => unwrap(client.post("/consultations/", payload));
export const saveConsultation = (id, payload) => unwrap(client.patch(`/consultations/${id}/`, payload));
export const deleteConsultation = (id) => unwrap(client.delete(`/consultations/${id}/`));

// Consultation lifecycle
export const pauseConsultation = (id, payload) => unwrap(client.post(`/consultations/${id}/pause/`, payload));
export const resumeConsultation = (id) => unwrap(client.post(`/consultations/${id}/resume/`));
export const completeConsultation = (id, payload = {}) => unwrap(client.post(`/consultations/${id}/complete/`, payload));

// Previous consultations for a patient (note: uses axios `params`, not qs())
export const getPreviousConsultations = (patientId) =>
  unwrap(client.get("/previous-consultations/", { params: { patient: patientId } }));

// Diagnoses on a consultation
export const addDiagnosis = (id, payload) => unwrap(client.post(`/consultations/${id}/add-diagnosis/`, payload));
export const removeConsultationDiagnosis = (consultationId, diagnosisId) =>
  unwrap(client.post(`/consultations/${consultationId}/remove-diagnosis/`, { diagnosis_id: diagnosisId }));
export const setPrimaryDiagnosis = (consultationId, diagnosisId) =>
  unwrap(client.post(`/consultations/${consultationId}/set-primary-diagnosis/`, { diagnosis_id: diagnosisId }));

// Procedures performed during a consultation
export const addConsultationProcedure = (consultationId, payload) =>
  unwrap(client.post(`/consultations/${consultationId}/add-procedure/`, payload));
export const updateConsultationProcedure = (consultationId, procedureId, payload) =>
  unwrap(client.patch(`/consultations/${consultationId}/procedures/${procedureId}/`, payload));
export const deleteConsultationProcedure = (consultationId, procedureId) =>
  unwrap(client.delete(`/consultations/${consultationId}/procedures/${procedureId}/`));

// Prescriptions
export const getPrescriptions = (params) => unwrap(client.get(`/prescriptions/${qs(params)}`));
export const createPrescription = (payload) => unwrap(client.post("/prescriptions/", payload));
export const updatePrescription = (id, payload) => unwrap(client.patch(`/prescriptions/${id}/`, payload));
export const deletePrescription = (id) => unwrap(client.delete(`/prescriptions/${id}/`));
// Pharmacy flags a prescription item as out of stock (and can undo it)
export const markPrescriptionUnavailable = (id, reason) =>
  unwrap(client.post(`/prescriptions/${id}/mark-unavailable/`, { reason }));
export const restorePrescriptionAvailability = (id) =>
  unwrap(client.post(`/prescriptions/${id}/restore-availability/`));

// Deleting lab / radiology orders from a consultation
// (create/list wrappers live in the LABORATORY and RADIOLOGY sections)
export const deleteLabOrder = (id) => unwrap(client.delete(`/lab-orders/${id}/`));
export const deleteRadiologyOrder = (id) => unwrap(client.delete(`/radiology-orders/${id}/`));
export const adjustLabOrderAmount = (id, payload) => unwrap(client.post(`/lab-orders/${id}/adjust-amount/`, payload));
export const adjustRadiologyOrderAmount = (id, payload) => unwrap(client.post(`/radiology-orders/${id}/adjust-amount/`, payload));

// ===========================================================================
// CARE PLANS & FOLLOW-UPS
// ===========================================================================
export const getCarePlans = (params) => unwrap(client.get(`/care-plans/${qs(params)}`));
export const getCarePlanDetail = (id) => unwrap(client.get(`/care-plans/${id}/`));
export const createCarePlan = (payload) => unwrap(client.post("/care-plans/", payload));
export const getCarePlansByPatient = (patientId) => unwrap(client.get(`/care-plans/by-patient/${patientId}/`));
export const addFollowUpTask = (carePlanId, payload) => unwrap(client.post(`/care-plans/${carePlanId}/add-task/`, payload));
export const addCareMilestone = (carePlanId, payload) => unwrap(client.post(`/care-plans/${carePlanId}/add-milestone/`, payload));
export const addMonitoringReading = (carePlanId, payload) => unwrap(client.post(`/care-plans/${carePlanId}/add-reading/`, payload));
export const closeCarePlan = (id) => unwrap(client.post(`/care-plans/${id}/close/`));

export const getFollowUpTasks = (params) => unwrap(client.get(`/follow-up-tasks/${qs(params)}`));
export const getMyFollowUpTasks = () => unwrap(client.get("/follow-up-tasks/my-tasks/"));
export const getOverdueFollowUps = () => unwrap(client.get("/follow-up-tasks/overdue/"));
export const getDueTodayFollowUps = () => unwrap(client.get("/follow-up-tasks/due-today/"));
export const getFollowUpDashboard = () => unwrap(client.get("/follow-up-tasks/dashboard/"));
export const completeFollowUpTask = (id, payload) => unwrap(client.post(`/follow-up-tasks/${id}/complete/`, payload));
export const markFollowUpMissed = (id, payload) => unwrap(client.post(`/follow-up-tasks/${id}/mark-missed/`, payload));
export const cancelFollowUpTask = (id) => unwrap(client.post(`/follow-up-tasks/${id}/cancel/`));
// NOTE: `addMilestone` looks suspect — it issues a GET to "/follow-up-task/add-milestone"
// (singular, no trailing slash, no id). Compare with `addCareMilestone` above. Left unchanged;
// verify against the backend before relying on it.
export const addMilestone = (id) => unwrap(client.get("/follow-up-task/add-milestone"));

// ===========================================================================
// DOCTOR MANAGEMENT (profiles, schedules, holidays, commissions)
// ===========================================================================
export const getDoctorProfiles = (params) => unwrap(client.get(`/doctor-profiles/${qs(params)}`));
export const getDoctorProfile = (id) => unwrap(client.get(`/doctor-profiles/${id}/`));
export const createDoctorProfile = (payload) => unwrap(client.post("/doctor-profiles/", payload));
export const updateDoctorProfile = (id, payload) => unwrap(client.patch(`/doctor-profiles/${id}/`, payload));
export const deleteDoctorProfile = (id) => unwrap(client.delete(`/doctor-profiles/${id}/`));
export const getDoctorTreatmentHistory = (id) => unwrap(client.get(`/doctor-profiles/${id}/treatment-history/`));
export const getDoctorVisits = (id) => unwrap(client.get(`/doctor-profiles/${id}/visits/`));

export const getDoctorSchedules = (params) => unwrap(client.get(`/doctor-schedules/${qs(params)}`));
export const createDoctorSchedule = (payload) => unwrap(client.post("/doctor-schedules/", payload));

export const getDoctorHolidays = (params) => unwrap(client.get(`/doctor-holidays/${qs(params)}`));
export const createDoctorHoliday = (payload) => unwrap(client.post("/doctor-holidays/", payload));
export const approveDoctorHoliday = (id) => unwrap(client.post(`/doctor-holidays/${id}/approve/`));
export const rejectDoctorHoliday = (id) => unwrap(client.post(`/doctor-holidays/${id}/reject/`));

export const getDoctorCommissions = (params) => unwrap(client.get(`/doctor-commissions/${qs(params)}`));
export const markCommissionPaid = (id) => unwrap(client.post(`/doctor-commissions/${id}/mark-paid/`));

// ===========================================================================
// LABORATORY
// ===========================================================================
// Test catalog
export const getLabTestCatalog = (params) => unwrap(client.get(`/lab-tests-catalog/${qs(params)}`));
export const createLabTest = (payload) => unwrap(client.post("/lab-tests-catalog/", payload));
export const updateLabTest = (id, payload) => unwrap(client.patch(`/lab-tests-catalog/${id}/`, payload));
export const deleteLabTest = (id) => unwrap(client.delete(`/lab-tests-catalog/${id}/`));
export const searchLabTests = (query, { includeHidden = false } = {}) =>
  unwrap(client.get(`/lab-tests-catalog/autocomplete/${qs({ q: query, include_hidden: includeHidden ? "true" : undefined })}`));
export const quickAddLabTest = (payload) => unwrap(client.post("/lab-tests-catalog/quick-add/", payload));

// Orders & results
export const getLabOrders = (params) => unwrap(client.get(`/lab-orders/${qs(params)}`));
export const getPendingLabOrders = () => unwrap(client.get("/lab-orders/pending/"));
export const createLabOrder = (payload) => unwrap(client.post("/lab-orders/", payload));
export const collectLabOrder = (id) => unwrap(client.post(`/lab-orders/${id}/collect/`));
// Multipart: results may include an attached file
export const uploadLabResults = (payload) => {
  const form = toFormData(payload);
  return unwrap(client.post("/lab-results/", form, { headers: { "Content-Type": "multipart/form-data" } }));
};

// ===========================================================================
// RADIOLOGY & PACS
// ===========================================================================
// Test catalog
export const getRadiologyTestCatalog = (params) => unwrap(client.get(`/radiology-tests-catalog/${qs(params)}`));
export const createRadiologyTest = (payload) => unwrap(client.post("/radiology-tests-catalog/", payload));
export const updateRadiologyTest = (id, payload) => unwrap(client.patch(`/radiology-tests-catalog/${id}/`, payload));
export const deleteRadiologyTest = (id) => unwrap(client.delete(`/radiology-tests-catalog/${id}/`));

// Orders & reports
export const getRadiologyOrders = (params) => unwrap(client.get(`/radiology-orders/${qs(params)}`));
export const getPendingRadiologyOrders = () => unwrap(client.get("/radiology-orders/pending/"));
export const createRadiologyOrder = (payload) => unwrap(client.post("/radiology-orders/", payload));
// Multipart: report may include an attached file
export const uploadRadiologyReport = (payload) => {
  const form = toFormData(payload);
  return unwrap(client.post("/radiology-results/", form, { headers: { "Content-Type": "multipart/form-data" } }));
};

// PACS (imaging studies, viewer, reporting)
export const getPACSStudies = (params) => unwrap(client.get(`/pacs-studies/${qs(params)}`));
export const getPACSWorklist = () => unwrap(client.get("/pacs-studies/worklist/"));
export const getPendingPACSReports = () => unwrap(client.get("/pacs-studies/pending-reports/"));
export const getPACSStudyDetail = (id) => unwrap(client.get(`/pacs-studies/${id}/`));
export const schedulePACSStudy = (payload) => unwrap(client.post("/pacs-studies/", payload));
export const simulatePACSImages = (id, payload) => unwrap(client.post(`/pacs-studies/${id}/simulate-images/`, payload));
export const getPACSViewerUrl = (id) => unwrap(client.get(`/pacs-studies/${id}/viewer-url/`));
export const savePACSReport = (id, payload) => unwrap(client.post(`/pacs-studies/${id}/save-report/`, payload));
export const finalizePACSReport = (id) => unwrap(client.post(`/pacs-studies/${id}/finalize-report/`));

// ===========================================================================
// PHARMACY / INVENTORY
// ===========================================================================
// Medicines
export const getMedicines = (params) => unwrap(client.get(`/medicines/${qs(params)}`));
export const createMedicine = (payload) => unwrap(client.post("/medicines/", payload));
export const updateMedicine = (id, payload) => unwrap(client.patch(`/medicines/${id}/`, payload));
export const getLowStockMedicines = () => unwrap(client.get("/medicines/low-stock/"));
export const searchMedicines = (query, { includeHidden = false } = {}) =>
  unwrap(client.get(`/medicines/autocomplete/${qs({ q: query, include_hidden: includeHidden ? "true" : undefined })}`));
export const quickAddMedicine = (payload) => unwrap(client.post("/medicines/quick-add/", payload));
export const getMedicineBranchStock = (id) => unwrap(client.get(`/medicines/${id}/branch-stock/`));
export const setMedicineStock = (id, payload) => unwrap(client.post(`/medicines/${id}/set-stock/`, payload));

// Suppliers
export const getSuppliers = (params) => unwrap(client.get(`/suppliers/${qs(params)}`));
export const createSupplier = (payload) => unwrap(client.post("/suppliers/", payload));
export const updateSupplier = (id, payload) => unwrap(client.patch(`/suppliers/${id}/`, payload));
export const deleteSupplier = (id) => unwrap(client.delete(`/suppliers/${id}/`));

// Batches & stock movements
export const getMedicineBatches = (params) => unwrap(client.get(`/medicine-batches/${qs(params)}`));
export const createMedicineBatch = (payload) => unwrap(client.post("/medicine-batches/", payload));
export const updateMedicineBatch = (id, payload) => unwrap(client.patch(`/medicine-batches/${id}/`, payload));
export const getExpiringBatches = () => unwrap(client.get("/medicine-batches/expiring-soon/"));

export const getStockTransactions = (params) => unwrap(client.get(`/stock-transactions/${qs(params)}`));
export const createStockTransaction = (payload) => unwrap(client.post("/stock-transactions/", payload));

// Dispensing
// NOTE: `dispenseMedicine` and `prepareDispense` POST to the same endpoint
// (kept as two names for existing callers). `completeDispense` finalises it.
export const dispenseMedicine = (payload) => unwrap(client.post("/pharmacy-dispenses/", payload));
export const prepareDispense = (payload) => unwrap(client.post("/pharmacy-dispenses/", payload));
export const completeDispense = (id) => unwrap(client.post(`/pharmacy-dispenses/${id}/complete/`));
export const getPendingCompletionDispenses = () => unwrap(client.get("/pharmacy-dispenses/pending-completion/"));
export const getDispenses = (params) => unwrap(client.get(`/pharmacy-dispenses/${qs(params)}`));

// Walk-in / OTC sales (POS) — no patient record required
export const getOTCSales = (params) => unwrap(client.get(`/otc-sales/${qs(params)}`));
export const getOTCSale = (id) => unwrap(client.get(`/otc-sales/${id}/`));
export const createOTCSale = (payload) => unwrap(client.post("/otc-sales/", payload));
export const getOTCSaleReceipt = (id) => unwrap(client.get(`/otc-sales/${id}/receipt/`));
export const amendOTCSale = (id, payload) => unwrap(client.post(`/otc-sales/${id}/amend/`, payload));

// Store locations (multi-store stock), transfers and stock counts
export const getStoreLocations = (params) => unwrap(client.get(`/store-locations/${qs(params)}`));
export const createStoreLocation = (payload) => unwrap(client.post("/store-locations/", payload));
export const getLocationStock = (id) => unwrap(client.get(`/store-locations/${id}/stock/`));
// NOTE: same URL as getStoreLocations without params; kept as an alias for dropdown callers.
export const getStoreLocationsForDropdown = () => unwrap(client.get("/store-locations/"));
export const setLocationStock = (locationId, payload) => unwrap(client.post(`/store-locations/${locationId}/set-stock/`, payload));
export const getLocationAdjustments = (locationId) => unwrap(client.get(`/store-locations/${locationId}/adjustments/`));
export const getStockReconciliation = () => unwrap(client.get("/store-locations/reconciliation/"));

// Inter-store transfer workflow: create -> approve -> dispatch -> receive
export const getStockTransfers = (params) => unwrap(client.get(`/stock-transfers/${qs(params)}`));
export const getStockTransfer = (id) => unwrap(client.get(`/stock-transfers/${id}/`));
export const createStockTransfer = (payload) => unwrap(client.post("/stock-transfers/", payload));
export const approveStockTransfer = (id) => unwrap(client.post(`/stock-transfers/${id}/approve/`));
export const dispatchStockTransfer = (id, payload) => unwrap(client.post(`/stock-transfers/${id}/dispatch/`, payload));
export const receiveStockTransfer = (id, payload) => unwrap(client.post(`/stock-transfers/${id}/receive/`, payload));
export const getTransferDiscrepancies = () => unwrap(client.get("/stock-transfers/discrepancies/"));

// Physical stock counts: create -> submit -> approve (variances need approval)
export const getStockCounts = (params) => unwrap(client.get(`/stock-counts/${qs(params)}`));
export const createStockCount = (payload) => unwrap(client.post("/stock-counts/", payload));
export const submitStockCount = (id, payload) => unwrap(client.post(`/stock-counts/${id}/submit/`, payload));
export const approveStockCount = (id) => unwrap(client.post(`/stock-counts/${id}/approve/`));
export const getVariancePendingCounts = () => unwrap(client.get("/stock-counts/variance-pending/"));

// ===========================================================================
// BILLING, PAYMENTS & CASHIERING
// ===========================================================================
// Invoices
export const getInvoices = (params) => unwrap(client.get(`/invoices/${qs(params)}`));
export const getInvoice = (id) => unwrap(client.get(`/invoices/${id}/`));
export const getInvoiceSummary = (params) => unwrap(client.get(`/invoices/summary/${qs(params)}`));

// Payments & receipts
export const getPayments = (params) => unwrap(client.get(`/payments/${qs(params)}`));
export const createPayment = (payload) => unwrap(client.post("/payments/", payload));
export const getReceipt = (paymentId) => unwrap(client.get(`/payments/${paymentId}/receipt/`));
// Combined feed of all payment sources (invoice payments + OTC sales)
export const getPaymentsFeed = (params) => unwrap(client.get(`/payments-feed/${qs(params)}`));

// Bulk payments (one payment settling several outstanding invoices)
export const getOutstandingInvoicesForPatient = (patientId) =>
  unwrap(client.get(`/bulk-payments/outstanding-invoices/${qs({ patient: patientId })}`));
export const createBulkPayment = (payload) => unwrap(client.post("/bulk-payments/", payload));
export const getBulkPaymentReceipt = (id) => unwrap(client.get(`/bulk-payments/${id}/receipt/`));
export const getBulkPayments = (params) => unwrap(client.get(`/bulk-payments/${qs(params)}`));
export const amendBulkPayment = (id, payload) => unwrap(client.post(`/bulk-payments/${id}/amend/`, payload));

// Bill adjustments (discounts / waivers) and cancellations
export const getBillAdjustmentPatientSummary = (patientId) =>
  unwrap(client.get(`/bill-adjustments/patient-summary/${qs({ patient: patientId })}`));
export const createBillAdjustment = (payload) => unwrap(client.post("/bill-adjustments/", payload));
export const cancelBillAdjustment = (id) => unwrap(client.post(`/bill-adjustments/${id}/cancel/`));
export const getBillAdjustments = (params) => unwrap(client.get(`/bill-adjustments/${qs(params)}`));

export const getBillCancellations = (params) => unwrap(client.get(`/bill-cancellations/${qs(params)}`));
export const cancelBill = (payload) => unwrap(client.post("/bill-cancellations/", payload));

// Refunds (request -> approve/reject)
export const getRefunds = (params) => unwrap(client.get(`/refunds/${qs(params)}`));
export const getMyRefundRequests = () => unwrap(client.get(`/refunds/${qs({ requested_by: "me" })}`));
export const requestRefund = (payload) => unwrap(client.post("/refunds/", payload));
export const approveRefund = (id) => unwrap(client.post(`/refunds/${id}/approve/`));
export const rejectRefund = (id, payload) => unwrap(client.post(`/refunds/${id}/reject/`, payload));

// Cashier shifts (open -> cash drops -> close -> variance approval)
export const getMyOpenShift = () => unwrap(client.get("/cashier-shifts/my-open-shift/"));
export const openCashierShift = (payload) => unwrap(client.post("/cashier-shifts/", payload));
export const closeCashierShift = (id, payload) => unwrap(client.post(`/cashier-shifts/${id}/close/`, payload));
export const recordCashDrop = (id, payload) => unwrap(client.post(`/cashier-shifts/${id}/record-cash-drop/`, payload));
export const getPendingVarianceShifts = () => unwrap(client.get("/cashier-shifts/pending-variance/"));
export const approveShiftVariance = (id) => unwrap(client.post(`/cashier-shifts/${id}/approve-variance/`));
export const getCashierShifts = (params) => unwrap(client.get(`/cashier-shifts/${qs(params)}`));

// ===========================================================================
// DASHBOARDS, REPORTS & BUSINESS INTELLIGENCE
// ===========================================================================
export const getDashboard = () => unwrap(client.get("/dashboard/"));
export const getMyDashboard = () => unwrap(client.get("/dashboards/me/"));
export const getReports = (type, params) => unwrap(client.get(`/reports/${qs({ type, ...params })}`));
export const getExecutiveDashboard = (params) => unwrap(client.get(`/executive/dashboard/${qs(params)}`));
export const getITSupportDashboard = () => unwrap(client.get("/it-support/dashboard/"));

// Revenue leakage detection
export const getLeakageDashboard = () => unwrap(client.get("/revenue-leakage/dashboard/"));
export const getLeakageRecords = (params) => unwrap(client.get(`/revenue-leakage/${qs(params)}`));
export const resolveLeak = (id) => unwrap(client.post(`/revenue-leakage/${id}/resolve/`));
export const writeOffLeak = (id, payload) => unwrap(client.post(`/revenue-leakage/${id}/write-off/`, payload));
export const scanForLeaksNow = () => unwrap(client.post("/revenue-leakage/scan-now/"));

// Automated business insights
export const getActiveInsights = () => unwrap(client.get("/business-insights/active/"));
export const generateInsightsNow = () => unwrap(client.post("/business-insights/generate-now/"));
export const acknowledgeInsight = (id) => unwrap(client.post(`/business-insights/${id}/acknowledge/`));

// ===========================================================================
// INPATIENT / WARDS
// ===========================================================================
// Wards & beds
export const getWards = (params) => unwrap(client.get(`/wards/${qs(params)}`));
export const getWardOccupancy = () => unwrap(client.get("/wards/occupancy/"));
export const createWard = (payload) => unwrap(client.post("/wards/", payload));
export const updateWard = (id, payload) => unwrap(client.patch(`/wards/${id}/`, payload));
export const deleteWard = (id) => unwrap(client.delete(`/wards/${id}/`));
export const getWardBeds = (id) => unwrap(client.get(`/wards/${id}/beds/`));

export const getBeds = (params) => unwrap(client.get(`/beds/${qs(params)}`));
export const getAvailableBeds = (wardId) => unwrap(client.get(`/beds/available/${qs({ ward: wardId })}`));
export const createBed = (payload) => unwrap(client.post("/beds/", payload));
export const updateBed = (id, payload) => unwrap(client.patch(`/beds/${id}/`, payload));
export const bulkCreateBeds = (payload) => unwrap(client.post("/beds/bulk-create/", payload));

// Admissions
export const getAdmissions = (params) => unwrap(client.get(`/admissions/${qs(params)}`));
export const getActiveAdmissions = () => unwrap(client.get("/admissions/active/"));
export const getAdmission = (id) => unwrap(client.get(`/admissions/${id}/`));
export const admitPatient = (payload) => unwrap(client.post("/admissions/", payload));
export const dischargePatient = (id, payload) => unwrap(client.post(`/admissions/${id}/discharge/`, payload));
export const transferBed = (id, payload) => unwrap(client.post(`/admissions/${id}/transfer-bed/`, payload));
export const getAdmissionBilling = (id) => unwrap(client.get(`/admissions/${id}/billing/`));
export const getBedTransfers = (params) => unwrap(client.get(`/bed-transfers/${qs(params)}`));

// Diagnoses on an admission
export const addAdmissionDiagnosis = (id, payload) => unwrap(client.post(`/admissions/${id}/add-diagnosis/`, payload));
export const removeAdmissionDiagnosis = (id, diagnosisId) => unwrap(client.delete(`/admissions/${id}/diagnoses/${diagnosisId}/`));

// Clinical care during admission
export const getWardRounds = (params) => unwrap(client.get(`/ward-rounds/${qs(params)}`));
export const createWardRound = (payload) => unwrap(client.post("/ward-rounds/", payload));

export const getNursingNotes = (params) => unwrap(client.get(`/nursing-notes/${qs(params)}`));
export const createNursingNote = (payload) => unwrap(client.post("/nursing-notes/", payload));

export const getInpatientVitals = (params) => unwrap(client.get(`/inpatient-vitals/${qs(params)}`));
export const saveInpatientVitals = (payload) => unwrap(client.post("/inpatient-vitals/", payload));

// Inpatient medication orders & administration (MAR)
export const getMedicationOrders = (params) => unwrap(client.get(`/medication-orders/${qs(params)}`));
export const createMedicationOrder = (payload) => unwrap(client.post("/medication-orders/", payload));
export const updateMedicationOrder = (id, payload) => unwrap(client.patch(`/medication-orders/${id}/`, payload));
export const discontinueMedicationOrder = (id) => unwrap(client.post(`/medication-orders/${id}/discontinue/`));
// All active orders in one call (page_size 200) — used by the nurse MAR board.
// Passes axios `params` directly (not qs()), so booleans are serialised by axios.
export const getAllActiveMedicationOrders = () =>
  unwrap(client.get("/medication-orders/", { params: { is_active: true, page_size: 200 } }));

export const getMedicationAdministrations = (params) => unwrap(client.get(`/medication-administrations/${qs(params)}`));
export const recordMedicationAdministration = (payload) => unwrap(client.post("/medication-administrations/", payload));

// Daily bed charges
export const getBedCharges = (params) => unwrap(client.get(`/bed-charges/${qs(params)}`));
export const generateTodaysBedCharges = () => unwrap(client.post("/bed-charges/generate-today/"));

// Ordering services against an admission
export const orderLabForAdmission = (admissionId, payload) => unwrap(client.post(`/admissions/${admissionId}/order-lab/`, payload));
export const orderRadiologyForAdmission = (admissionId, payload) => unwrap(client.post(`/admissions/${admissionId}/order-radiology/`, payload));
export const orderProcedureForAdmission = (admissionId, payload) => unwrap(client.post(`/admissions/${admissionId}/order-procedure/`, payload));

// Inpatient procedure catalog
export const getProcedureCatalog = (params) => unwrap(client.get(`/procedure-catalog/${qs(params)}`));
export const getInpatientProcedures = (params) => unwrap(client.get(`/inpatient-procedures/${qs(params)}`));
export const completeProcedure = (id) => unwrap(client.post(`/inpatient-procedures/${id}/complete/`));
export const searchProcedures = (query) => unwrap(client.get(`/procedure-catalog/autocomplete/${qs({ q: query })}`));
export const quickAddProcedure = (payload) => unwrap(client.post("/procedure-catalog/quick-add/", payload));

// ===========================================================================
// MATERNAL & CHILD HEALTH (MCH)
// ===========================================================================
// Antenatal care
export const getAntenatalProfiles = (params) => unwrap(client.get(`/antenatal-profiles/${qs(params)}`));
export const getAntenatalProfile = (id) => unwrap(client.get(`/antenatal-profiles/${id}/`));
export const registerAntenatal = (payload) => unwrap(client.post("/antenatal-profiles/", payload));
export const recordDelivery = (profileId, payload) => unwrap(client.post(`/antenatal-profiles/${profileId}/record-delivery/`, payload));
export const getAntenatalProfileBilling = (id) => unwrap(client.get(`/antenatal-profiles/${id}/billing/`));
export const addAntenatalCharge = (id, payload) => unwrap(client.post(`/antenatal-profiles/${id}/add-charge/`, payload));

export const getANCVisits = (params) => unwrap(client.get(`/anc-visits/${qs(params)}`));
export const createANCVisit = (payload) => unwrap(client.post("/anc-visits/", payload));

// Delivery & postnatal
export const getDeliveryRecords = (params) => unwrap(client.get(`/delivery-records/${qs(params)}`));
export const addDeliveryCharge = (deliveryId, payload) => unwrap(client.post(`/delivery-records/${deliveryId}/add-charge/`, payload));

export const getPostnatalVisits = (params) => unwrap(client.get(`/postnatal-visits/${qs(params)}`));
export const createPostnatalVisit = (payload) => unwrap(client.post("/postnatal-visits/", payload));

// Child welfare, immunisation & growth monitoring
export const getChildren = (params) => unwrap(client.get(`/children/${qs(params)}`));
export const getChild = (id) => unwrap(client.get(`/children/${id}/`));
export const registerChild = (payload) => unwrap(client.post("/children/", payload));
export const updateChild = (id, payload) => unwrap(client.patch(`/children/${id}/`, payload));

export const getVaccineCatalog = (params) => unwrap(client.get(`/vaccine-catalog/${qs(params)}`));
export const getChildImmunizations = (params) => unwrap(client.get(`/child-immunizations/${qs(params)}`));
export const administerImmunization = (id, payload) => unwrap(client.post(`/child-immunizations/${id}/administer/`, payload));
export const getDueImmunizations = () => unwrap(client.get("/child-immunizations/due/"));

export const getGrowthRecords = (params) => unwrap(client.get(`/growth-monitoring/${qs(params)}`));
export const createGrowthRecord = (payload) => unwrap(client.post("/growth-monitoring/", payload));

// ===========================================================================
// EMERGENCY DEPARTMENT
// ===========================================================================
// Emergency bays
export const getEmergencyBays = (params) => unwrap(client.get(`/emergency-bays/${qs(params)}`));
export const getAvailableEmergencyBays = () => unwrap(client.get("/emergency-bays/available/"));
export const getEmergencyBayOverview = () => unwrap(client.get("/emergency-bays/overview/"));
export const createEmergencyBay = (payload) => unwrap(client.post("/emergency-bays/", payload));
export const updateEmergencyBay = (id, payload) => unwrap(client.patch(`/emergency-bays/${id}/`, payload));
export const deleteEmergencyBay = (id) => unwrap(client.delete(`/emergency-bays/${id}/`));
export const setEmergencyBayStatus = (id, status) => unwrap(client.post(`/emergency-bays/${id}/set-status/`, { status }));

// Emergency visits & disposition (discharge home / admit / LAMA / deceased)
export const getEmergencyVisits = (params) => unwrap(client.get(`/emergency-visits/${qs(params)}`));
export const getActiveEmergencyVisits = () => unwrap(client.get("/emergency-visits/active/"));
export const getEmergencyVisit = (id) => unwrap(client.get(`/emergency-visits/${id}/`));
export const registerEmergencyVisit = (payload) => unwrap(client.post("/emergency-visits/", payload));
export const getEmergencyBilling = (id) => unwrap(client.get(`/emergency-visits/${id}/billing/`));
export const addEmergencyCharge = (id, payload) => unwrap(client.post(`/emergency-visits/${id}/add-charge/`, payload));
export const orderEmergencyProcedure = (id, payload) => unwrap(client.post(`/emergency-visits/${id}/order-procedure/`, payload));
export const dischargeHome = (id, payload) => unwrap(client.post(`/emergency-visits/${id}/discharge-home/`, payload));
export const transferToAdmission = (id, payload) => unwrap(client.post(`/emergency-visits/${id}/transfer-to-admission/`, payload));
export const emergencyLama = (id, payload) => unwrap(client.post(`/emergency-visits/${id}/lama/`, payload)); // Left Against Medical Advice
export const emergencyDeceased = (id, payload) => unwrap(client.post(`/emergency-visits/${id}/deceased/`, payload));

// Diagnoses on an emergency visit
export const addEmergencyDiagnosis = (id, payload) => unwrap(client.post(`/emergency-visits/${id}/add-diagnosis/`, payload));
export const removeEmergencyDiagnosis = (id, diagnosisId) => unwrap(client.delete(`/emergency-visits/${id}/diagnoses/${diagnosisId}/`));

// Triage & notes
export const getTriageVitals = (params) => unwrap(client.get(`/triage-vitals/${qs(params)}`));
export const saveTriageVitals = (payload) => unwrap(client.post("/triage-vitals/", payload));

export const getEmergencyNotes = (params) => unwrap(client.get(`/emergency-notes/${qs(params)}`));
export const createEmergencyNote = (payload) => unwrap(client.post("/emergency-notes/", payload));

// Emergency procedures
export const getEmergencyProcedureCatalog = (params) => unwrap(client.get(`/emergency-procedure-catalog/${qs(params)}`));
export const completeEmergencyProcedure = (id) => unwrap(client.post(`/emergency-procedures/${id}/complete/`));
export const searchEmergencyProcedures = (query) =>
  unwrap(client.get(`/emergency-procedure-catalog/autocomplete/${qs({ q: query })}`));
export const quickAddEmergencyProcedure = (payload) =>
  unwrap(client.post("/emergency-procedure-catalog/quick-add/", payload));

// Emergency medication orders & administration
export const getEmergencyMedicationOrders = (params) => unwrap(client.get(`/emergency-medication-orders/${qs(params)}`));
export const createEmergencyMedicationOrder = (payload) => unwrap(client.post("/emergency-medication-orders/", payload));
export const updateEmergencyMedicationOrder = (id, payload) =>
  unwrap(client.patch(`/emergency-medication-orders/${id}/`, payload));
export const recordEmergencyMedicationAdministration = (payload) => unwrap(client.post("/emergency-medication-administrations/", payload));
// Same pattern as getAllActiveMedicationOrders, for the emergency MAR board
export const getAllActiveEmergencyMedicationOrders = () =>
  unwrap(client.get("/emergency-medication-orders/", { params: { is_active: true, page_size: 200 } }));

// Emergency lab orders
export const orderEmergencyLab = (id, payload) => unwrap(client.post(`/emergency-visits/${id}/order-lab/`, payload));
export const getEmergencyLabOrders = (params) => unwrap(client.get(`/emergency-lab-orders/${qs(params)}`));
export const getPendingEmergencyLabOrders = () => unwrap(client.get("/emergency-lab-orders/pending/"));
export const collectEmergencyLabOrder = (id) => unwrap(client.post(`/emergency-lab-orders/${id}/collect/`));
export const cancelEmergencyLabOrder = (id) => unwrap(client.post(`/emergency-lab-orders/${id}/cancel/`));
// Multipart: result may include an attached file
export const enterEmergencyLabResult = (id, payload) => {
  const form = toFormData(payload);
  return unwrap(client.post(`/emergency-lab-orders/${id}/enter-result/`, form, { headers: { "Content-Type": "multipart/form-data" } }));
};

// ===========================================================================
// INSURANCE / SHA
// ===========================================================================
export const getInsurers = (params) => unwrap(client.get(`/insurers/${qs(params)}`));
export const createInsurer = (payload) => unwrap(client.post("/insurers/", payload));
export const updateInsurer = (id, payload) => unwrap(client.patch(`/insurers/${id}/`, payload));

export const getInsurancePolicies = (params) => unwrap(client.get(`/insurance-policies/${qs(params)}`));
export const createInsurancePolicy = (payload) => unwrap(client.post("/insurance-policies/", payload));
export const verifyEligibility = (policyId) => unwrap(client.post(`/insurance-policies/${policyId}/verify-eligibility/`));
// NOTE: duplicate of verifyEligibility (identical request); kept for existing callers.
export const verifyPolicyEligibility = (policyId) => unwrap(client.post(`/insurance-policies/${policyId}/verify-eligibility/`));
export const getEligibilityHistory = (policyId) => unwrap(client.get(`/insurance-policies/${policyId}/eligibility-history/`));

// Claim lifecycle: create -> submit -> apply insurer response -> settle (or cancel)
export const getInsuranceClaims = (params) => unwrap(client.get(`/insurance-claims/${qs(params)}`));
export const getInsuranceClaim = (id) => unwrap(client.get(`/insurance-claims/${id}/`));
export const createInsuranceClaim = (payload) => unwrap(client.post("/insurance-claims/", payload));
export const submitInsuranceClaim = (id) => unwrap(client.post(`/insurance-claims/${id}/submit/`));
export const applyClaimResponse = (id, payload) => unwrap(client.post(`/insurance-claims/${id}/apply-response/`, payload));
export const settleInsuranceClaim = (id) => unwrap(client.post(`/insurance-claims/${id}/settle/`));
export const cancelInsuranceClaim = (id) => unwrap(client.post(`/insurance-claims/${id}/cancel/`));
// NOTE: intentionally NOT wrapped in unwrap(): returns the raw axios response
// (blob) so the caller can read headers / trigger a file download.
export const exportInsuranceClaims = (params, format) =>
  client.get(`/insurance-claims/export/${qs({ ...params, format })}`, { responseType: "blob" });

// ===========================================================================
// eTIMS / KRA FISCALIZATION
// ===========================================================================
export const getFiscalizationConfig = () => unwrap(client.get("/fiscalization-config/"));
export const createFiscalizationConfig = (payload) => unwrap(client.post("/fiscalization-config/", payload));
export const updateFiscalizationConfig = (id, payload) => unwrap(client.patch(`/fiscalization-config/${id}/`, payload));

export const getFiscalizedReceipts = (params) => unwrap(client.get(`/fiscalized-receipts/${qs(params)}`));
export const getFailedFiscalizations = () => unwrap(client.get("/fiscalized-receipts/failed/"));
export const retryFiscalization = (id) => unwrap(client.post(`/fiscalized-receipts/${id}/retry/`));

// ===========================================================================
// ASSET MANAGEMENT
// ===========================================================================
export const getAssetCategories = (params) => unwrap(client.get(`/asset-categories/${qs(params)}`));
export const createAssetCategory = (payload) => unwrap(client.post("/asset-categories/", payload));

export const getAssets = (params) => unwrap(client.get(`/assets/${qs(params)}`));
export const getAsset = (id) => unwrap(client.get(`/assets/${id}/`));
export const createAsset = (payload) => unwrap(client.post("/assets/", payload));
export const updateAsset = (id, payload) => unwrap(client.patch(`/assets/${id}/`, payload));
export const getAssetSummary = () => unwrap(client.get("/assets/summary/"));
export const transferAsset = (id, payload) => unwrap(client.post(`/assets/${id}/transfer/`, payload));
export const disposeAsset = (id, payload) => unwrap(client.post(`/assets/${id}/dispose/`, payload));
export const getWarrantyExpiring = () => unwrap(client.get("/assets/warranty-expiring/"));

export const getAssetMaintenanceRecords = (params) => unwrap(client.get(`/asset-maintenance/${qs(params)}`));
export const createAssetMaintenance = (payload) => unwrap(client.post("/asset-maintenance/", payload));
export const completeAssetMaintenance = (id) => unwrap(client.post(`/asset-maintenance/${id}/complete/`));

export const getAssetTransfers = (params) => unwrap(client.get(`/asset-transfers/${qs(params)}`));
export const getAssetDisposals = (params) => unwrap(client.get(`/asset-disposals/${qs(params)}`));

// ===========================================================================
// PROCUREMENT
// Flow: Requisition -> (HOD approval) -> Purchase Order -> Goods Receipt
//       -> Supplier Invoice -> Supplier Payment
// ===========================================================================
// Purchase requisitions
export const getRequisitions = (params) => unwrap(client.get(`/purchase-requisitions/${qs(params)}`));
export const getPendingRequisitions = () => unwrap(client.get("/purchase-requisitions/pending-approval/"));
export const createRequisition = (payload) => unwrap(client.post("/purchase-requisitions/", payload));
export const approveRequisition = (id) => unwrap(client.post(`/purchase-requisitions/${id}/approve/`));
export const rejectRequisition = (id, payload) => unwrap(client.post(`/purchase-requisitions/${id}/reject/`, payload));
// Head-of-Department approval stage
export const getAmIHod = () => unwrap(client.get("/purchase-requisitions/am-i-hod/"));
export const getPendingMyApprovalRequisitions = () => unwrap(client.get("/purchase-requisitions/pending-my-approval/"));
export const getApprovedForProcurement = () => unwrap(client.get("/purchase-requisitions/approved-for-procurement/"));
export const hodApproveRequisition = (id) => unwrap(client.post(`/purchase-requisitions/${id}/hod-approve/`));
export const hodRejectRequisition = (id, payload) => unwrap(client.post(`/purchase-requisitions/${id}/hod-reject/`, payload));

// Purchase orders
export const getPurchaseOrders = (params) => unwrap(client.get(`/purchase-orders/${qs(params)}`));
export const getOpenPurchaseOrders = () => unwrap(client.get("/purchase-orders/open/"));
export const getPurchaseOrder = (id) => unwrap(client.get(`/purchase-orders/${id}/`));
export const createPurchaseOrder = (payload) => unwrap(client.post("/purchase-orders/", payload));
export const cancelPurchaseOrder = (id) => unwrap(client.post(`/purchase-orders/${id}/cancel/`));

// Goods receipts, supplier invoices & payments
export const getGoodsReceipts = (params) => unwrap(client.get(`/goods-receipts/${qs(params)}`));
export const createGoodsReceipt = (payload) => unwrap(client.post("/goods-receipts/", payload));

export const getSupplierInvoices = (params) => unwrap(client.get(`/supplier-invoices/${qs(params)}`));
export const getOutstandingSupplierInvoices = () => unwrap(client.get("/supplier-invoices/outstanding/"));
export const createSupplierInvoice = (payload) => unwrap(client.post("/supplier-invoices/", payload));

export const getSupplierPayments = (params) => unwrap(client.get(`/supplier-payments/${qs(params)}`));
export const createSupplierPayment = (payload) => unwrap(client.post("/supplier-payments/", payload));

// ===========================================================================
// HUMAN RESOURCES
// ===========================================================================
// Employees
export const getEmployees = (params) => unwrap(client.get(`/employees/${qs(params)}`));
export const getActiveEmployees = () => unwrap(client.get("/employees/active/"));
export const getEmployee = (id) => unwrap(client.get(`/employees/${id}/`));
export const createEmployee = (payload) => unwrap(client.post("/employees/", payload));
export const updateEmployee = (id, payload) => unwrap(client.patch(`/employees/${id}/`, payload));
export const terminateEmployee = (id, payload) => unwrap(client.post(`/employees/${id}/terminate/`, payload));
export const getMyEmployeeProfile = () => unwrap(client.get("/employees/me/"));

// Leave
export const getLeaveTypes = (params) => unwrap(client.get(`/leave-types/${qs(params)}`));
export const createLeaveType = (payload) => unwrap(client.post("/leave-types/", payload));

export const getLeaveRequests = (params) => unwrap(client.get(`/leave-requests/${qs(params)}`));
export const getPendingLeaveRequests = () => unwrap(client.get("/leave-requests/pending/"));
export const createLeaveRequest = (payload) => unwrap(client.post("/leave-requests/", payload));
export const approveLeaveRequest = (id) => unwrap(client.post(`/leave-requests/${id}/approve/`));
export const rejectLeaveRequest = (id, payload) => unwrap(client.post(`/leave-requests/${id}/reject/`, payload));

// Attendance
export const getAttendance = (params) => unwrap(client.get(`/attendance/${qs(params)}`));
export const getTodaysAttendance = () => unwrap(client.get("/attendance/today/"));
export const recordAttendance = (payload) => unwrap(client.post("/attendance/", payload));

// Payroll: generate -> process -> mark paid
export const getPayrollRuns = (params) => unwrap(client.get(`/payroll-runs/${qs(params)}`));
export const getPayrollRun = (id) => unwrap(client.get(`/payroll-runs/${id}/`));
export const generatePayrollRun = (payload) => unwrap(client.post("/payroll-runs/", payload));
export const processPayrollRun = (id) => unwrap(client.post(`/payroll-runs/${id}/process/`));
export const markPayrollRunPaid = (id) => unwrap(client.post(`/payroll-runs/${id}/mark-paid/`));
export const updatePayslip = (id, payload) => unwrap(client.patch(`/payslips/${id}/`, payload));

// Performance & discipline
export const getPerformanceReviews = (params) => unwrap(client.get(`/performance-reviews/${qs(params)}`));
export const createPerformanceReview = (payload) => unwrap(client.post("/performance-reviews/", payload));

export const getDisciplinaryRecords = (params) => unwrap(client.get(`/disciplinary-records/${qs(params)}`));
export const createDisciplinaryRecord = (payload) => unwrap(client.post("/disciplinary-records/", payload));

// ===========================================================================
// AMBULANCE
// ===========================================================================
// Fleet
export const getAmbulances = (params) => unwrap(client.get(`/ambulances/${qs(params)}`));
export const getAvailableAmbulances = () => unwrap(client.get("/ambulances/available/"));
export const createAmbulance = (payload) => unwrap(client.post("/ambulances/", payload));
export const updateAmbulance = (id, payload) => unwrap(client.patch(`/ambulances/${id}/`, payload));

export const getAmbulanceCrew = (params) => unwrap(client.get(`/ambulance-crew/${qs(params)}`));
export const assignCrewMember = (payload) => unwrap(client.post("/ambulance-crew/", payload));

// Dispatch lifecycle: request -> assign ambulance/crew -> patient onboard -> complete
export const getDispatches = (params) => unwrap(client.get(`/ambulance-dispatches/${qs(params)}`));
export const getActiveDispatches = () => unwrap(client.get("/ambulance-dispatches/active/"));
export const getDispatch = (id) => unwrap(client.get(`/ambulance-dispatches/${id}/`));
export const requestDispatch = (payload) => unwrap(client.post("/ambulance-dispatches/", payload));
export const assignAmbulanceToDispatch = (id, payload) => unwrap(client.post(`/ambulance-dispatches/${id}/assign-ambulance/`, payload));
export const assignCrewToDispatch = (id, payload) => unwrap(client.post(`/ambulance-dispatches/${id}/assign-crew/`, payload));
export const markPatientOnboard = (id) => unwrap(client.post(`/ambulance-dispatches/${id}/mark-patient-onboard/`));
export const completeDispatch = (id, payload) => unwrap(client.post(`/ambulance-dispatches/${id}/complete/`, payload));
export const cancelDispatch = (id) => unwrap(client.post(`/ambulance-dispatches/${id}/cancel/`));

export const getAmbulanceMaintenanceLogs = (params) => unwrap(client.get(`/ambulance-maintenance/${qs(params)}`));
export const createAmbulanceMaintenanceLog = (payload) => unwrap(client.post("/ambulance-maintenance/", payload));

// ===========================================================================
// MORTUARY
// ===========================================================================
export const getMortuaryUnits = (params) => unwrap(client.get(`/mortuary-units/${qs(params)}`));
export const getAvailableMortuaryUnits = () => unwrap(client.get("/mortuary-units/available/"));

export const getMortuaryServiceCatalog = (params) => unwrap(client.get(`/mortuary-service-catalog/${qs(params)}`));

// A "case" is a mortuary admission
export const getMortuaryCases = (params) => unwrap(client.get(`/mortuary-admissions/${qs(params)}`));
export const getInStorageCases = () => unwrap(client.get("/mortuary-admissions/in-storage/"));
export const getMortuaryCase = (id) => unwrap(client.get(`/mortuary-admissions/${id}/`));
export const registerMortuaryCase = (payload) => unwrap(client.post("/mortuary-admissions/", payload));
export const getMortuaryBilling = (id) => unwrap(client.get(`/mortuary-admissions/${id}/billing/`));
export const addMortuaryCharge = (id, payload) => unwrap(client.post(`/mortuary-admissions/${id}/add-charge/`, payload));
export const orderMortuaryService = (id, payload) => unwrap(client.post(`/mortuary-admissions/${id}/order-service/`, payload));
export const releaseBody = (id, payload) => unwrap(client.post(`/mortuary-admissions/${id}/release/`, payload));

// ===========================================================================
// THEATRE MANAGEMENT
// ===========================================================================
// Theatres & procedure catalog
export const getOperatingTheatres = (params) => unwrap(client.get(`/operating-theatres/${qs(params)}`));
export const getAvailableTheatres = () => unwrap(client.get("/operating-theatres/available/"));
export const createOperatingTheatre = (payload) => unwrap(client.post("/operating-theatres/", payload));

export const getSurgicalProcedureCatalog = (params) => unwrap(client.get(`/surgical-procedure-catalog/${qs(params)}`));
export const createSurgicalProcedure = (payload) => unwrap(client.post("/surgical-procedure-catalog/", payload));

// Bookings: book -> start surgery (creates a Surgery record)
export const getSurgeryBookings = (params) => unwrap(client.get(`/surgery-bookings/${qs(params)}`));
export const getUpcomingBookings = () => unwrap(client.get("/surgery-bookings/upcoming/"));
export const getSurgeryBooking = (id) => unwrap(client.get(`/surgery-bookings/${id}/`));
export const createSurgeryBooking = (payload) => unwrap(client.post("/surgery-bookings/", payload));
export const cancelSurgeryBooking = (id, payload) => unwrap(client.post(`/surgery-bookings/${id}/cancel/`, payload));
export const startSurgery = (bookingId, payload) => unwrap(client.post(`/surgery-bookings/${bookingId}/start-surgery/`, payload));

// Surgery in progress: incision -> team/consumables/notes -> closure -> complete
export const getSurgeries = (params) => unwrap(client.get(`/surgeries/${qs(params)}`));
export const getInProgressSurgeries = () => unwrap(client.get("/surgeries/in-progress/"));
export const getSurgery = (id) => unwrap(client.get(`/surgeries/${id}/`));
export const markIncision = (id) => unwrap(client.post(`/surgeries/${id}/mark-incision/`));
export const markClosure = (id) => unwrap(client.post(`/surgeries/${id}/mark-closure/`));
export const assignSurgicalTeamMember = (id, payload) => unwrap(client.post(`/surgeries/${id}/assign-team/`, payload));
export const recordConsumable = (id, payload) => unwrap(client.post(`/surgeries/${id}/record-consumable/`, payload));
export const addPostOpNote = (id, payload) => unwrap(client.post(`/surgeries/${id}/add-post-op-note/`, payload));
export const completeSurgery = (id, payload) => unwrap(client.post(`/surgeries/${id}/complete/`, payload));

// ===========================================================================
// FINANCE & ACCOUNTING
// ===========================================================================
// Chart of accounts & fiscal periods
export const getAccounts = (params) => unwrap(client.get(`/accounts/${qs(params)}`));
export const createAccount = (payload) => unwrap(client.post("/accounts/", payload));

export const getFiscalPeriods = (params) => unwrap(client.get(`/fiscal-periods/${qs(params)}`));
export const createFiscalPeriod = (payload) => unwrap(client.post("/fiscal-periods/", payload));
export const closeFiscalPeriod = (id) => unwrap(client.post(`/fiscal-periods/${id}/close/`));

// Journal entries: create (draft) -> post, or void
export const getJournalEntries = (params) => unwrap(client.get(`/journal-entries/${qs(params)}`));
export const getJournalEntry = (id) => unwrap(client.get(`/journal-entries/${id}/`));
export const createJournalEntry = (payload) => unwrap(client.post("/journal-entries/", payload));
export const postJournalEntry = (id) => unwrap(client.post(`/journal-entries/${id}/post/`));
export const voidJournalEntry = (id) => unwrap(client.post(`/journal-entries/${id}/void/`));

// Expenses: create -> approve/reject -> mark paid
export const getExpenseCategories = (params) => unwrap(client.get(`/expense-categories/${qs(params)}`));
export const createExpenseCategory = (payload) => unwrap(client.post("/expense-categories/", payload));

export const getExpenses = (params) => unwrap(client.get(`/expenses/${qs(params)}`));
export const getPendingExpenses = () => unwrap(client.get("/expenses/pending-approval/"));
export const createExpense = (payload) => unwrap(client.post("/expenses/", payload));
export const approveExpense = (id) => unwrap(client.post(`/expenses/${id}/approve/`));
export const rejectExpense = (id, payload) => unwrap(client.post(`/expenses/${id}/reject/`, payload));
export const markExpensePaid = (id) => unwrap(client.post(`/expenses/${id}/mark-paid/`));

// Budgets & summary
export const getBudgets = (params) => unwrap(client.get(`/budgets/${qs(params)}`));
export const createBudget = (payload) => unwrap(client.post("/budgets/", payload));
export const getMyDepartmentBudgets = () => unwrap(client.get("/budgets/my-department/"));

export const getFinancialSummary = (params) => unwrap(client.get(`/finance/summary/${qs(params)}`));

// ===========================================================================
// BLOOD BANK
// ===========================================================================
// Donors & donations
export const getBloodDonors = (params) => unwrap(client.get(`/blood-donors/${qs(params)}`));
export const getEligibleDonors = () => unwrap(client.get("/blood-donors/eligible/"));
export const createBloodDonor = (payload) => unwrap(client.post("/blood-donors/", payload));

export const getBloodDonations = (params) => unwrap(client.get(`/blood-donations/${qs(params)}`));
export const createBloodDonation = (payload) => unwrap(client.post("/blood-donations/", payload));

// Inventory (units): screen before they become issuable
export const getBloodUnits = (params) => unwrap(client.get(`/blood-units/${qs(params)}`));
export const getBloodInventory = () => unwrap(client.get("/blood-units/inventory/"));
export const getExpiringSoonUnits = () => unwrap(client.get("/blood-units/expiring-soon/"));
export const screenBloodUnit = (id, payload) => unwrap(client.post(`/blood-units/${id}/screen/`, payload));
export const discardBloodUnit = (id) => unwrap(client.post(`/blood-units/${id}/discard/`));

// Requests from wards: request -> find compatible units -> issue
export const getBloodRequests = (params) => unwrap(client.get(`/blood-requests/${qs(params)}`));
export const getPendingBloodRequests = () => unwrap(client.get("/blood-requests/pending/"));
export const getBloodRequest = (id) => unwrap(client.get(`/blood-requests/${id}/`));
export const createBloodRequest = (payload) => unwrap(client.post("/blood-requests/", payload));
export const getCompatibleUnits = (id) => unwrap(client.get(`/blood-requests/${id}/compatible-units/`));
export const issueBloodUnit = (id, payload) => unwrap(client.post(`/blood-requests/${id}/issue-unit/`, payload));
export const cancelBloodRequest = (id) => unwrap(client.post(`/blood-requests/${id}/cancel/`));

// ===========================================================================
// DENTAL
// ===========================================================================
export const getDentalProcedureCatalog = (params) => unwrap(client.get(`/dental-procedure-catalog/${qs(params)}`));

export const getDentalVisits = (params) => unwrap(client.get(`/dental-visits/${qs(params)}`));
export const getDentalVisit = (id) => unwrap(client.get(`/dental-visits/${id}/`));
export const registerDentalVisit = (payload) => unwrap(client.post("/dental-visits/", payload));
export const recordTooth = (visitId, payload) => unwrap(client.post(`/dental-visits/${visitId}/record-tooth/`, payload));
export const addTreatmentPlanItem = (visitId, payload) => unwrap(client.post(`/dental-visits/${visitId}/add-treatment-plan/`, payload));

// Treatment-plan items: plan -> perform (or cancel)
export const performDentalProcedure = (planId, payload) => unwrap(client.post(`/dental-treatment-plans/${planId}/perform/`, payload));
export const cancelTreatmentPlanItem = (planId) => unwrap(client.post(`/dental-treatment-plans/${planId}/cancel/`));

// ===========================================================================
// EYE CLINIC
// ===========================================================================
export const getEyeProcedureCatalog = (params) => unwrap(client.get(`/eye-procedure-catalog/${qs(params)}`));

export const getEyeVisits = (params) => unwrap(client.get(`/eye-visits/${qs(params)}`));
export const getEyeVisit = (id) => unwrap(client.get(`/eye-visits/${id}/`));
export const registerEyeVisit = (payload) => unwrap(client.post("/eye-visits/", payload));
export const saveEyeExamination = (visitId, payload) => unwrap(client.post(`/eye-visits/${visitId}/save-examination/`, payload));
export const prescribeSpectacles = (visitId, payload) => unwrap(client.post(`/eye-visits/${visitId}/prescribe-spectacles/`, payload));
export const addEyeTreatmentPlanItem = (visitId, payload) => unwrap(client.post(`/eye-visits/${visitId}/add-treatment-plan/`, payload));

export const performEyeProcedure = (planId, payload) => unwrap(client.post(`/eye-treatment-plans/${planId}/perform/`, payload));
export const cancelEyeTreatmentPlanItem = (planId) => unwrap(client.post(`/eye-treatment-plans/${planId}/cancel/`));

// ===========================================================================
// DIALYSIS
// ===========================================================================
export const getDialysisMachines = (params) => unwrap(client.get(`/dialysis-machines/${qs(params)}`));
export const getAvailableDialysisMachines = () => unwrap(client.get("/dialysis-machines/available/"));

// A dialysis "patient" is the dialysis profile (`profileId`) of a registered patient
export const getDialysisPatients = (params) => unwrap(client.get(`/dialysis-patients/${qs(params)}`));
export const getActiveDialysisPatients = () => unwrap(client.get("/dialysis-patients/active/"));
export const getDialysisPatient = (id) => unwrap(client.get(`/dialysis-patients/${id}/`));
export const registerDialysisPatient = (payload) => unwrap(client.post("/dialysis-patients/", payload));
export const scheduleDialysisSession = (profileId, payload) => unwrap(client.post(`/dialysis-patients/${profileId}/schedule-session/`, payload));
export const addAccessCheck = (profileId, payload) => unwrap(client.post(`/dialysis-patients/${profileId}/add-access-check/`, payload));

// Sessions: schedule -> start -> complete (or mark missed)
export const getDialysisSessions = (params) => unwrap(client.get(`/dialysis-sessions/${qs(params)}`));
export const getTodaysDialysisSessions = () => unwrap(client.get("/dialysis-sessions/today/"));
export const getDialysisSession = (id) => unwrap(client.get(`/dialysis-sessions/${id}/`));
export const startDialysisSession = (id, payload) => unwrap(client.post(`/dialysis-sessions/${id}/start/`, payload));
export const completeDialysisSession = (id, payload) => unwrap(client.post(`/dialysis-sessions/${id}/complete/`, payload));
export const markSessionMissed = (id) => unwrap(client.post(`/dialysis-sessions/${id}/mark-missed/`));

// ===========================================================================
// ICU / HDU
// ===========================================================================
export const getICUBeds = (params) => unwrap(client.get(`/icu-beds/${qs(params)}`));
export const getAvailableICUBeds = () => unwrap(client.get("/icu-beds/available/"));

export const getICUProcedureCatalog = (params) => unwrap(client.get(`/icu-procedure-catalog/${qs(params)}`));

export const getICUAdmissions = (params) => unwrap(client.get(`/icu-admissions/${qs(params)}`));
export const getActiveICUAdmissions = () => unwrap(client.get("/icu-admissions/active/"));
export const getICUAdmission = (id) => unwrap(client.get(`/icu-admissions/${id}/`));
export const admitToICU = (payload) => unwrap(client.post("/icu-admissions/", payload));
export const dischargeFromICU = (id, payload) => unwrap(client.post(`/icu-admissions/${id}/discharge/`, payload));
export const recordICUVitals = (id, payload) => unwrap(client.post(`/icu-admissions/${id}/record-vitals/`, payload));
export const recordVentilatorSettings = (id, payload) => unwrap(client.post(`/icu-admissions/${id}/record-ventilator-settings/`, payload));
export const orderICUProcedure = (id, payload) => unwrap(client.post(`/icu-admissions/${id}/order-procedure/`, payload));
export const getICUBilling = (id) => unwrap(client.get(`/icu-admissions/${id}/billing/`));

// ===========================================================================
// MEDICAL RECORDS
// ===========================================================================
export const getMedRecordsStats = () => unwrap(client.get("/medrecords/stats/"));

// Physical patient-file tracking (checkout / return)
export const getPatientFiles = (params) => unwrap(client.get(`/patient-files/${qs(params)}`));
export const createPatientFile = (payload) => unwrap(client.post("/patient-files/", payload));
export const checkoutPatientFile = (id, payload) => unwrap(client.post(`/patient-files/${id}/checkout/`, payload));
export const returnPatientFile = (id, payload) => unwrap(client.post(`/patient-files/${id}/return-file/`, payload));
export const getOverdueFiles = () => unwrap(client.get("/patient-files/overdue/"));

// Scanned documents (multipart — caller builds the FormData)
export const getDocumentAttachments = (params) => unwrap(client.get(`/document-attachments/${qs(params)}`));
export const uploadDocument = (formData) =>
  unwrap(client.post("/document-attachments/", formData, { headers: { "Content-Type": "multipart/form-data" } }));

// Civil registers
export const getBirthRegister = (params) => unwrap(client.get(`/birth-register/${qs(params)}`));
export const createBirthRegistration = (payload) => unwrap(client.post("/birth-register/", payload));

export const getDeathRegister = (params) => unwrap(client.get(`/death-register/${qs(params)}`));
export const createDeathRegistration = (payload) => unwrap(client.post("/death-register/", payload));

// Referrals
export const getReferrals = (params) => unwrap(client.get(`/referrals/${qs(params)}`));
export const createReferral = (payload) => unwrap(client.post("/referrals/", payload));
export const updateReferralStatus = (id, payload) => unwrap(client.post(`/referrals/${id}/update-status/`, payload));

// Discharge summaries
export const getDischargeSummaries = (params) => unwrap(client.get(`/discharge-summaries/${qs(params)}`));
export const createDischargeSummary = (payload) => unwrap(client.post("/discharge-summaries/", payload));
export const updateDischargeSummary = (id, payload) => unwrap(client.patch(`/discharge-summaries/${id}/`, payload));
export const completeDischargeSummary = (id) => unwrap(client.post(`/discharge-summaries/${id}/complete/`));
export const getIncompleteDischargeSummaries = () => unwrap(client.get("/discharge-summaries/incomplete/"));

// Record-release requests: request -> approve/deny -> fulfil
export const getRecordRequests = (params) => unwrap(client.get(`/record-requests/${qs(params)}`));
export const createRecordRequest = (payload) => unwrap(client.post("/record-requests/", payload));
export const approveRecordRequest = (id) => unwrap(client.post(`/record-requests/${id}/approve/`));
export const denyRecordRequest = (id, payload) => unwrap(client.post(`/record-requests/${id}/deny/`, payload));
export const fulfillRecordRequest = (id) => unwrap(client.post(`/record-requests/${id}/fulfill/`));

export const getRecordAuditTrail = (params) => unwrap(client.get(`/record-audit-trail/${qs(params)}`));

// ===========================================================================
// BIOMEDICAL ENGINEERING
// ===========================================================================
// Equipment register
export const getEquipment = (params) => unwrap(client.get(`/equipment/${qs(params)}`));
export const getEquipmentDetail = (id) => unwrap(client.get(`/equipment/${id}/`));
export const createEquipment = (payload) => unwrap(client.post("/equipment/", payload));
export const updateEquipment = (id, payload) => unwrap(client.patch(`/equipment/${id}/`, payload));
export const getMaintenanceDueEquipment = () => unwrap(client.get("/equipment/maintenance-due/"));
export const getCalibrationDueEquipment = () => unwrap(client.get("/equipment/calibration-due/"));

// Service requests: create -> assign -> resolve
export const getServiceRequests = (params) => unwrap(client.get(`/service-requests/${qs(params)}`));
export const getOpenServiceRequests = () => unwrap(client.get("/service-requests/open/"));
export const createServiceRequest = (payload) => unwrap(client.post("/service-requests/", payload));
export const assignServiceRequest = (id) => unwrap(client.post(`/service-requests/${id}/assign/`));
export const resolveServiceRequest = (id, payload) => unwrap(client.post(`/service-requests/${id}/resolve/`, payload));

// Maintenance & calibration
export const getMaintenanceRecords = (params) => unwrap(client.get(`/maintenance-records/${qs(params)}`));
export const createMaintenanceRecord = (payload) => unwrap(client.post("/maintenance-records/", payload));
export const completeMaintenanceRecord = (id, payload) => unwrap(client.post(`/maintenance-records/${id}/complete/`, payload));

export const getCalibrations = (params) => unwrap(client.get(`/calibrations/${qs(params)}`));
export const createCalibration = (payload) => unwrap(client.post("/calibrations/", payload));
export const completeCalibration = (id, payload) => unwrap(client.post(`/calibrations/${id}/complete/`, payload));

// Spare parts & service contracts
export const getSpareParts = (params) => unwrap(client.get(`/spare-parts/${qs(params)}`));
export const createSparePart = (payload) => unwrap(client.post("/spare-parts/", payload));
export const updateSparePart = (id, payload) => unwrap(client.patch(`/spare-parts/${id}/`, payload));
export const getLowStockSpareParts = () => unwrap(client.get("/spare-parts/low-stock/"));

export const getServiceContracts = (params) => unwrap(client.get(`/service-contracts/${qs(params)}`));
export const createServiceContract = (payload) => unwrap(client.post("/service-contracts/", payload));
export const getExpiringSoonContracts = () => unwrap(client.get("/service-contracts/expiring-soon/"));

// ===========================================================================
// COMMUNICATION: MESSAGING, NOTIFICATIONS, ANNOUNCEMENTS, SUPPORT TICKETS
// ===========================================================================
// Internal chat
export const getConversations = () => unwrap(client.get("/conversations/"));
export const startConversation = (userId) => unwrap(client.post("/conversations/start/", { user_id: userId }));
export const getConversationMessages = (id) => unwrap(client.get(`/conversations/${id}/messages/`));
export const sendMessage = (id, text) => unwrap(client.post(`/conversations/${id}/send/`, { text }));
export const markConversationRead = (id) => unwrap(client.post(`/conversations/${id}/mark-read/`));
export const getUnreadMessageCount = () => unwrap(client.get("/conversations/unread-count/"));

// In-app notifications
export const getUnreadNotifications = () => unwrap(client.get("/notifications/unread/"));
export const getNotificationUnreadCount = () => unwrap(client.get("/notifications/unread-count/"));
export const markNotificationRead = (id) => unwrap(client.post(`/notifications/${id}/mark-read/`));
export const markAllNotificationsRead = () => unwrap(client.post("/notifications/mark-all-read/"));
export const getAllNotifications = (params) => unwrap(client.get(`/notifications/${qs(params)}`));

// Announcements: admins publish (multipart, may include attachment); staff read their own feed
export const getAnnouncements = (params) => unwrap(client.get(`/announcements/${qs(params)}`));
export const getAnnouncementDetail = (id) => unwrap(client.get(`/announcements/${id}/`));
export const createAnnouncement = (formData) =>
  unwrap(client.post("/announcements/", formData, { headers: { "Content-Type": "multipart/form-data" } }));
export const sendAnnouncement = (id) => unwrap(client.post(`/announcements/${id}/send/`));

export const getMyAnnouncements = () => unwrap(client.get("/my-announcements/"));
export const getMyAnnouncementDetail = (id) => unwrap(client.get(`/my-announcements/${id}/`));
export const markAnnouncementRead = (id) => unwrap(client.post(`/my-announcements/${id}/mark-read/`));

// IT / support tickets: open -> assign -> in progress -> resolve -> close (or reopen)
export const getTickets = (params) => unwrap(client.get(`/tickets/${qs(params)}`));
export const getOpenTickets = () => unwrap(client.get("/tickets/open/"));
export const getMyTickets = () => unwrap(client.get("/tickets/my-tickets/"));
export const getTicketDetail = (id) => unwrap(client.get(`/tickets/${id}/`));
export const createTicket = (payload) => unwrap(client.post("/tickets/", payload));
export const commentOnTicket = (id, text) => unwrap(client.post(`/tickets/${id}/comment/`, { text }));
export const assignTicket = (id) => unwrap(client.post(`/tickets/${id}/assign/`));
export const startTicketProgress = (id) => unwrap(client.post(`/tickets/${id}/start-progress/`));
export const resolveTicket = (id, payload) => unwrap(client.post(`/tickets/${id}/resolve/`, payload));
export const closeTicket = (id, payload) => unwrap(client.post(`/tickets/${id}/close/`, payload));
export const reopenTicket = (id) => unwrap(client.post(`/tickets/${id}/reopen/`));

// Public website contact form
export const submitContactInquiry = (payload) => unwrap(client.post("/contact-inquiries/", payload));

// ===========================================================================
// MOH (MINISTRY OF HEALTH) STATUTORY REPORTS
// ===========================================================================
// Summary reports
export const getMOHOpdReport = (params) => unwrap(client.get(`/moh/opd/${qs(params)}`));
export const getMOHInpatientReport = (params) => unwrap(client.get(`/moh/inpatient-capacity/${qs(params)}`));
// NOTE: identical request to getMOHInpatientReport; kept as an alias for existing callers.
export const getMOHInpatientCapacityReport = (params) => unwrap(client.get(`/moh/inpatient-capacity/${qs(params)}`));
export const getMOHMCHReport = (params) => unwrap(client.get(`/moh/mch/${qs(params)}`));
export const getMOHMortalityReport = (params) => unwrap(client.get(`/moh/mortality/${qs(params)}`));
export const getMOHDiseaseReport = (params) => unwrap(client.get(`/moh/disease-surveillance/${qs(params)}`));
export const getMOHLabRadiologyReport = (params) => unwrap(client.get(`/moh/lab-radiology/${qs(params)}`));
export const getMOHPharmacyReport = (params) => unwrap(client.get(`/moh/pharmacy-commodities/${qs(params)}`));
export const getMOHTheatreReport = (params) => unwrap(client.get(`/moh/theatre-emergency-blood-referral/${qs(params)}`));

// Drill-down (row-level) data behind the summaries above
export const getMOHOpdVisits = (params) => unwrap(client.get(`/moh/opd/visits/${qs(params)}`));
export const getMOHDiseaseDiagnoses = (params) => unwrap(client.get(`/moh/disease-surveillance/diagnoses/${qs(params)}`));
export const getMOHMortalityDeaths = (params) => unwrap(client.get(`/moh/mortality/deaths/${qs(params)}`));
export const getMOHPharmacyDispenses = (params) => unwrap(client.get(`/moh/pharmacy-commodities/dispenses/${qs(params)}`));
export const getMOHMCHDeliveries = (params) => unwrap(client.get(`/moh/mch/deliveries/${qs(params)}`));
export const getMOHReferrals = (params) => unwrap(client.get(`/moh/theatre-emergency-blood-referral/referrals/${qs(params)}`));


export const addInvoiceCharge = (payload) => unwrap(client.post("/invoices/add-charge/", payload));
export const adjustInvoiceAmount = (id, payload) => unwrap(client.post(`/invoices/${id}/adjust-amount/`, payload));
export const cancelInvoice = (id, payload) => unwrap(client.post(`/invoices/${id}/cancel/`, payload));

export const adjustEmergencyLabOrderAmount = (id, payload) => unwrap(client.post(`/emergency-lab-orders/${id}/adjust-amount/`, payload));
export const cancelEmergencyProcedure = (id) => unwrap(client.post(`/emergency-procedures/${id}/cancel/`));
export const getStaffRevenueToday = () => unwrap(client.get("/staff-revenue/today/"));
export const cancelInpatientProcedure = (id) => unwrap(client.post(`/inpatient-procedures/${id}/cancel/`));


// Export the configured axios instance for the rare case a component needs a raw call
export default client;