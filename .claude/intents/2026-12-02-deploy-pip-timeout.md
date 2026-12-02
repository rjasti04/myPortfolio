# Intent: deploy survives a slow or stuck `pip install`

## Problem
A production deploy timed out in "Install Dependencies and Run Migrations" (8-minute step
budget) while `pip install --require-hashes -r server/requirements.txt` was on
`numpy==2.4.6`, the first deploy since Quant PR 1 added ~100 MB of wheels. The rollback
then ran and the API still failed its health check, so production was left down.

Host facts established: Amazon Linux 2023, glibc 2.34. Every pin in the runtime lock has
a wheel for glibc <= 2.34 on x86_64 and aarch64 (checked against PyPI, 63 pins), so a
source build is *not* required, but nothing in the workflow forbids one either.

## Outcome wanted
1. The host never compiles a dependency from source during a deploy or rollback.
2. A slow install is killed on the host before GitHub's step timeout fires, so no orphaned
   pip keeps the instance busy while the rollback runs.
3. The rollback always restarts the services, even if its own reinstall fails.

## Out of scope
Changing the lock, the instance type, or the order of the deploy steps; raising the job
budget. The real cause of the slowness is still unconfirmed and needs the host's logs.
