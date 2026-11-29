import { defineConfig } from "vite";

// Builds Sift's agent tool (the MCP server) into one self-contained Node file:
// dist-agent/sift-mcp.mjs. Separate from the site build, which is unchanged.
export default defineConfig({
  publicDir: false, // the site's files belong to the site build, not the server
  build: {
    ssr: "src/agent/server.ts",
    outDir: "dist-agent",
    emptyOutDir: true,
    target: "node18",
    minify: false,
    // DuckDB is a native package: it stays outside the bundle and loads from
    // node_modules when the DuckDB engine or a Parquet file needs it.
    rollupOptions: {
      external: ["@duckdb/node-api", /^@duckdb\//],
      output: { format: "es", entryFileNames: "sift-mcp.mjs", inlineDynamicImports: true, banner: "#!/usr/bin/env node" },
    },
  },
  ssr: { noExternal: true, external: ["@duckdb/node-api"], target: "node" },
});
