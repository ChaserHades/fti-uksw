import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": root,
    },
  },
  test: {
    environment: "node",
    include: ["tests/whitebox/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["app/api/peminjaman/route.ts"],
      exclude: ["**/*.d.ts"],
      reporter: ["text", "html"],
      reportsDirectory: "./coverage",
    },
  },
});
