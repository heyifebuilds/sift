# Releasing Sift for agents, and taking a release back

The npm package is `@heyife/siftdata`. The website (siftdata.app) deploys
from `main` on its own; this is only about the package.

## Release

1. On a branch from `main`: set the version in
   `packages/siftdata/package.json`, rename the CHANGELOG's `## Unreleased`
   to `## X.Y.Z, <date>`, and run `npm run npm:pack`. That writes the version
   into the server, server.json and every install line. Commit the result
   and open a PR. CI must pass before it merges.
2. After merge, tag the merge commit `vX.Y.Z` and push the tag. The Publish
   workflow tests and builds it, **stages** it on npm and makes the GitHub
   release. The tag must match the package version or the run stops.
3. The maintainer approves the staged version on npmjs.com with 2FA. Only
   then can anyone install it. Never approve an older staged version.
4. Run the **MCP registry** workflow (Actions, then MCP registry, then Run
   workflow). It checks the version is live on npm first.

## Take one back

`npm unpublish` works only for 72 hours and breaks anyone who pinned the
version, so it is the last resort. Instead:

1. Mark it bad, so installs warn:
   `npm deprecate @heyife/siftdata@X.Y.Z "Broken: use X.Y.W"` (needs npm login
   and 2FA).
2. Point `latest` back at the last good version:
   `npm dist-tag add @heyife/siftdata@X.Y.W latest`.
3. Ship the fix as a new patch version through the normal release above.
4. If the registry listing names the bad version, rerun the MCP registry
   workflow once the patch is live.

Two old versions should carry a warning: `0.0.0-stage`, a placeholder from
setting up publishing, and `0.7.0`, built before 0.6.1's fixes:

```bash
npm deprecate "@heyife/siftdata@0.0.0-stage" "Placeholder used to set up publishing. Install @heyife/siftdata@latest."
npm deprecate "@heyife/siftdata@0.7.0" "Built without 0.6.1's fixes. Use 0.7.1 or later."
```
