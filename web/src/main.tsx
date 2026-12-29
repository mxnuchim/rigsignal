import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { ApiError } from "./data/client";
import { paint } from "./lib/prefs";
import Intro from "./pages/intro";
import NotFound from "./pages/not-found";
import "./styles.css";

paint();

const client = new QueryClient({
  defaultOptions: { queries: { retry: (n, e) => n < 1 && !(e instanceof ApiError && e.status >= 400 && e.status < 500), staleTime: 1000, refetchOnWindowFocus: false } },
});
const page = (load: () => Promise<{ default: React.ComponentType }>) => async () => ({ Component: (await load()).default });

const router = createBrowserRouter([
  { path: "/", Component: Intro, errorElement: <NotFound /> },
  {
    path: "/app",
    lazy: async () => ({ Component: (await import("./shell/shell")).Shell }),
    errorElement: <NotFound />,
    HydrateFallback: () => null,
    children: [
      { index: true, lazy: page(() => import("./pages/overview")) },
      { path: "pumps", lazy: page(() => import("./pages/pumps")) },
      { path: "pumps/:station/:pump", lazy: page(() => import("./pages/pump")) },
      { path: "stations", lazy: page(() => import("./pages/stations")) },
      { path: "alarms", lazy: page(() => import("./pages/alarms")) },
      { path: "data", lazy: page(() => import("./pages/data")) },
      { path: "results", lazy: page(() => import("./pages/results")) },
      { path: "*", Component: NotFound },
    ],
  },
  { path: "*", Component: NotFound },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
