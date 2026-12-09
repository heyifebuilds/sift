import { defineConfig, loadEnv, type Plugin } from "vite";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

// Sift runs entirely client-side. No backend, no uploads, the whole point.
//
// This CSP is the browser-enforced version of that promise: it allows the app
// to load only its own assets and forbids connecting anywhere except the same
// origin (which is a static host with no backend to receive data). Result: your
// rows and cells have no network path off the device. 'unsafe-inline' is needed
// only for React's inline style attributes; no inline scripts are allowed.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  // 'self' plus PostHog EU (anonymous page analytics, never file contents).
  "connect-src 'self' https://eu.i.posthog.com https://eu-assets.i.posthog.com",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

// frame-ancestors only works as a response header (vercel.json and
// public/_headers send it); in a meta tag browsers ignore it and log an error.
const META_CSP = CSP.split("; ").filter((d) => !d.startsWith("frame-ancestors")).join("; ");

// Inject the CSP meta tag into the production build only (a strict CSP would
// break Vite's dev-server HMR websocket).
function cspPlugin(): Plugin {
  return {
    name: "sift-inject-csp",
    apply: "build",
    transformIndexHtml(html) {
      return html.replace(
        "</head>",
        `    <meta http-equiv="Content-Security-Policy" content="${META_CSP}" />\n  </head>`,
      );
    },
  };
}

// The static pages (home, docs, guides) send one cookieless page view from
// public/site.js. That file is copied as-is, so the build writes the public
// PostHog key into the built copy. No key (self-hosters), no analytics.
function siteKeyPlugin(): Plugin {
  let outDir = "dist";
  let key = "";
  return {
    name: "sift-site-posthog-key",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
      key = loadEnv(config.mode, config.root, "VITE_").VITE_PUBLIC_POSTHOG_KEY ?? "";
    },
    closeBundle() {
      const file = resolve(outDir, "site.js");
      if (!/^phc_[A-Za-z0-9_-]+$/.test(key) || !existsSync(file)) return;
      writeFileSync(file, readFileSync(file, "utf8").replace("__SIFT_POSTHOG_KEY__", key));
    },
  };
}

export default defineConfig({
  plugins: [react(), cspPlugin(), siteKeyPlugin()],
  build: {
    rollupOptions: {
      // Two pages: the static home at /, and the rules approval page at
      // /app/rules/.
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        rules: fileURLToPath(new URL("./app/rules/index.html", import.meta.url)),
      },
      output: {
        // Keep heavy SheetJS out of the main bundle; it loads on demand only
        // when an Excel file is opened.
        manualChunks: { xlsx: ["xlsx"] },
      },
    },
  },
  server: {
    port: 3003, // 3001=ldg, 3002=allotment; Sift gets its own port
    strictPort: true,
  },
});
