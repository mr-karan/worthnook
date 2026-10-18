import type { RouteObject } from "react-router";

import { App } from "./App";
import { RouteErrorFallback } from "@/components/RouteErrorFallback";

export const appRoutes: RouteObject[] = [
  { path: "*", element: <App />, errorElement: <RouteErrorFallback /> },
];
