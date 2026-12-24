# Retired: persist-credentials: false needs a new login before a push
- lifecycle: retirement
- culprit-id: novel:persist-credentials-blanket-rule-breaks-push-steps
- rung: r3
- landed: 2026-08-15
- at: 2026-12-24
- plugin-version: 0.41.5
- reason: scripts/validate.mjs enforces it and ran green on 2026-12-24
