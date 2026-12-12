# Security policy

Report security issues through a [private GitHub advisory](https://github.com/mr-karan/worthnook/security/advisories/new). Include the component, release or commit, a minimal reproduction with fictional data and the impact. Leave passwords, session tokens, real transactions and database files out of the report. Coordinate disclosure privately.

Security fixes target the latest release. Development on the default branch is best effort. There is no scheduled backport process.

## Operating a private instance

- Keep the server private during setup. The first completed setup creates the only owner. Use HTTPS for remote connections.
- Protect the SQLite volume and every backup. Both contain financial data. Rehearse [restoring a backup](server/README.md#backups) on a separate path.
- Use a separate session for each integration. Request read-only access unless the integration needs to write. End that session through the logout endpoint when disconnecting a client.
- [MCP](server/MCP.md) exposes ledger operations to a trusted host. The review connection requires a read-only token. The management connection uses an owner token. Enable confirmation prompts in clients that can make changes.
- Configuring a model sends relevant context to that provider for Quick Log or Ask. External agents receive the results of tools they call. Keep private ledger content out of diagnostic logs.

Report unintended disclosure, accidental duplicate writes, broken financial invariants or unintended changes through read-only interfaces. Only test instances you own or have permission to use.
