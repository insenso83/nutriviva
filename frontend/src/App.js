import { useEffect } from "react";
import "@/App.css";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { Toaster } from "sonner";
import { AuthProvider, useAuth } from "@/context/AuthContext";
import AuthPage from "@/pages/AuthPage";
import OnboardingPage from "@/pages/OnboardingPage";
import Dashboard from "@/pages/Dashboard";

function Protected({ children }) {
  const { user, ready } = useAuth();
  if (!ready) {
    return (
      <div className="min-h-screen grid place-items-center text-primary">
        Caricamento…
      </div>
    );
  }
  if (!user) return <Navigate to="/register" replace />;
  return children;
}

function AppRoutes() {
  const { user, ready } = useAuth();
  return (
    <Routes>
      <Route
        path="/register"
        element={
          ready && user ? (
            <Navigate to="/app" replace />
          ) : (
            <AuthPage defaultMode="register" />
          )
        }
      />
      <Route
        path="/login"
        element={
          ready && user ? (
            <Navigate to="/app" replace />
          ) : (
            <AuthPage defaultMode="register" />
          )
        }
      />
      <Route
        path="/onboarding"
        element={
          <Protected>
            <OnboardingPage />
          </Protected>
        }
      />
      <Route
        path="/app"
        element={
          <Protected>
            <Dashboard />
          </Protected>
        }
      />
      <Route path="*" element={<Navigate to="/register" replace />} />
    </Routes>
  );
}

function App() {
  useEffect(() => {
    document.title = "NutriViva — La tua dieta intelligente";
  }, []);
  return (
    <div className="App">
      <Toaster position="top-center" richColors />
      <BrowserRouter>
        <AuthProvider>
          <AppRoutes />
        </AuthProvider>
      </BrowserRouter>
    </div>
  );
}

export default App;