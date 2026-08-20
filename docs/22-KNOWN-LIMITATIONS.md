# Known limitations

- Single-node Node/SQLite deployment; no multi-node write coordination or automated failover.
- Rate limiting is process-local.
- No centralized SIEM or application-owned alerting.
- No external secret-manager integration.
- PDFs are validated but not malware-scanned or content-disarmed.
- Off-host backup copying is an operational step.
- Cloudflare, tunnel, DNS, and TLS correctness are deployment-specific.
