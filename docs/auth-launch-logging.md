# Authentication launch logging

Platform [#49](https://squash.crossworldcreative.com/projects/crossworld-platform/tickets/49) tracks sensitive query values in authentication handoff access logs. The backend uses the fixed label `/auth/session/launch` for launch events. It takes the HTTP method and status from the request and response and classifies the route using its path. It omits the raw request URL, query string, headers, request body, redirect location, response body and exception text.

| Backend destination | Operational fields | Retention control |
| --- | --- | --- |
| Console output | Timestamp, level, method, numeric status for request events, and fixed launch route label when applicable | Service output collection and retention are managed by the running process host. |
| `request.log` | JSON level, message with method and numeric HTTP status, and fixed launch route label when applicable | The application appends to the file in its working directory. The Winston transport has no size, file-count or age limit configured. |
| `error.log` | JSON level, message with method and fixed launch route label when applicable, and numeric error status in metadata | The application appends to the file in its working directory. The Winston transport has no size, file-count or age limit configured. |

Verify process output and file retention from configuration metadata under the existing host access controls. Verify reverse proxy access log fields and rotation separately. At that layer, check that both the request representation and any logged referrer or response location omit query values. Use synthetic traffic and redacted log samples from the intended staging configuration. Treat preexisting logs according to approved access and retention procedures.

Run `node --test tests/auth/launch-logging.test.mjs tests/auth/session.test.mjs` in a checkout with MongoDB Community installed. The launch test uses the production auth router on loopback with synthetic credentials and a disposable database. It verifies the Lifeline launch redirect, single-use ticket redemption, scoped service token, invalid state and a launch failure from an injected database error. It captures the backend console and both files and checks that private values are absent while the expected operational fields are present. The callback destination is checked from the synthetic response. The full Lifeline client and proxy access logging need their own environment verification.
