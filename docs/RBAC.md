# RBAC and API security

## Request authorization

The API uses database-backed role permissions. Every request must have a valid,
active user session, pass the CSRF origin check for unsafe methods, and match
the permissions declared on its handler. `@RequirePermissions(...)` requires
every listed permission. The global permissions guard rejects any non-public
handler that has no declared policy, so new routes fail closed by default.

Only `POST /auth/login` and `GET /` are public. All other controllers are
covered by the global guards. Authorization reads the current
`role_permissions` rows on each request; permission changes take effect on the
next request without waiting for a token refresh.

## Role and permission administration

- `GET /permissions` lists the built-in permission catalog.
- `GET /roles` and `GET /roles/:id` list roles.
- `POST /roles`, `PATCH /roles/:id`, and `DELETE /roles/:id` manage roles.
- `GET /roles/:id/permissions` reads a role's grants.
- `PUT /roles/:id/permissions` replaces a role's grants. The body is
  `{ "permissionIds": ["<permission UUID>"] }`.

These endpoints require `permission:read`, `role:read`, `role:create`,
`role:update`, or `role:delete` as appropriate. The built-in `admin` role is
seeded with the complete catalog and cannot be renamed, deleted, or have its
grants replaced. Roles with assigned users cannot be deleted. Permission names
are an application-owned catalog in `src/common/constants/permissions.ts`;
add new permission names there rather than creating arbitrary database rows.

Default student and faculty grants are documented in
`src/common/constants/role-permission-map.ts`. Re-seed after changing the
catalog or these defaults with `pnpm exec prisma db seed`; seeding synchronizes
the built-in role grants and retains grants on custom roles. Re-seeding does
not rotate an existing admin password; `ADMIN_PASSWORD` is used only when the
seed creates the admin account.

The built-in `finance` role (displayed as Finance Officer) is seeded with
billing-scoped student lookup, fee record, challan, dues, payment,
verification, reconciliation, receipt, transaction, adjustment-request, and
financial-report permissions. Approval permissions for discounts/concessions
and refunds are intentionally withheld from Finance by default so requests
can be authorized separately. Admin receives those approval permissions.
These names are RBAC policy definitions only: Finance APIs and a finance portal
route have not been implemented. Finance accounts therefore cannot use a
finance UI until that work is added.

## Password and deployment configuration

Configured student and faculty default passwords in System Settings must contain at least 8 characters. Password changes and admin resets must contain at least 8. Configure `ADMIN_PASSWORD`,
`DEFAULT_STUDENT_PASSWORD`, and `DEFAULT_FACULTY_PASSWORD` as initial values of
at least 12 characters. Faculty creation fails if the faculty default is
missing and no per-user password is supplied. New and existing student and
faculty accounts are required to change their initial/reset password at first
login. Students and faculty can change a known password from their portal by
providing the current password. Only an administrator can reset a forgotten
student, faculty, or finance password; the reset account must rotate it at next
login.

Set `CORS_ORIGIN` to the comma-separated list of trusted frontend origins.
Unsafe requests carrying the authentication cookie must include an `Origin`
from that allowlist. Keep `JWT_SECRET` private and set a short-lived
`JWT_EXPIRES_IN` appropriate to the deployment.
