# Academic Management System — Backend

NestJS REST API for the Muhammadan Law College academic management platform. It serves four
portals (admin, student, faculty, finance) and covers the institution's full academic and
financial lifecycle.

## Modules

- **academic** — academic years, sessions, batches, sections, semesters, progression and results.
- **people** — students, student academic history and faculty records.
- **courses-management** — course catalog, batch courses, allocations and enrollments.
- **finance** — fee plans, fee records, vouchers, payments, scholarships and reports.
- **system-settings** — institution profile, academic defaults, password and account settings.
- **initialization** — one-time, staged institutional data initialization wizard (academic
  structure, faculty, students and optional courses) with validation and chunked import.
- **auth / user** — cookie-based authentication, RBAC permissions and user management.

## Tech stack

- NestJS 11 with a modular, layered structure (controller → service → Prisma).
- Prisma ORM 7 with a split `prisma/*.prisma` schema and the PostgreSQL driver adapter.
- PostgreSQL database, class-validator DTO validation.
- JWT authentication in httpOnly cookies, CSRF protection and permission-based route policies.

## Getting started

Requirements: Node.js 20+ and a PostgreSQL database.

```bash
npm install
```

Configure `.env` (database URL, JWT secrets, admin bootstrap credentials — see `.env.example`
if present).

```bash
npx prisma migrate deploy
npx prisma generate
npm run start:dev        # development (watch mode)
```

Production build/run:

```bash
npm run build
npm run start:prod
```

## Scripts

- `npm run start:dev` — run with file watching.
- `npm run build` — regenerate Prisma client and compile to `dist/`.
- `npm run admin:credentials` — set the admin login to `ADMIN_USERNAME` / `ADMIN_PASSWORD` from `.env`.
  This is the only way to change it; with several admins, add `-- <current username>`.
- `npm run db:backup`, `db:restore`, `db:migrate` — see [docs/operations.md](docs/operations.md), which also
  covers CI, Docker, monitoring and production migrations.
- `npm test` — unit test suite.
- `npm run lint` — ESLint.
