import { defineConfig } from "vite";

// Builds Sift's agent tool (the MCP server) into one self-contained Node file:
// dist-agent/sift-mcp.mjs. Separate from the site build, which is unchanged.
export default defineConfig({
  build: {
    ssr: "src/agent/server.ts",
    outDir: "dist-agent",
    emptyOutDir: true,
    target: "node18",
    minify: false,
    rollupOptions: { output: { format: "es", entryFileNames: "sift-mcp.mjs" } },
  },
  ssr: { noExternal: true, target: "node" },
});
