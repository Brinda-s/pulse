import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { session } from "./lib/api";
import { SocketProvider } from "./lib/socket";
import { Shell } from "./components/Shell";
import { Login } from "./pages/Login";
import { Dashboard } from "./pages/Dashboard";
import { WarRoom } from "./pages/WarRoom";

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, retry: 1 } } });

function Authed({ children }: { children: ReactNode }) {
  if (!session.token) return <Navigate to="/login" replace />;
  return (
    <SocketProvider>
      <Shell>{children}</Shell>
    </SocketProvider>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/" element={<Authed><Dashboard /></Authed>} />
          <Route path="/incidents/:id" element={<Authed><WarRoom /></Authed>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
