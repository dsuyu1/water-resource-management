import { defineConfig } from "vitest/config";

// Deliberately not reusing vite.config.ts: the library under test is plain
// TypeScript with no JSX and no CSS, so the React and Tailwind plugins would
// only add startup cost.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    reporters: ["default"],
  },
});
