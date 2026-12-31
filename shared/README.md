# shared/

Framework-free TypeScript that more than one application needs to agree on
(ADR-039). No React, no CSS, no UI, no npm dependency, and no import from an
app or from `frontend/`.

| Folder | Holds |
| :--- | :--- |
| `api-client/` | The API address (ADR-008), readable errors |
| `auth/` | Token storage, refresh rotation under the shared lock, the account endpoints, what follows each sign-in answer, permissions |
| `types/` | Wire types, matching `server/schemas/` |
| `utils/` | Clipboard, timing |

The storage keys (`rj_access_token`, `rj_refresh_token`), the Web Lock name
(`rj-auth-refresh`) and the `auth-changed` event are a contract with
`frontend/` and `apps/quant/`: every page on the origin reads the same session.
Changing one signs people out or breaks the refresh in another tab.

It is source, not a package. Each app compiles what it imports. Relative
imports carry their `.ts` extension so Node can run the tests directly:

```bash
node --test shared/tests/*.test.ts
```
