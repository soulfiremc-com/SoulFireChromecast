import React from "react";
import { createRoot } from "react-dom/client";

import App, { createReceiverRouter } from "./App.tsx";
import { ReceiverPlatformLive } from "./runtime/platform";
import { createReceiver } from "./runtime/receiver";

import "./index.css";

const receiver = createReceiver(ReceiverPlatformLive);
const router = createReceiverRouter(receiver);
receiver.start();
window.addEventListener(
  "pagehide",
  () => {
    void receiver.dispose();
  },
  { once: true },
);
import.meta.hot?.dispose(() => {
  void receiver.dispose();
});

// index.html provides #root. Without it, render into the body rather than leave the receiver blank.
const root = document.querySelector("#root") ?? document.body;
createRoot(root).render(
  <React.StrictMode>
    <App router={router} />
  </React.StrictMode>,
);
