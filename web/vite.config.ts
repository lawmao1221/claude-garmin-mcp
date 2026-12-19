import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The dashboard is served by the Worker at /app/ after sign-in.
// `npm run preview:web` starts a design preview with clearly labelled synthetic data and no backend.
export default defineConfig(({ mode }) => ({
  root: import.meta.dirname,
  base: "/app/",
  plugins: [react()],
  define: { __PREVIEW__: JSON.stringify(mode === "preview") },
  build: { outDir: "dist/app", emptyOutDir: true, sourcemap: false },
  server: { port: 5173 },
}));
