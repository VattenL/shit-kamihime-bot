# Kamihime Ability Bypass — v1.7.0

Two big changes this patch: **ability priority rework** and **auto reload**.

## Ability Priority Rework
The bot now picks abilities the same way the game's own Auto button does, instead of firing them in a fixed order off a list it built at the start of the turn.

- Correct priority order — blue, green, yellow, red, black, white, with cooldown-reset skills last (they were ranked too high before).
- Skips anything sealed, on cooldown, or not usable yet instead of throwing it away on a failed cast.
- Heals and revives finally target a real ally. They used to be fired at nobody and wasted, which is why fights you should win were coming down to luck.
- Re-checks everything after every single cast, so it reacts to what actually happened instead of following a stale plan.

## Auto Reload
The bot now cleans up after a fight by itself.

- **Win** — leaves the battle automatically and heads back.
- **Lose** — sends a support request first, then leaves.
- Reloading mid-fight no longer breaks it. Before, a reload left the bot sitting there doing nothing for the rest of that battle. Now it stops cleanly and picks right back up.

## Notes
- No extra requests and no faster spam — it actually sends slightly fewer than the old version.
- Burst is still forced on every attack.
- Turns can run a bit longer now, since cooldown-reset skills correctly let more abilities fire.
