import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { webDevGateway } from "./src/development/webDevGateway.ts";

export default defineConfig({
  plugins: [
    react(),
    webDevGateway(),
    {
      name: "local-development-csp",
      transformIndexHtml(html, context) {
        // Vite refresh preamble and injected CSS are local-development only.
        return context.server
          ? html
              .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
              .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
          : html;
      },
    },
  ],
  base: "./",
  server: {
    host: "127.0.0.1",
    strictPort: true,
    port: 5187,
  },
  build: { outDir: "dist" },
});
