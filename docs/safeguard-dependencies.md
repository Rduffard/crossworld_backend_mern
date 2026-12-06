# Shared backend dependency fixes

Platform [#55](https://squash.crossworldcreative.com/projects/crossworld-platform/tickets/55) covers the active runtime dependencies below. The baseline is the lockfile at `c6b439f2100a3aa4ecb4cfd7d771372275c3ed97`. GitHub Actions recorded a successful production deployment job for this revision. Confirm the active host revision and package tree during an approved deployment because the workflow record represents its run time. [Backend deployment record](https://github.com/Rduffard/crossworld_backend/actions/runs/47576406867)

| Package | Baseline | Candidate | Application path |
| --- | --- | --- | --- |
| Mongoose | 8.22.1 | 8.24.12 | Shared models and queries, including identity, Squash work, Community and transactional persistence. [Mongoose advisory](https://github.com/advisories/GHSA-pcrw-h46h-c93h) |
| Multer | 2.0.2 | 2.5.0 | Squash private evidence multipart upload. The inspected uploader uses Multer's default synchronous acceptance. [Multer advisory](https://github.com/advisories/GHSA-q7qp-rjg7-q26m) |
| Engine.IO | 6.6.6 | 6.6.13 | Socket.IO polling transport used by Community. The dependency override keeps the patched release in the Socket.IO dependency tree. [Engine.IO advisory](https://github.com/advisories/GHSA-c8pq-854x-25q2) |
| body-parser | 2.2.2 | 2.4.0 | The shared Express JSON middleware. The dependency override retains valid compressed JSON support on the patched release. [body-parser advisory](https://github.com/advisories/GHSA-27r3-jxmh-p828) |

`npm ci` installs the candidate from the lockfile. Run `npm ls mongoose multer engine.io body-parser --all` to verify the complete resolved dependency tree. The Atlas runtime-role smoke exercises compressed JSON sign-in, transactions, private evidence upload and authorized download, denied private reads and an ordinary Socket.IO polling handshake from a local fixture.

The production-only npm audit on December 5, 2026 still reported eight entries outside the four-ticket baseline. The critical `proxy-addr` advisory concerns trusted proxy subnet handling. The baseline source inspection found no explicit Express `trust proxy` configuration or `req.ip` and `req.ips` use. Reassess this dependency before implementing proxy-aware sign-in throttling. The audit also reported `celebrate`, `joi`, `lodash`, `path-to-regexp`, `socket.io-adapter`, `socket.io-parser`, and `ws`. Keep these findings in the containment disposition and assess the relevant runtime configuration and supported updates. [Proxy address advisory](https://github.com/advisories/GHSA-jqcg-44mw-7w3h)

Use the existing main-branch pipeline for approved deployment. Verify the artifact revision and resolved package tree, then check `/healthz`, sign-in, Squash, Lifeline and Community. The dependency update has no data migration. If deployment or operational checks fail, follow the existing deployment rollback and recheck the restored revision, health and normal client traffic. Treat any use of an affected earlier runtime as temporary and record the remaining exposure in #55.
