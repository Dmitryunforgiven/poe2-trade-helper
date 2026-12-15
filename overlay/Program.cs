namespace Poe2GridOverlay;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Contains("--self-test")) return SelfTest();
        if (args.Contains("--test-display")) return TestDisplay();
        if (args.Contains("--test-hover"))
        {
            ApplicationConfiguration.Initialize();
            using var feed = new ListingFeed { Bounds = new Rectangle(-16000, -16000, 590, 390) };
            feed.Show();
            return feed.VerifyHoverTracking() ? 0 : 1;
        }
        if (args is ["--render-previews", var directory]) return RenderPreviews(directory);
        if (args.Any(argument => argument.StartsWith("chrome-extension://", StringComparison.Ordinal))
            || args.Contains("--native"))
        {
            NativeHost.Run();
        }
        else
        {
            using var instance = new Mutex(true, @"Local\Poe2GridOverlay.Display", out bool isNew);
            if (!isNew) return 0;
            ApplicationConfiguration.Initialize();
            try { Application.Run(new Setup()); }
            finally { instance.ReleaseMutex(); }
        }
        return 0;
    }

    private static int RenderPreviews(string directory)
    {
        ApplicationConfiguration.Initialize();
        Directory.CreateDirectory(directory);
        Highlight.SavePreview(Path.Combine(directory, "highlight.png"));
        using var feed = new ListingFeed();
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        feed.Size = new Size(590, 545);
        var weapon = new FeedListing(1, "demo-a", now - 4000, "Dusk Branch · Ashen Staff", "3 exalted", "ready",
            "+4 to Level of all Spell Skills", "56,048", new ItemCard("Dusk Branch", "Ashen Staff", "Rare", null, [
                new("metric", "Physical DPS: 184.25"), new("property", "Item Level: 81"),
                new("property", "Physical Damage: 105–230"), new("property", "Attacks per Second: 1.10"),
                new("requirement", "Requires Level 64, 68 Int"), new("implicit", "Grants Skill: Level 18 Reap"),
                new("mod", "+4 to Level of all Spell Skills", "S1"), new("mod", "74% increased Spell Damage", "P1"),
                new("mod", "+367 to maximum Mana", "P2 + P3"), new("flag", "Corrupted"),
            ]));
        var tabs = new[]
        {
            new FeedTab(1, "staff", "Rare staves", "Rarity rare · +# to Level of all Spell Skills ≥ 3", true, CanLive: true,
                PriceLimits: new PriceLimits(100, 20, 50)),
            new FeedTab(2, "ring", "Resist rings", "#% to Chaos Resistance ≥ 25", true),
            new FeedTab(3, "boots", "Boots", "Rarity rare", false),
        };
        var settings = new BrowserSettings(now + 25 * 60000, new ClickDelays(250, 350, 5));
        feed.ApplySnapshot("preview", null, tabs, new[]
        {
            weapon,
            new FeedListing(1, "demo-b", now - 18000, "Hollow Knell · Reaping Staff", "1 divine", "demand", Fee: "41,750"),
            new FeedListing(2, "demo-c", now - 28000, "Storm Loop · Ruby Ring", "8 exalted", "visible", Fee: "12,300"),
        }, settings);
        Save(feed, "recent-listings.png");
        using var controls = new FeedControls((_, _) => Task.FromResult<string?>(null));
        controls.RefreshState(tabs.Select(tab => new TradeTabChoice("preview", "chrome", tab)),
            new Dictionary<string, BrowserSettings?> { ["preview"] = settings });
        Save(controls, "listing-settings.png");
        using var card = new ItemPreview();
        card.Display(weapon, new Rectangle(350, 50, 520, 64), new Rectangle(350, 20, 520, 410), show: false);
        Save(card, "item-preview.png");
        var fixture = new GameWindow("Preview", new Rectangle(0, 0, 1280, 900), IntPtr.Zero);
        using var calibration = new GridCalibration(fixture, 12, 12);
        Save(calibration, "calibration.png");
        return 0;

        void Save(Form form, string name)
        {
            form.StartPosition = FormStartPosition.Manual;
            form.Location = new Point(-16000, -16000);
            form.Show();
            Application.DoEvents();
            using var bitmap = new Bitmap(form.Width, form.Height);
            form.DrawToBitmap(bitmap, new Rectangle(0, 0, form.Width, form.Height));
            if (form.TransparencyKey != Color.Empty) bitmap.MakeTransparent(form.TransparencyKey);
            if (form.Region is { } visible)
            {
                using var clipped = new Bitmap(bitmap.Width, bitmap.Height);
                using var graphics = Graphics.FromImage(clipped);
                graphics.SetClip(visible, System.Drawing.Drawing2D.CombineMode.Replace);
                graphics.DrawImageUnscaled(bitmap, Point.Empty);
                form.Hide();
                clipped.Save(Path.Combine(directory, name), System.Drawing.Imaging.ImageFormat.Png);
                return;
            }
            form.Hide();
            bitmap.Save(Path.Combine(directory, name), System.Drawing.Imaging.ImageFormat.Png);
        }
    }

    private static int TestDisplay()
    {
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(9));
        bool received = false;
        try
        {
            var listening = NativeHost.ListenAsync(command =>
            {
                if (command.Kind == "mark" && command.Price == "3 exalted" && command.Cell == new Cell(4, 8, 1, 4)
                    && NativeHost.IsCurrentCommand(command, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()))
                {
                    received = true;
                }
                if (command.IsFeed && command.Route is { } route && command.Tabs is [{ TabId: 7 }]
                    && command.Listings is [var listing])
                {
                    _ = Task.Run(async () =>
                    {
                        await NativeHost.OpenListingAsync(route, listing);
                        await NativeHost.SendActionAsync(route,
                            new OverlayAction("clear-tab", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", TabId: 7, Search: "/staff"));
                    });
                    return Task.FromResult(true);
                }
                if (command is { Kind: "control-result", RequestId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", Error: null })
                {
                    stop.CancelAfter(300);
                    return Task.FromResult(true);
                }
                return Task.FromResult(command.Kind == "ping" || received);
            }, stop.Token);
            Console.OpenStandardOutput().Write("READY"u8);
            listening.GetAwaiter().GetResult();
        }
        catch (OperationCanceledException) { }
        return received ? 0 : 1;
    }

    private static int SelfTest()
    {
        var grid = new Calibration("PathOfExileSteam", new(1920, 1080), new(120, 200, 600, 600), 12, 12);
        var desktop = new Rectangle(1920, 50, 1920, 1080);
        var sample = new Cell(4, 8, 1, 4);
        var restored = System.Text.Json.JsonSerializer.Deserialize<Calibration>(
            System.Text.Json.JsonSerializer.Serialize(grid));
        return Highlight.VerifyLayout() && grid.IsValid() && restored == grid
            && grid.Project(sample, desktop, "PathOfExileSteam") == new Rectangle(2240, 650, 50, 200)
            && grid.Project(new(11, 11, 2, 1), desktop, "PathOfExileSteam") is null
            && grid.Project(sample, new Rectangle(0, 0, 1280, 720), "PathOfExileSteam") is null
            && grid.Project(sample, desktop, "other") is null ? 0 : 1;
    }
}
