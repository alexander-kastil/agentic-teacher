![Class Teacher](../icon.png)

# Track your progress

The **Progress** view reads `.work/agentic-teacher/log/progress.json`, which the mod rewrites after every gate verdict:

- One node per profile with how many of its rules you mastered.
- Under it every rule you were held for: the number of holds and the passes since the last hold.
- A check icon marks a mastered rule: it passed often enough in a row (`masterAfter`, default 3). Its violations are now notes, not holds.

A new hold for a rule resets its passes and takes the check away again.
