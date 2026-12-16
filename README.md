# PoE2 Trade Helper

PoE2 Trade Helper is built to help you buy contested items in Path of Exile 2 before another buyer gets there. It takes you straight to the selected listing’s travel button in Chrome or Edge and uses the listing’s coordinates to prepare a highlight during travel. When you reach the seller’s shop, the Windows overlay shows exactly where to click to buy the item.

[Download for Windows x64](https://github.com/Dmitryunforgiven/poe2-trade-helper/releases/latest)

## Features

- **Fast travel to the seller.** Select **Travel to Hideout** in the overlay to open the listing and focus its travel button in your browser. Click the button, press **Enter**, or bind a key for **Travel to Hideout** and **Teleport anyway?**. In the default manual mode, a fresh listing can also select its trade tab without bringing the browser window to the foreground.
- **Shop highlight ready as you travel.** If the listing includes grid coordinates, the helper prepares the highlight as soon as you trigger travel. A red outline marks the item’s clickable area in Ange’s shop for five seconds once the game is in focus. The asking price appears above the outline, or below it near the top edge. If the price is unavailable, only the outline appears.
- **Optional auto-teleport.** Set an inclusive maximum for Exalted, Divine and Chaos Orbs separately on each tab. The helper uses the listing’s asking price without modifying site filters or sending extra trade requests. The matching Windows native host must confirm that Chrome or Edge is in the foreground before each click. Losing focus cancels queued clicks. A missing or late confirmation (200 ms or more) skips the click. Set a fixed or random delay and a minimum interval between clicks. **Do not disturb** temporarily pauses automatic actions across the browser profile’s trade tabs.
- **One feed for multiple searches.** Each enabled trade tab gets a collapsible group with a filter summary and an optional custom name. Start or stop Live Search and clear individual groups from the overlay. Move, resize, or adjust the opacity of the feed to fit your game layout.
- **Item previews at a glance.** See the asking price, gold fee, and listing age. Hover over a listing to see the item card with artwork, properties, modifiers, and, when available, modifier tiers and weapon stats. Unavailable listings drop out of the feed, and listings expire after 60 seconds.

## Install and start Live Search

You need Windows x64, Chrome or Edge, and an account on the new PoE2 Trade site.

1. Download the release ZIP and extract it to a permanent folder.
2. Open `chrome://extensions` or `edge://extensions`, enable **Developer mode**, and use **Load unpacked** to select the extracted `extension` folder. The extension appears as **PoE2 Live Travel**.
3. Copy the extension ID shown by the browser. Run `overlay/Poe2GridOverlay.exe`, paste the ID, and click **Connect Chrome and Edge**. Repeat this step if the extension ID or executable path changes.
4. Sign in to [PoE2 Trade](https://pathofexile2.com/trade/search/poe2), open a search using the English interface, turn on **Enable on this tab** in the extension popup, then start **Live Search** on the trade page. Repeat for each search you want in the feed.
5. In the Windows app or its tray menu, turn on **Show Recent Listings**.

Use **Enable all Live Search tabs** in the extension menu to enable the helper on all currently open Live Search tabs across this browser profile. New activations use manual mode. Tabs already enabled keep their settings. When all are enabled, **Disable all Live Search tabs** turns off the helper and auto-click without stopping the searches. Other trade tabs keep their settings.

To update, quit the overlay from its tray menu, extract the new release over the existing files, reload the browser extension, and reopen the overlay. If the browser asks for access to `pathofexile2.com`, grant it. Enable the trade tabs again after reloading the extension.

Keep Live Search sound enabled for faster tab switching. Any new audio on an enabled Live Search tab can select it within its browser window. New rows still trigger selection when alerts overlap or sound is off. Automatic selection never raises a background window. A gold outline shows which button has keyboard focus. Sound alone cannot trigger a purchase or identify an item.

## Set price limits

In the extension popup or **Recent Listings** settings, select the trade tab and enter positive whole numbers. **Save limits** stores them for that tab in the current browser session. Blank currencies are skipped. With a Divine limit of 20, a listing at 20 Divine qualifies and one at 21 does not. There is no currency conversion. Missing or unsupported prices never trigger automatic travel.

Turn on **Auto-teleport** separately when ready. Turning it off keeps the limits. Clearing and saving all three fields turns it off too. Price limits apply only to automatic travel. You can still see and manually select any listing. The Windows overlay must be connected and the trade tab must be in the foreground.

## Set up the shop highlight

1. Open Ange’s shop grid with PoE2 in windowed or borderless mode.
2. In the Windows app, click **Calibrate grid**. Align and resize the frame to match the shop grid (12 × 12 by default), then click **Save grid**.
3. Click **Test highlight** and switch back to the game. Recalibrate if you change the game resolution, UI scale, or grid size.

If listings stop appearing, use **Reconnect trade tabs** and **Check overlay connection** in the extension popup.

## Record a diagnostic log

Open the extension popup, expand **Diagnostics**, and check **Log events across all trade tabs**. Reproduce the issue, then choose **Download log** to save a JSON file. The log shows tab activation, keyboard actions, listing detection, focus attempts, auto-click decisions and demand confirmation. It records key categories and modifiers without capturing typed text or account details. Chrome keeps the latest 1,500 events for the current browser session. **Clear log** clears the current session’s recording.

Before enabling auto-click, review the [Grinding Gear Games Terms of Use](https://pathofexile2.com/legal/terms-of-use-and-privacy-policy).

## Offline tests

See the [scenario matrix and expected results](tests/SCENARIOS.md). Run the browser simulations with `node --test tests/scenarios.test.cjs tests/races.test.cjs`. For the full Windows suite, use `node tests/run.cjs path/to/Poe2GridOverlay.exe` with the matching build or `node tests/run.cjs` with .NET 9 and restored win-x64 dependencies.
