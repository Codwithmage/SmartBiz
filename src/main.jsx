import React from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider } from "react-router-dom";
import { Analytics } from "@vercel/analytics/react";

import router from "./app/router";
import "./index.css";
import "./offline/installPrompt"; // catches the browser's "install" offer early

import AppProviders from "./providers/AppProviders";
import { registerServiceWorker } from "./offline/registerServiceWorker";
import UpdateBanner from "./components/UpdateBanner";
import VersionTag from "./components/VersionTag";

ReactDOM.createRoot(document.getElementById("root")).render(
  <AppProviders>
    <RouterProvider router={router} />
    <Analytics />
    <UpdateBanner />
    <VersionTag />
  </AppProviders>
);

registerServiceWorker();
