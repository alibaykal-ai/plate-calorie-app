# Calorie Counter

A personal photo calorie counter for iPhone. Take a photo of your plate (or describe the meal) and Claude estimates the foods, portions, calories and macros. Meals are logged with daily, weekly, monthly and yearly averages and a stacked macro chart.

Live app: https://alibaykal-ai.github.io/plate-calorie-app/

## Install

Open the live app in Safari on iPhone and choose **Share → Add to Home Screen**. Open **Settings** (wrench, bottom bar) and paste your Anthropic API key. Tap **Test key** to check it.

Don't remove the home-screen icon to "reinstall": on iOS that wipes the app's storage. Updates arrive on their own (see below).

## Features

- **Photo or description:** take a photo, pick one from the library, or tap *Describe a meal instead* and type or dictate what you ate.
- **Review before saving:** rename items, adjust grams (calories and macros scale), add a missed item by amount, or add a note and recount. Set meal type and time.
- **Edit, Log again, Delete:** tap a saved meal on Today; Edit is also in the History day list.
- **Favorites:** tick *★ Save as a favorite* when saving, or star a saved meal later (☆ Favorite on Today, ☆ in History); Today shows the 3 favorites you use most at this time of day; *See all* opens a searchable list with meal filters (Edit there removes favorites).
- **Thumbnails** of photo meals in the meal lists.
- **Goals:** optional daily calorie target (ring, chart goal line) and protein, carbs and fat goals (Today tiles; carbs and fat turn amber past 10% over and red past 20%).
- **API cost:** Settings shows an estimate of this month's and last month's spend.
- **Updates:** when a new version is published, a *Tap to update* bar appears. Settings shows the current version.

## Data and backup

Meals live on the phone (IndexedDB). With a fine-grained GitHub token (Contents read/write on one private repo) entered in Settings, every change is backed up to `calorie-counter-backup.json` in that repo, and an empty phone restores automatically. Backing up the API key is opt-in. Settings also has file Export/Import.

## Apple Health (optional)

A web app can't write to Apple Health directly, so it hands each new meal to an iPhone Shortcut.

1. In Shortcuts, create a shortcut named exactly **Calorie Counter to Health**.
2. Add **Get Dictionary from Input** and tap Input to set it to **Shortcut Input** (a faded "Input" means it's empty), then **Set Variable** named `meal`.
3. Add **Get Dictionary Value** for key `kcal` **in `meal`**, then **Log Health Sample**: Dietary Energy, kcal, value = that Dictionary Value.
4. Repeat step 3 in the same shortcut for `protein` (Protein, g), `carbs` (Carbohydrates, g) and `fat` (Total Fat, g). Each Get Dictionary Value must read from `meal`; otherwise Shortcuts passes in the previous action's result and the value logs as 0.
5. To log at the meal's own time: add **Get Dictionary Value** for key `date` in `meal`, and set each Log Health Sample's **Date** to it.
6. In the app's Settings, tick **Send each new meal to Apple Health**.

New meals are sent on save. With *Show "Send to Health" buttons* ticked in Settings (off by default), past meals can be sent with **♥ Send to Health** (Today) or **♥ Health** (History). Edits and deletes don't change Health. Payload: `{"kcal","protein","carbs","fat","meal","date":"YYYY-MM-DD HH:MM"}`.

## Development notes

- Model: `claude-opus-5-5`, called from the browser with the user's own key.
- `vendor/anthropic-sdk.js` is the official `@anthropic-ai/sdk` (v1.14.0) bundled for the browser with esbuild.
- Release: bump `APP_VERSION` and `VERSION_DATE` in `app.js` and `CACHE` in `sw.js` together. The update bar compares the live `APP_VERSION` numerically per part (2.10 > 2.9).
- Storage keys keep the old `plate.*` prefix; don't rename them or existing data is lost.
