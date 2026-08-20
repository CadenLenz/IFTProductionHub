# Local development

## Setup

Install Git and the Node version declared in `.nvmrc`, then run:

```powershell
git clone https://github.com/CadenLenz/IFTProductionHub.git
cd IFTProductionHub
npm ci
npm run env:init
npm run migrate
npm run dev
```

`env:init` creates missing local environment files from examples without overwriting existing files. Review `.env.example`; use only fake/local values. Vite normally listens on `0.0.0.0:5173`; the API defaults to `127.0.0.1:3000`, although local `.env` may select port 4000. Resolve conflicts by stopping the owning process or selecting an unused API `PORT`; do not alter production settings.

Cloudflare Access is the supported production sign-in. Local authentication shortcuts exist only for automated tests and isolated development; do not deploy or document them as an operator sign-in method.

## Validation commands

```powershell
npm run typecheck
npm run test
npm run build
npm run validate
npm audit --audit-level=high
npm audit --omit=dev --audit-level=high
```

API and web workspaces also expose their own `test`, `typecheck`, and `build` scripts for focused work. Run full `npm run validate` before review.

## Windows recovery

Close editors/dev servers that hold `node_modules`, then use the guarded repository scripts:

```powershell
npm run install:clean:windows
npm run verify:windows
```

These wrap `scripts/windows-clean-install.ps1` and `scripts/windows-verify-project.ps1`. Do not recursively delete broad paths to work around EPERM.

## Demo reset

```powershell
npm run demo:seed
npm run demo:verify
npm run start:demo
npm run demo:reset -- --confirm-demo-reset
```

Reset is destructive to the recognized `.demo-data` tree only. Never point demo commands at production data.

## Production-data boundary

Never set local `MWI_DATA_DIR` or `DATABASE_URL` to a production path. Do not copy production `.env` into development. Never run demo, seed, test, cleanup, or load commands against `C:\MWI\data` or the deployed macOS data directory. If representative data is needed, add deterministic fake fixtures.
