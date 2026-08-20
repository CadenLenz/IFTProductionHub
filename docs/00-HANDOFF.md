# Maintainer handoff

MWI is a single-node manufacturing workspace for controlled documents, production execution, QC/IPQC, acknowledgements, and active-labor analytics.

Repository: [CadenLenz/IFTProductionHub](https://github.com/CadenLenz/IFTProductionHub).

Start here:

- [Architecture](02-ARCHITECTURE.md)
- [Local development](03-LOCAL-DEVELOPMENT.md)
- [Configuration](05-CONFIGURATION.md)
- [Authentication and roles](06-AUTHENTICATION-AND-ROLES.md)
- [Document workflows](07-DOCUMENT-WORKFLOWS.md)
- [Production deployment](04-PRODUCTION-DEPLOYMENT.md)
- [Backup and restore](13-BACKUP-AND-RESTORE.md)
- [Google Cloud setup](14-GOOGLE-CLOUD-SETUP.md)
- [Cloudflare setup](15-CLOUDFLARE-SETUP.md)
- [Testing](17-TESTING.md)
- [Release process](18-RELEASE-PROCESS.md)
- [Troubleshooting](16-TROUBLESHOOTING.md)

Production uses Node 24, SQLite, private server-side PDF storage, and Cloudflare Access. The system LaunchDaemon starts the compiled application with an absolute Node path; operators do not start Node manually. Persistent data belongs beneath `MWI_DATA_DIR`, outside replaceable release code. Always back up the database and artifacts as one set.
