import { createBrowserRouter, createHashRouter, Navigate } from "react-router-dom";

import { getDesktopBridge } from "../api/desktop";
import { AppLayout } from "../layouts/AppLayout";
import { HomePage } from "../pages/HomePage";

const createRouter = getDesktopBridge() ? createHashRouter : createBrowserRouter;

export const router = createRouter([
  {
    path: "/",
    element: <AppLayout />,
    children: [
      { index: true, element: <Navigate to="/dashboard" replace /> },
      { path: "records", element: <HomePage /> },
      { path: "categories", element: <HomePage /> },
      { path: "dashboard", element: <HomePage /> },
      { path: "settings", element: <HomePage /> },
    ],
  },
]);
