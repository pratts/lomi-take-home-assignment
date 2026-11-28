import { Link, NavLink, Outlet } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { can, ROLE_LABEL } from "../auth/roles";

export function Layout() {
  const { user, logout } = useAuth();
  return (
    <>
      <header className="topbar">
        <Link to="/" className="brand">
          Document review
        </Link>
        <nav>
          <NavLink to="/" end>
            Documents
          </NavLink>
          {can(user?.role, "upload") && <NavLink to="/upload">Upload</NavLink>}
        </nav>
        <div className="who">
          <span>{user?.email}</span>
          {user && <span className={`badge role-${user.role}`}>{ROLE_LABEL[user.role]}</span>}
          <button type="button" onClick={() => void logout()}>
            Sign out
          </button>
        </div>
      </header>
      <main>
        <Outlet />
      </main>
    </>
  );
}
