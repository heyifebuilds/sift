import { defineConfig, loadEnv, type Plugin } from "vite";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The site is static pages: no app, no backend, nowhere to send a file.
//
// This CSP lets a page load only the site's own assets and connect only to
// the site and PostHog's EU servers. 'unsafe-inline' is for the pages' inline
// style attributes; no inline scripts are allowed.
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

// The dev server answers any unknown path with the home page, so /docs/ would
// show the home page locally. Production serves public/docs/index.html there;
// this does the same in dev, so the nav works in the local preview.
function pageRoutesPlugin(): Plugin {
  return {
    name: "sift-dev-page-routes",
    apply: "serve",
    configureServer(server) {
      const pub = resolve(server.config.root, "public");
      server.middlewares.use((req, res, next) => {
        const [path, query] = (req.url ?? "/").split("?");
        if (path === "/" || path.includes(".") || path.includes("..")) return next();
        const dir = path.replace(/\/+$/, "");
        if (!existsSync(resolve(pub, "." + dir, "index.html"))) return next();
        if (!path.endsWith("/")) {
          res.statusCode = 308;
          res.setHeader("Location", dir + "/" + (query ? "?" + query : ""));
          return res.end();
        }
        req.url = dir + "/index.html" + (query ? "?" + query : "");
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [cspPlugin(), siteKeyPlugin(), pageRoutesPlugin()],
  build: {
    rollupOptions: {
      // One built page: the static home at /. Every other page is copied
      // from public/ as it is.
      input: { main: fileURLToPath(new URL("./index.html", import.meta.url)) },
    },
  },
  server: {
    port: 3003, // 3001=ldg, 3002=allotment; Sift gets its own port
    strictPort: true,
  },
});
