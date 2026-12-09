<!-- bmad:context -->
<!-- Verified 2026-12-09 against 269421e. Managed by bmad-project-context; edits inside this block are replaced on refresh. Keep anything you want preserved outside the markers. -->

## famidoc-backend

FamiDoc backend API built with NestJS, TypeScript (`ES2023`/`nodenext`), and Prisma `6.19.3` on PostgreSQL. Shared domain terminology lives in `../GLOSSARY.md`; sequence and deployment docs live in `docs/`.

## Policy

- Never push directly to `main` or `dev`; commit and push only on branch `hungpx`.
- Never hand-edit `dist/` or applied `prisma/migrations/`; generate new migrations through Prisma.

## Where things are

- App bootstrap and global HTTP pipeline (`ValidationPipe`, `TransformResponseInterceptor`, `StandardApiResponseFilter`): `src/main.ts`
- Centralized error codes and exceptions: `src/core/constants/error-codes.constant.ts`, `src/core/exceptions/api.exception.ts`
- Auth and RBAC guards: `src/core/auth/jwt-auth.guard.ts`, `src/core/auth/roles.guard.ts`
- API sequence map and deployment guide: `docs/nam-api-sequence-map.md`, `docs/deployment/dokploy-ghcr-setup.md`

## Running and verifying

- Requires Node `24` (`^24.15.0` in `package.json`, `24.22.1` in `.nvmrc`).
- Run `npx prisma generate` before `lint`, `test`, or `build` whenever `prisma/schema.prisma` changes or `@prisma/client` types are missing.
- `npm run lint` runs `oxlint --type-aware` (not ESLint); `npm test` runs Jest with `node --experimental-vm-modules`.
- Do not run `test:db`, `export:openapi`, `audit:apis`, or `user:password` in `package.json` — their target files in `scripts/` do not exist.
- Dev Postgres is already running on the server (no local DB startup needed before `npm run test:e2e`); use `orca-cli` to open a terminal tab for running/controlling the server, or ask the user to start it.

## Conventions that differ from defaults

- Access the database only through `PrismaService` (`src/core/database/prisma.service.ts`); never instantiate `PrismaClient` directly.
- Return unified error JSON (`{ success: false, code, data: null, meta: null, error: { title, errorCode, detail, instance, invalidParams, conditions }, timestamp, requestId }`) without `error.type` or a generic root `message`.
- Write all error messages in 100% Vietnamese: `422` DTO validation in `invalidParams[].message`, `400`/`409` business rules in `conditions`, and Prisma `P2002`/`P2003`/constraint errors in `src/core/filters/standard-api-response.filter.ts`.
- Declare every `errorCode` in `src/core/constants/error-codes.constant.ts` and throw `BaseApiException` (from `src/core/exceptions/api.exception.ts`) instead of raw `HttpException` strings.
- `JwtAuthGuard` blocks `PENDING` users and `HEALTHCARE_FACILITY` users whose `verificationStatus !== 'ACTIVE'` unless `@AllowOnboarding()` is applied.

<!-- /bmad:context -->
