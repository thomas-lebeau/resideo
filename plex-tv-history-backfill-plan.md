# Plex TV Watch History Backfill Plan

Source file: [`plex-tv-history.json`](./plex-tv-history.json)  
Exported: `2026-12-20`

## 1. Export Audit

- **Total episode events**: `358` (all under Plex user `tlebeau`)
- **Unique show titles**: `31` (really `30` — `"Futurarma"` is a typo for `"Futurama"` on 1 episode)
- **Date range**: `2021-01-31T16:22:28Z` → `2026-12-20T00:23:32Z`
- **Missing external IDs**: `357 / 358` entries have empty `externalIds` (`guids: []`) because those episodes were removed from the Plex library after watching. Only `Succession S02E02` still had `imdb`/`tvdb`/`tmdb` IDs in Plex. Every entry still has `show.title`, `episode.season`, `episode.episode`, `episode.title`, `episode.originallyAvailableAt`, and `occurredAt`.
- **Duplicate episode watches**: `9` episodes appear twice in Plex history (see table below).
- **Bulk-marked show in Plex**: `Years and Years` has all 6 episodes timestamped within 1 second (`2021-01-31T19:24:53Z`–`54Z`), likely marked as watched in bulk in Plex.

### Duplicate Entries to Deduplicate

| Episode | First `occurredAt` | Second `occurredAt` |
|---|---|---|
| WandaVision S01E01 | `2021-01-31T16:22:28.000Z` | `2021-01-31T16:22:34.000Z` |
| Rick and Morty S05E01 | `2021-06-23T06:09:20.000Z` | `2021-06-24T06:55:18.000Z` |
| Attack on Titan S01E07 | `2021-09-18T18:02:29.000Z` | `2021-09-18T18:28:27.000Z` |
| Foundation (2021) S01E07 | `2022-01-03T19:30:39.000Z` | `2022-01-03T21:53:20.000Z` |
| The Bureau S04E01 | `2025-01-23T22:15:35.000Z` | `2025-01-25T21:05:56.000Z` |
| Andor S01E02 | `2025-08-06T20:38:54.000Z` | `2025-08-06T21:18:22.000Z` |
| Andor S01E03 | `2025-08-06T21:16:26.000Z` | `2025-08-06T21:18:49.000Z` |
| Drops of God S02E06 | `2026-03-15T22:22:03.000Z` | `2026-03-15T23:03:33.000Z` |
| Ted Lasso S04E02 | `2026-09-24T21:04:16.000Z` | `2026-09-25T20:09:14.000Z` |

---

## 2. Safe Backfill Strategy

### Step 1: Clean & Enrich Locally (Before Touching Aftershow)
1. **Fix title typo**: normalize `"Futurarma"` → `"Futurama"`.
2. **Deduplicate**: collapse the 9 duplicate episode entries (keep the earliest `occurredAt` per `show + season + episode`, or latest if you prefer).
3. **Resolve show external IDs**: since there are only 30 unique shows and 357/358 lack `externalIds`, map each of the 30 show titles to its TMDb/IMDb/TVDb ID once so Aftershow doesn't have to guess from titles (especially titles like `"The Bureau"` / *Le Bureau des Légendes*, `"ORELSAN : Montre jamais ça à personne"`, `"PLUR1BUS"`, `"Foundation (2021)"`, `"The Equalizer (2021)"`, `"The Climb (2023)"`, `"The Studio (2025)"`, `"Paradise (2025)"`).

### Step 2: Safe Upsert Rules in Aftershow
To safely fix episodes that were manually marked completed this week without creating duplicates or clobbering legitimate dates:

- **Unique key**: `(user_id, show_id, season, episode)` (never insert a second watch row for the same episode during backfill).
- **If episode is NOT marked watched**: insert with `watched_at = event.occurredAt` and `source = "plex"`.
- **If episode IS already marked watched**:
  - Only overwrite `watched_at` when **both**:
    1. The existing watch was manually marked during setup/testing (e.g. `source = "manual"` or `watched_at >= <start of this week>`), **and**
    2. `event.occurredAt < existing.watched_at` (the Plex watch date is earlier than the manual date).
  - Otherwise leave the existing record untouched.
- **Side effects**: disable notifications/webhooks/streaks triggers during backfill if Aftershow has any.

### Step 3: Dry-Run → Canary → Full Backfill
1. **Dry-run diff**: run against Aftershow in read-only/preview mode and inspect:
   - Episodes to **insert** (count + sample)
   - Existing episodes whose **`watched_at` will be updated** (`oldDate → newDate`)
   - Any **unmatched** shows or episodes
2. **1-show canary**: backfill a single show that you manually marked this week (e.g. `Severance` or `Succession`) and confirm in the Aftershow UI/DB that:
   - Dates changed from this week's manual date to the real Plex dates
   - No duplicate rows were created
   - Show completion status is preserved
3. **Full backfill**: send the remaining shows in batches of ~50 events, recording any failed or unmatched items.

---

## 3. All Shows in `plex-tv-history.json`

| # | Show Title | Episodes | First Watched (UTC) | Last Watched (UTC) | Has Plex IDs |
|---:|---|---:|---|---|---|
| 1 | WandaVision | 10 | `2021-01-31` | `2021-03-06` | No |
| 2 | Years and Years | 6 | `2021-01-31` | `2021-01-31` | No |
| 3 | Futurama | 24 | `2021-02-01` | `2023-09-05` | No |
| 4 | Cowboy Bebop | 11 | `2021-02-07` | `2021-02-27` | No |
| 5 | What We Do in the Shadows | 1 | `2021-04-18` | `2021-04-18` | No |
| 6 | Who Is America? | 7 | `2021-04-28` | `2022-01-01` | No |
| 7 | The Equalizer (2021) | 5 | `2021-05-02` | `2021-05-05` | No |
| 8 | Rick and Morty | 50 | `2021-06-23` | `2026-07-28` | No |
| 9 | Attack on Titan | 59 | `2021-09-18` | `2022-02-03` | No |
| 10 | Doom Patrol | 1 | `2021-09-24` | `2021-09-24` | No |
| 11 | Adventure Time | 2 | `2021-10-10` | `2021-10-10` | No |
| 12 | Star Trek: Discovery | 3 | `2021-11-27` | `2021-12-03` | No |
| 13 | ORELSAN : Montre jamais ça à personne | 6 | `2021-12-18` | `2021-12-18` | No |
| 14 | Foundation (2021) | 11 | `2022-01-01` | `2022-01-05` | No |
| 15 | The Orville | 5 | `2022-08-01` | `2022-08-21` | No |
| 16 | The Climb (2023) | 2 | `2023-01-17` | `2023-01-28` | No |
| 17 | The Last of Us | 1 | `2023-01-28` | `2023-01-28` | No |
| 18 | Futurarma *(typo → Futurama)* | 1 | `2023-08-04` | `2023-08-04` | No |
| 19 | The Bureau | 50 | `2024-12-22` | `2025-02-16` | No |
| 20 | Severance | 10 | `2025-02-17` | `2025-03-23` | No |
| 21 | The Studio (2025) | 10 | `2025-05-04` | `2025-05-29` | No |
| 22 | Paradise (2025) | 13 | `2025-05-12` | `2026-03-30` | No |
| 23 | Andor | 18 | `2025-08-05` | `2025-09-09` | No |
| 24 | Peacemaker | 2 | `2025-08-30` | `2025-08-30` | No |
| 25 | PLUR1BUS | 4 | `2026-03-01` | `2026-03-02` | No |
| 26 | Drops of God | 16 | `2026-03-04` | `2026-03-16` | No |
| 27 | The Mandalorian | 5 | `2026-08-02` | `2026-08-05` | No |
| 28 | Lanterns | 2 | `2026-08-21` | `2026-08-26` | No |
| 29 | Star Trek: Strange New Worlds | 3 | `2026-08-27` | `2026-08-27` | No |
| 30 | Ted Lasso | 11 | `2026-09-24` | `2026-10-15` | No |
| 31 | Succession | 9 | `2026-11-20` | `2026-12-20` | Partial (1/9) |
