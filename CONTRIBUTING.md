# Helping with MotoNav

Thank you for wanting to help. MotoNav is built by one rider, so small and
clear beats large and clever.

## Bugs and wishes

Open an issue. For a bug, say what you did, what happened, what you expected,
and the phone and browser. A screenshot of the map helps. Never put an invite
link, a password or your home address in an issue.

Something that could let one rider see another rider's data is a security
problem: write to info@motonav.app instead of opening an issue.

## Code

1. For anything bigger than a small fix, open an issue first so we agree on
   the shape before you spend the time.
2. Keep a pull request to one thing.
3. `npx tsc --noEmit` and `npx next build` must pass in `app/`.
4. Say in the pull request how you tested it: which screen, which route.
5. Text in the app is plain and short, and says only what the app really does.

## Rules of the road

- No advertising, no tracking, no outside statistics service. Rider data is
  not sold.
- Nothing that sends a rider's position anywhere it does not have to go.
- A rider on the move must never need to read small text or hit a small
  button.

## Licence of your work

By sending a pull request you agree that your work is licensed under the
GNU Affero General Public License, version 3 or later, like the rest.
