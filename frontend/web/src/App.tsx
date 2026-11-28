import { Route, Routes } from "react-router-dom";
import { ErrorPage } from "./components/ErrorPage";
import { Layout } from "./components/Layout";
import { RequireAuth, RequireRole } from "./components/RouteGuards";
import { DocumentDetailPage } from "./pages/DocumentDetailPage";
import { DocumentListPage } from "./pages/DocumentListPage";
import { LoginPage } from "./pages/LoginPage";
import { UploadPage } from "./pages/UploadPage";

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        <Route index element={<DocumentListPage />} />
        <Route path="documents/:id" element={<DocumentDetailPage />} />
        <Route
          path="upload"
          element={
            <RequireRole min="creator">
              <UploadPage />
            </RequireRole>
          }
        />
        <Route path="*" element={<ErrorPage kind="notFound" />} />
      </Route>
    </Routes>
  );
}
