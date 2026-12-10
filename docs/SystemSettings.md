# System Settings

Apply the `20261210120000_system_settings` Prisma migration, then run the normal idempotent database seed. Existing values are retained. On first seed, the legacy `DEFAULT_PROGRAM_DURATION`, `DEFAULT_SECTION_CAPACITY`, and `MAX_ALLOCATIONS_PER_FACULTY_PER_SESSION` environment variables are copied as initial values when valid; otherwise application defaults are used.

The API is available under `/system-settings` and uses existing RBAC permissions `system_settings:read` and `system_settings:update` (the admin role receives these through the existing permission seed).

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/system-settings` | Settings grouped by category |
| GET | `/system-settings/category/:category` | One category |
| GET | `/system-settings/:key` | One non-sensitive setting |
| PATCH | `/system-settings/:key` | Update one setting with `{ "key": "...", "value": ... }` |
| PATCH | `/system-settings/bulk` | Transactional grouped update with `{ "settings": [{ "key": "...", "value": ... }] }` |
| GET | `/system-settings/audit-logs` | Latest 200 changes; password values are masked |

Default student and faculty passwords are ordinary settings strings. Only the administrator role can retrieve or change them; category and general settings requests from other roles mask them. Audit values are always masked. The student/faculty account creation paths still hash the actual password with Argon2 before writing Users rows. Legacy `DEFAULT_STUDENT_PASSWORD` and `DEFAULT_FACULTY_PASSWORD` values are copied as initial strings by the seed when present, then can be removed after verifying the settings records.

`JWT_EXPIRES_IN` is superseded for newly issued sessions by `security.sessionExpiryMinutes`; existing tokens keep their issued expiry. `DEFAULT_PROGRAM_DURATION`, `DEFAULT_SECTION_CAPACITY`, and `MAX_ALLOCATIONS_PER_FACULTY_PER_SESSION` remain as first-seed/bootstrap compatibility inputs and can be removed after the setting rows have been initialized.

Duplicate faculty allocations remain prohibited by backend validation and the existing database unique constraint; no setting is exposed to change that behavior. The legacy duplicate-allocation setting row is deleted by the `20261210130000_remove_duplicate_allocation_setting` migration. Institution logo remains available to existing display integrations but cannot be edited or uploaded until shared file storage is implemented. `GET /system-settings/public/institution` returns only non-sensitive institution configuration for authenticated and unauthenticated application branding; it never returns account passwords.

Institution configuration is consumed by the application shell, login screen, dashboards, finance screens, and printable fee challans. The frontend refreshes public institution configuration every 30 seconds and when the browser regains focus. The configured timezone and date format drive displayed dates; the configured currency drives financial display formatting. Existing database timestamp storage and fee amount storage conventions are unchanged. Printable challans read branding and regional settings at generation time.
