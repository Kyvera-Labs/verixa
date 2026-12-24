# CLI Reference

The `verixa` command line tool (`apps/cli`) lets an operator do routine admin
work from a terminal, and lets scripts consume the same results as JSON. It is a
thin client over `@verixa/sdk`: every command makes the corresponding SDK call
and prints the result.

> **Status.** This page documents the admin command set (`users`, `roles`,
> `orgs`). The CLI scaffold is deliberately minimal: configuration comes from
> flags and environment variables only, and there is no login or stored-credential
> flow. Those belong to the CLI scaffold, auth and configuration work, which is a
> separate roadmap item.

## Configuration

| Setting      | Flag        | Environment      | Notes                                                                                                          |
| ------------ | ----------- | ---------------- | -------------------------------------------------------------------------------------------------------------- |
| API base URL | `--api-url` | `VERIXA_API_URL` | Required. `http` or `https`.                                                                                   |
| Bearer token | none        | `VERIXA_TOKEN`   | Sent as `Authorization: Bearer ...`. Never a flag, so it does not appear in shell history or process listings. |
| Caller id    | `--user-id` | `VERIXA_USER_ID` | Sent as `x-user-id`, the interim principal header the RBAC admin routes read today.                            |
| Organization | `--org-id`  | `VERIXA_ORG_ID`  | Sent as `x-organization-id`.                                                                                   |

## Output

Every command takes `--output table` (default) or `--output json`. Results go
to stdout and nothing else does, so `verixa users list --output json | jq` is
safe. Errors and prompts go to stderr. Table cells have control characters
stripped, so a hostile value returned by the server cannot inject terminal
escape sequences.

## Exit codes

| Code | Meaning                                                        |
| ---- | -------------------------------------------------------------- |
| 0    | Success                                                        |
| 1    | Request failed (server error, validation, network)             |
| 2    | Usage error: bad flag, missing argument, declined confirmation |
| 3    | Not authenticated (HTTP 401)                                   |
| 4    | Permission denied (HTTP 403)                                   |

## Admin commands

### Users

```bash
verixa users list [--limit <n>]
verixa users create --email <email>
verixa users disable <user-id> --confirm
```

### Roles

```bash
verixa roles list                       # roles
verixa roles list --user <user-id>      # a user's assignments
verixa roles assign <user-id> --role <role-id> [--organization <org-id>]
verixa roles revoke <assignment-id> --confirm
```

`roles revoke` takes an **assignment id** (from `roles list --user`), not a
user and role. The server deletes exactly one grant, so a typo cannot strip a
user of a role they hold through another assignment.

### Organizations

```bash
verixa orgs list [--limit <n>]
verixa orgs create --name <name>
```

### Example

```console
$ export VERIXA_API_URL=https://verixa.example.com VERIXA_USER_ID=admin-1 VERIXA_ORG_ID=org-1
$ verixa roles list
ID          NAME    DESCRIPTION  ISSYSTEMROLE
----------  ------  -----------  ------------
role-admin  admin   Everything   true
$ verixa users disable user-9
Refusing to disable user user-9 without confirmation. Re-run with --confirm.
$ echo $?
2
```

## Destructive commands

`users disable` and `roles revoke` require `--confirm`, or an interactive `y`
at a prompt when stdin and stderr are terminals. With neither, they refuse and
send nothing. We refuse rather than defaulting to "yes" in a non-interactive
shell, because a pipeline that proceeds silently is the accident the flag
exists to prevent.

## Permissions: the server decides

`--confirm` is a guardrail against typos and pasted commands, **not a security
control**. A script can always pass it. The CLI makes no authorization decision
of its own and has no privileged mode: it sends the caller's credentials and
shows whatever the server answers. A caller without `roles:write` who runs
`verixa roles assign ... ` gets exit code 4 and the server's refusal, with or
without `--confirm`. The integration tests (`apps/cli/src/cli.spec.ts`) cover
this denied path for every write command.

We rejected checking permissions client-side before sending ("fail fast"). It
would be a second copy of the policy that drifts from the real one, and it would
suggest the CLI is a place where access is enforced when it is not.

## What the API serves today

| Command group | Endpoint                                                                     | Served by the API today                                                  |
| ------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `roles`       | `/admin/roles`, `/admin/users/:id/roles`, `/admin/user-role-assignments/:id` | Yes (`packages/authorization/interface/admin-roles.routes.ts`)           |
| `users`       | `/v1/identity/users`, `/v1/identity/users/:id/disable`                       | **No.** SDK path and CLI are ready; the HTTP routes are a separate item. |
| `orgs`        | `/v1/identity/organizations`                                                 | **No.** Same as above.                                                   |

The `users` and `orgs` paths are overridable in the SDK resource options, so
the CLI follows whatever the routes are finally named. Until they exist, those
commands exit with code 1 and the API's 404.
