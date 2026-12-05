# Security policy

pi-freehand runs inside pi and lets a model run shell commands with your permissions. The README's
[Security](README.md#security) section explains what that means and how to bound it.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem. Report it privately through
[GitHub's private vulnerability reporting](https://github.com/seandavi/pi-freehand/security/advisories/new).
Include what you ran, what happened, and what you expected. You should hear back within a week.

In scope: anything in this repository, for example a way for command output to make the extension under-count
spending, bypass `PI_FREEHAND_BUDGET_HARD` or `PI_FREEHAND_MAX_DEPTH`, or leak data. Problems in pi itself belong
with pi's maintainers; problems in Freehand belong with [microsoft/FreeHand](https://github.com/microsoft/FreeHand/security).

Only the latest commit on `main` is supported.
