import "@fontsource/roboto/400.css";
import "@fontsource/roboto/500.css";
import "@fontsource/roboto/700.css";
import "./theme/ui.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "react-router-dom";

import { getDesktopBridge } from "./api/desktop";
import { router } from "./routes/router";

const queryClient = new QueryClient(getDesktopBridge() ? {
  defaultOptions: { queries: { networkMode: "always" }, mutations: { networkMode: "always" } },
} : undefined);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
