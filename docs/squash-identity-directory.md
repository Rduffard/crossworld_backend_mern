# Squash Identity directory

The existing Crossworld service retains account authentication, sessions and
account management. This branch adds one server-to-server operation,
`POST /internal/squash/identity/email`. Its only input is one exact normalized
email. A successful response contains the account ID, name and Squash
admission flag. Absence returns 404. Failed authentication returns 401 and a
lookup outage returns 503. The endpoint has no list, search or write methods.

Provision a MongoDB view named `squash_identity_directory` in the Identity
database with the following projection, using the approved database
administration account.

```javascript
db.createView("squash_identity_directory", "users", [
  { $project: { _id: 1, email: 1, name: 1 } }
]);
```

Create a dedicated Atlas database principal with only the `find` action on
this exact view. Use the Atlas Administration API, Atlas CLI or Atlas console
to manage its custom role. Check that the role can read the view and is
denied access to the users collection and all mutations.
[Atlas custom database roles](https://www.mongodb.com/docs/atlas/security-add-mongodb-roles/).

Supply `SQUASH_DIRECTORY_MONGO_URI` for that principal and
`SQUASH_DIRECTORY_SERVICE_KEY` as an independently generated 32-byte lowercase
hex secret via the deployment secret store. Share the service key only with
the authenticated Squash ASP.NET Core service. Keep the internal path routed
to Crossworld Identity over TLS. Use ingress source restrictions alongside
the application service key where supported by the existing hosting path.
The reader connection uses a two-connection pool. The route applies a
120-per-minute authenticated request limit and a bounded database read.

The directory never returns the matched email, account settings, passwords,
sessions or credentials. The service logs status and generic availability
events with neither addresses nor bearer values. Missing optional deployment
settings leave the directory disabled. An incomplete configuration fails
startup. To revoke the integration, remove the route's configuration,
revoke the view-only principal and discard the service key. Existing
Crossworld session and account routes continue to serve the MERN clients.
