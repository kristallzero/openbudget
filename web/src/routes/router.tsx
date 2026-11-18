import { createBrowserRouter, Navigate } from "react-router-dom";

import { AppLayout } from "../layouts/AppLayout";
import { HomePage } from "../pages/HomePage";

export const router = createBrowserRouter([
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
