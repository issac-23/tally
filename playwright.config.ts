import { defineConfig } from "@playwright/test";

// Production build + start on 3110 (a dev server compiles per route and times tests out) (see e2e/chart.spec.ts). The demo never builds a
// Supabase client, so placeholder env is enough to boot.
const PORT = 3110;

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  reporter: "list",
  outputDir: "test-results",
  use: { baseURL: `http://localhost:${PORT}` },
  webServer: {
    command: `npm run build && npx next start -p ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 600_000,
    env: {
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:1",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "placeholder",
    },
  },
});
