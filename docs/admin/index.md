# ArtifactGate Admin guide

For whoever runs the ArtifactGate server (instance admins). Everyday use — sharing, comments, connecting agents — is in the **User guide**, which every user can read in the "How to use" project.

## Pages

- [Install](install.md): local install, first admin, first entity, first token
- [Configuration](configuration.md): every environment variable
- [Sign-in](sign-in.md): OIDC providers (Google, Authentik, …), email + password, mail, API tokens, `ag login`, MCP sign-in (OAuth), service accounts
- [Google groups and linked domains](google-groups.md)
- [Deployment](deployment.md): Docker, Kubernetes (Helm), rate limits, reverse proxy (paths, body size), content domain, database, file storage (local or S3), background jobs, backups, the built-in guides
- [Backup and restore](backup.md): backups, restoring, checking stored files, support bundle
- [Admin CLI](admin-cli.md): `pnpm admin …`
