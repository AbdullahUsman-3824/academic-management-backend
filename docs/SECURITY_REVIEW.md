# Security review

Review date: 2026-12-05

## Controls added in this change

- Global JWT authentication and database-backed permission authorization.
- Deny-by-default permission policy: each route declares permissions, except
  the login route and root status page.
- Separate self-service permissions from administrator-wide student, faculty,
  enrollment, and result reads.
- CSRF origin validation for unsafe requests authenticated by the session
  cookie.
- Account checks on every JWT request, including inactive student/faculty
  profiles.
- Admin APIs for roles and role-permission assignment, with the built-in admin
  role protected from deletion, renaming, and grant replacement.
- Built-in Finance role and least-privilege finance permissions, with approval
  grants separated from adjustment/refund request grants.
- Permission seed synchronization so removed built-in grants do not remain in
  the database.
- Submitted assessments reject mark writes; assessment row claims serialize
  mark changes against submission.
- Password minimum of 12 characters for account creation/defaults and 8 for password changes/resets;
  removed the weak hard-coded faculty password and seed credential output.
- User lookups no longer return password hashes. Faculty creation debug output
  that contained personal identifiers was removed.
- Login failures use the same response for unknown, incorrect, and inactive
  accounts. The frontend clears cached API data on account changes.

## Remaining deployment work

- Add shared-store login rate limiting at the API gateway or with a distributed
  limiter. This repository has no shared rate-limit store, so an in-memory
  limiter would not protect multi-instance deployments.
- Add and configure HTTP security headers (for example through Helmet) at the
  API edge or application. They are not currently configured here.
- Student accounts still use one configured default password. Until the
  product has per-user invitation or forced-password-change flows, use a
  high-entropy secret, communicate it securely, and rotate it after provisioning.
- JWTs are stateless. Clearing the cookie on logout does not revoke a copied
  token; a copied token remains usable until expiry. Use a short token lifetime
  or introduce server-side sessions/token-version revocation for deployments
  that require immediate logout or password-change revocation.
- Excel imports cap compressed upload size at 5 MB but do not impose explicit
  worksheet row/cell limits. Consider row and decompressed-workbook limits if
  imports are exposed beyond trusted administrators.
- Run dependency vulnerability scanning in CI and keep runtime dependencies
  patched. No online package audit was performed as part of this review.

## Verification performed

- Confirmed every HTTP route has a permission policy or an explicit public
  marker.
- Backend TypeScript type-check and ESLint completed successfully.
- Frontend Vite production build completed successfully. Vite reported the
  main JavaScript chunk exceeds 500 kB; this is a performance warning.
- Tests were not run.
