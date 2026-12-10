# PoE2 Trade Helper

PoE2 Trade Helper combines a Chromium extension with a Windows overlay for Path of Exile 2 Live Search. It brings listings from multiple trade tabs into one feed and highlights the selected item's cell in the seller's shop.

[Download the latest Windows x64 release](https://github.com/Dmitryunforgiven/poe2-trade-helper/releases/latest)

## Install on Windows

You need Windows x64, Chrome or Edge, and an account that can access PoE2 Trade.

1. Download the Windows x64 ZIP from the latest release and extract it to a permanent folder. The ZIP contains `extension`, `overlay`, and this guide.
2. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge. Turn on **Developer mode**, select **Load unpacked**, and choose the extracted `extension` folder.
3. Copy the extension ID shown by the browser. Run `overlay/Poe2GridOverlay.exe`, paste the ID into the app, and click **Connect Chrome and Edge**. If the ID or executable path changes, repeat this step.
4. Open a PoE2 trade search. In the extension popup, turn on **Enable on this tab**, then start **Live Search** on the trade page. Repeat this for each tab you want to monitor.
5. In the Windows app or system tray menu, turn on **Show Recent Listings**. Use **Start Live** and **Stop Live** in the group headers to control searches from the overlay.

### Update

1. Use **Quit** in the overlay's tray menu, then extract the new release into the same folder and replace the files.
2. Reload the extension from the browser's extensions page and launch the updated overlay.
3. Re-enable the trade tabs you want to monitor. Per-tab settings survive ordinary trade page reloads and reset when the extension reloads. The travel key, timing, and pause settings are stored in the browser profile.

## Use the listing feed

- Each enabled tab has its own collapsible group with a filter summary. Use **Settings** or the extension popup to give similar searches distinct names. **Clear tab** clears that group's current listings while its search continues running.
- Each row shows the price, gold fee, and age. Hover anywhere on a row to see the item card with artwork, properties, modifiers, and weapon metrics when available. Modifier tiers appear next to their stats, including combined tiers such as **P2 + P3**.
- Listings appear as soon as the extension receives their data. **Travel to Hideout** becomes available when the site enables its action. The feed removes unavailable listings and expires entries after 60 seconds.
- Drag the feed by its title and resize it from the bottom-right corner. Right-click the list to adjust opacity. Drag the **Settings** window by its title.

### Manual travel and keyboard shortcuts

Manual mode is the default. A fresh listing can activate its trade tab in the background while you keep playing. The browser window stays in its current position. When you return to that window, the extension focuses **Travel to Hideout**. You can also select **Travel to Hideout** on a row in the overlay to open its listing in Chrome or Edge for review.

Click the focused website button or press **Enter** to travel. To add a single-key shortcut, open the extension popup, choose **Travel key → Set key**, and press your preferred key. The shortcut works on **Travel to Hideout** and **Teleport anyway?** when the respective button is focused in the active trade tab. Use **Clear** to remove the custom key.

### Automation and pause

**Auto-click** is a per-tab setting and runs only while the matching tab and its browser window are active. The delay range and cooldown apply across that browser profile. **Do not disturb** pauses automatic actions across the profile's trade tabs. Use a preset duration or select **Resume** to end the pause early. The overlay and extension popup share the timing and pause settings.

Review the site's terms before enabling automation. [Grinding Gear Games Terms of Use](https://www.pathofexile.com/legal/terms-of-use-and-privacy-policy)

## Calibrate the shop highlight

1. Run PoE2 in windowed or borderless mode and open Ange's shop grid. The default grid size is **12 × 12**.
2. In the Windows app, click **Calibrate grid**. Drag the calibration frame by its toolbar and resize it until the lines match the shop grid. Click **Save grid**.
3. Click **Test highlight** and switch back to the game. With the default grid, the test frame covers the fifth column and the bottom four rows.

When the trade response includes shop coordinates, a bright red frame marks the cell for five seconds from its first appearance over the focused game. Recalibrate after changing the game resolution, UI scale, or grid size.

## Troubleshooting

| What you see | What to check |
| --- | --- |
| No overlay window | Turn on **Show Recent Listings** in the app or the tray menu. |
| The overlay is open and the feed is empty | Enable the extension on a trade tab and start **Live Search**. Use **Reconnect trade tabs** in the extension popup to reattach open tabs. |
| The browser cannot connect to the overlay | Keep the Windows app running, register the current extension ID and executable path, then use **Check overlay connection** in the popup. |
| The travel key has no effect | Return to the active trade tab and focus **Travel to Hideout** or **Teleport anyway?**. Then press the key shown under **Travel key** in the extension popup. |
| The highlight is in the wrong cell | Check the grid size and run **Calibrate grid** again. |

## Build and test from source

Requirements are Windows x64, the .NET 9 SDK, and Node.js 22 or later. Load the repository's `extension` directory as an unpacked extension for browser development.

```powershell
dotnet publish overlay/Poe2GridOverlay.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:EnableCompressionInSingleFile=true -p:DebugType=None -o dist/overlay
node tests/check-live-travel.cjs
node tests/check-overlay.cjs
```

The Windows app and extension exchange listing data locally through Native Messaging. The extension reads listing data already loaded by the trade page. Item art for the hover card comes from the trade site's image servers.

### Publish a release

Update both `extension/manifest.json` and `overlay/Poe2GridOverlay.csproj`. Commit the changes, build and test that commit using the commands above, then package the extension, executable, and README at the ZIP root. Push the commit and its version tag before creating the release.

```powershell
$version = (Get-Content extension/manifest.json -Raw | ConvertFrom-Json).version
$stage = "dist/release-v$version"
$asset = "dist/poe2-trade-helper-v$version-windows-x64.zip"
New-Item -ItemType Directory -Force "$stage/extension", "$stage/overlay" | Out-Null
Copy-Item extension/* "$stage/extension" -Force
Copy-Item dist/overlay/Poe2GridOverlay.exe "$stage/overlay" -Force
Copy-Item README.md $stage -Force
Compress-Archive -Path "$stage/extension", "$stage/overlay", "$stage/README.md" -DestinationPath $asset -Force
git tag -a "v$version" -m "PoE2 Trade Helper v$version"
git push origin main "refs/tags/v$version"
gh release create "v$version" $asset --verify-tag --latest --title "PoE2 Trade Helper v$version"
```
