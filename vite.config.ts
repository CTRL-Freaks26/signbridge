import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // The tracking workers load MediaPipe as ES modules.
  worker: { format: "es" },
});
