// src/pages/auth/Login.jsx
import { useState, useContext } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { toast } from "../../context/ToastContext";
import { AuthContext } from "../../context/AuthContext";
import medicoreLogo from "../../assets/login_logo.png";

// Don't pop the on-screen keyboard open on touch devices: it shoves the
// card around before the person has even seen the page.
const shouldAutoFocus = () =>
  typeof window === "undefined" || !window.matchMedia?.("(pointer: coarse)").matches;

export default function Login() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const { login } = useContext(AuthContext);
  const navigate = useNavigate();
  const location = useLocation();
  const from = location.state?.from?.pathname || "/dashboard";

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (loading) return;

    if (!username || !password) {
      toast.error("Please fill in all fields");
      return;
    }

    setLoading(true);
    try {
      const result = await login(username, password);
      if (result?.otpRequired) {
        navigate("/verify-otp", { state: { userId: result.userId } });
      } else {
        toast.success("Welcome back!");
        navigate(from, { replace: true });
      }
    } catch (err) {
      toast.error(err.message || "Invalid credentials");
    } finally {
      setLoading(false);
    }
  };

  const togglePasswordVisibility = () => setShowPassword((v) => !v);

  return (
    <div className="login-page">
      <div className="auth-card login-card">
        <div className="login-brand">
          <div className="login-brand__logo-wrap">
            <img src={medicoreLogo} alt="Medicore HMIS" className="login-brand__logo" />
            <span className="login-brand__name">Medicore HMIS</span>
          </div>
          <h1 className="auth-card__title">Welcome back</h1>
          <p className="auth-card__subtitle">Sign in to your account to continue</p>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="field">
            <div className="input-icon-wrap">
              <i className="bi bi-person icon" aria-hidden="true" />
              <input
                id="username"
                type="text"
                className="input"
                placeholder="Enter your username"
                aria-label="Username"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                disabled={loading}
                autoFocus={shouldAutoFocus()}
              />
            </div>
          </div>

          <div className="field">
            <div className="input-icon-wrap login-password">
              <i className="bi bi-lock icon" aria-hidden="true" />
              <input
                id="password"
                type={showPassword ? "text" : "password"}
                className="input"
                placeholder="Enter your password"
                aria-label="Password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={loading}
              />
              <button
                type="button"
                className="login-password__toggle"
                onClick={togglePasswordVisibility}
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
              >
                <i className={`bi bi-eye${showPassword ? "-slash" : ""}`} aria-hidden="true" />
              </button>
            </div>
          </div>

          <button type="submit" className="btn btn-primary btn-block btn-lg" disabled={loading}>
            {loading ? (
              <>
                <span className="spinner spinner-sm login-submit-spinner" aria-hidden="true"></span>
                Signing in...
              </>
            ) : (
              "Sign In"
            )}
          </button>
        </form>

        <div className="auth-card__footer login-footer">
          &copy; {new Date().getFullYear()} Medicore HMIS &middot; Designed &amp; developed by{" "}
          <a
            href="https://www.linkedin.com/in/steve-ongera"
            target="_blank"
            rel="noopener noreferrer"
          >
            Steve Ongera
          </a>
        </div>
      </div>
    </div>
  );
}