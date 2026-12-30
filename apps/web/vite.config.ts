import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  optimizeDeps: { include: ["es-module-lexer", "postcss", "postcss-value-parser", "fflate"] },
  server: {
    port: 5173,
  },
  resolve: {
    alias: {
      "react-dom/test-utils": path.resolve(rootDir, "src/react-test-utils-shim.ts"),
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    exclude: ["src/layout-contract.test.tsx", "node_modules/**"],
    css: false,
    server: {
      deps: {
        inline: [/@testing-library\//, /react-dom/],
      },
    },
  },
});