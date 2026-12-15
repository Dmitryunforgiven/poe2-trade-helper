namespace Poe2GridOverlay;

internal sealed record TradeTabChoice(string Route, string? Browser, FeedTab Tab)
{
    public override string ToString() => $"{Tab.Label} · {(Browser == "msedge" ? "Edge" : "Chrome")} #{Tab.TabId}";
}

internal sealed class FeedControls : Form
{
    private readonly Func<string, OverlayAction, Task<string?>> send;
    private readonly Button tabs = new() { Width = 410, Height = 34, TextAlign = ContentAlignment.MiddleLeft, AutoEllipsis = true };
    private readonly ContextMenuStrip tabMenu = OverlayTheme.Menu();
    private readonly FlowLayoutPanel tabOptions = Row();
    private readonly Button enable = new() { AutoSize = true };
    private readonly Button live = new() { AutoSize = true };
    private readonly Button auto = new() { AutoSize = true };
    private readonly TextBox name = Input(288, 64, "Listings group name");
    private readonly TextBox exalted = Input(88, 16, "Off");
    private readonly TextBox divine = Input(88, 16, "Off");
    private readonly TextBox chaos = Input(88, 16, "Off");
    private readonly TextBox from = Input(98, 5);
    private readonly TextBox to = Input(98, 5);
    private readonly TextBox cooldown = Input(98, 4);
    private readonly FlowLayoutPanel settings = Row(FlowDirection.TopDown);
    private readonly Label pauseLabel = new() { AutoSize = true };
    private readonly Label feedback = new() { AutoSize = true, MaximumSize = new(420, 0) };
    private readonly System.Windows.Forms.Timer clock = new() { Interval = 500 };
    private IReadOnlyDictionary<string, BrowserSettings?> profiles = new Dictionary<string, BrowserSettings?>();
    private TradeTabChoice? active;
    private BrowserSettings? profile;
    private bool busy;
    private TradeTabChoice[] choices = [];
    private readonly Font bodyFont = new("Segoe UI", 9);
    private readonly Font sectionFont = new("Segoe UI Semibold", 10);

    public FeedControls(Func<string, OverlayAction, Task<string?>> send)
    {
        this.send = send;
        Text = "Recent Listings settings";
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.CenterParent;
        ShowInTaskbar = false;
        TopMost = true;
        BackColor = OverlayTheme.Border;
        ForeColor = OverlayTheme.Ink;
        Font = bodyFont;
        Padding = new Padding(1);
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;
        AutoScaleMode = AutoScaleMode.Dpi;

        var root = Row(FlowDirection.TopDown);
        root.Padding = new Padding(14, 8, 14, 14);
        root.BackColor = OverlayTheme.Canvas;
        var heading = new Panel { Width = 416, Height = 38 };
        var title = new Label
        {
            Text = "Listings settings", Font = sectionFont, Dock = DockStyle.Fill,
            TextAlign = ContentAlignment.MiddleLeft, Padding = new Padding(4, 0, 0, 0),
        };
        var close = new Button { Text = "×", Dock = DockStyle.Right, Width = 36, AccessibleName = "Close settings" };
        OverlayTheme.Style(close);
        close.FlatAppearance.BorderSize = 0;
        close.BackColor = OverlayTheme.Canvas;
        close.Click += (_, _) => Close();
        heading.Controls.Add(title);
        heading.Controls.Add(close);
        EnableMove(heading);
        EnableMove(title);
        root.Controls.Add(heading);
        root.Controls.Add(Section("Trade tab"));
        OverlayTheme.Style(tabs);
        root.Controls.Add(tabs);
        tabs.Click += (_, _) => ShowTabMenu();

        tabOptions.Controls.AddRange([enable, live, auto]);
        foreach (var button in new[] { enable, live, auto }) OverlayTheme.Style(button);
        enable.Click += async (_, _) => await ForTab(tab => new OverlayAction("tab-config", Enabled: !tab.Enabled));
        live.Click += async (_, _) => await ForTab(tab => new OverlayAction("live-search", Live: !tab.Live));
        auto.Click += async (_, _) =>
        {
            if (active?.Tab.AutoClick == true) await ForTab(_ => new OverlayAction("tab-config", AutoClick: false));
            else await SavePrices(true);
        };
        root.Controls.Add(tabOptions);
        var nameRow = Row();
        nameRow.Controls.Add(name);
        nameRow.Controls.Add(ButtonFor("Save name", () => ForTab(_ => new OverlayAction("tab-config", FeedName: name.Text))));
        tabOptions.EnabledChanged += (_, _) => nameRow.Enabled = tabOptions.Enabled;
        root.Controls.Add(nameRow);

        root.Controls.Add(Section("Maximum price per tab · inclusive"));
        var prices = Row();
        var savePrices = ButtonFor("Save limits", () => SavePrices(false));
        savePrices.Anchor = AnchorStyles.Left | AnchorStyles.Bottom;
        prices.Controls.AddRange([Field("Exalted", exalted), Field("Divine", divine), Field("Chaos", chaos), savePrices]);
        tabOptions.EnabledChanged += (_, _) => prices.Enabled = tabOptions.Enabled;
        root.Controls.Add(prices);

        var timing = Row();
        timing.Controls.AddRange([Field("From (ms)", from), Field("To (ms)", to), Field("Cooldown (s)", cooldown)]);
        settings.Controls.Add(Section("Auto-teleport timing"));
        settings.Controls.Add(timing);
        settings.Controls.Add(ButtonFor("Save timing", SaveDelays));
        settings.Controls.Add(Section("Do not disturb"));
        pauseLabel.ForeColor = OverlayTheme.Muted;
        pauseLabel.Margin = new Padding(3, 2, 3, 3);
        settings.Controls.Add(pauseLabel);
        var pauseButtons = Row();
        foreach (var (label, minutes) in new[] { ("25 min", 25), ("50 min", 50), ("2 hr", 120), ("Resume", 0) })
            pauseButtons.Controls.Add(ButtonFor(label, () => ForProfile(new OverlayAction("pause", Minutes: minutes))));
        settings.Controls.Add(pauseButtons);
        root.Controls.Add(settings);
        feedback.ForeColor = OverlayTheme.Accent;
        root.Controls.Add(feedback);
        Controls.Add(root);
        clock.Tick += (_, _) => UpdatePause();
        clock.Start();
        ShowSelection();
    }

    private void EnableMove(Control handle)
    {
        Point? offset = null;
        handle.Cursor = Cursors.SizeAll;
        handle.MouseDown += (_, e) =>
        {
            if (e.Button != MouseButtons.Left) return;
            offset = Cursor.Position - (Size)Location;
            handle.Capture = true;
        };
        handle.MouseMove += (_, _) =>
        {
            if (handle.Capture && offset is { } start) Location = Cursor.Position - (Size)start;
        };
        handle.MouseUp += (_, e) => { if (e.Button == MouseButtons.Left) handle.Capture = false; };
        handle.MouseCaptureChanged += (_, _) => { if (!handle.Capture) offset = null; };
    }

    public void RefreshState(IEnumerable<TradeTabChoice> available, IReadOnlyDictionary<string, BrowserSettings?> profiles)
    {
        this.profiles = profiles;
        choices = available.ToArray();
        ShowSelection(choices.FirstOrDefault(choice => choice.Route == active?.Route && choice.Tab.TabId == active.Tab.TabId)
            ?? choices.FirstOrDefault());
    }

    private void ShowTabMenu()
    {
        OverlayTheme.ClearItems(tabMenu);
        foreach (var choice in choices)
            tabMenu.Items.Add(choice.ToString(), null, (_, _) =>
                ShowSelection(choices.FirstOrDefault(current => current.Route == choice.Route && current.Tab.TabId == choice.Tab.TabId)));
        tabMenu.Show(tabs, new Point(0, tabs.Height));
    }

    private void ShowSelection() => ShowSelection(active);

    private void ShowSelection(TradeTabChoice? next)
    {
        var previous = active;
        var oldProfile = profile;
        active = next;
        tabs.Enabled = !busy && choices.Length > 0;
        tabs.Text = next is null ? "Choose a trade tab" : $"{next}   ▾";
        profile = active is { } choice && profiles.TryGetValue(choice.Route, out var value) ? value : null;
        tabOptions.Enabled = !busy && active is not null;
        settings.Enabled = !busy && profile?.Delays is not null;
        if (active is { Tab: { } tab })
        {
            enable.Text = tab.Enabled ? "Disable extension" : "Enable extension";
            live.Text = tab.Live ? "Stop Live Search" : "Start Live Search";
            auto.Text = tab.AutoClick ? "Auto-teleport: On" : "Auto-teleport: Off";
            auto.Enabled = tab.Enabled;
            if (previous?.Route != active.Route || previous.Tab.TabId != tab.TabId || previous.Tab.PriceLimits != tab.PriceLimits)
            {
                exalted.Text = tab.PriceLimits?.Exalted?.ToString() ?? "";
                divine.Text = tab.PriceLimits?.Divine?.ToString() ?? "";
                chaos.Text = tab.PriceLimits?.Chaos?.ToString() ?? "";
            }
            live.Enabled = tab.CanLive || tab.Live || tab.Search.Count(ch => ch == '/') >= 5;
            if (previous?.Route != active.Route || previous.Tab.TabId != tab.TabId || previous.Tab.FeedName != tab.FeedName)
                name.Text = tab.FeedName ?? "";
        }
        else
        {
            enable.Text = "Enable extension";
            live.Text = "Start Live Search";
            auto.Text = "Auto-teleport: Off";
            name.Text = exalted.Text = divine.Text = chaos.Text = "";
        }
        if ((oldProfile?.Delays != profile?.Delays || previous?.Route != active?.Route) && profile?.Delays is { } delays)
        {
            from.Text = delays.MinDelay.ToString();
            to.Text = delays.MaxDelay.ToString();
            cooldown.Text = delays.CooldownSeconds.ToString();
        }
        UpdatePause();
        if (!busy && active is null) feedback.Text = "No trade tabs are connected.";
        else if (feedback.Text == "No trade tabs are connected.") feedback.Text = "";
    }

    private void UpdatePause()
    {
        long remaining = (profile?.PauseUntil ?? 0) - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var time = TimeSpan.FromMilliseconds(Math.Max(0, remaining));
        var text = remaining > 0
            ? $"Paused across browser tabs · {(int)time.TotalMinutes}:{time.Seconds:00} remaining"
            : "Pause automation across browser tabs";
        if (pauseLabel.Text != text) pauseLabel.Text = text;
    }

    private Task ForTab(Func<FeedTab, OverlayAction> action) => active is { } choice
        ? Run(choice.Route, action(choice.Tab) with { TabId = choice.Tab.TabId, Search = choice.Tab.Search })
        : Task.CompletedTask;

    private Task ForProfile(OverlayAction action) => active is { } choice ? Run(choice.Route, action) : Task.CompletedTask;

    private Task SavePrices(bool enableAuto)
    {
        static long? Limit(TextBox input) => string.IsNullOrWhiteSpace(input.Text) ? null
            : long.TryParse(input.Text, out long value) && value is > 0 and <= 9007199254740991 ? value : 0;
        var limits = new PriceLimits(Limit(exalted), Limit(divine), Limit(chaos));
        if (limits.Exalted == 0 || limits.Divine == 0 || limits.Chaos == 0)
        {
            feedback.Text = "Use positive whole numbers or leave a currency blank.";
            return Task.CompletedTask;
        }
        bool any = limits != new PriceLimits();
        if (enableAuto && !any)
        {
            feedback.Text = "Set a maximum for at least one currency.";
            return Task.CompletedTask;
        }
        return ForTab(tab => new OverlayAction("tab-config", PriceLimits: limits,
            AutoClick: any && (enableAuto || tab.AutoClick)));
    }

    private Task SaveDelays()
    {
        if (int.TryParse(from.Text, out int min) && int.TryParse(to.Text, out int max)
            && int.TryParse(cooldown.Text, out int seconds) && min >= 0 && min <= max && max <= 60000 && seconds is >= 0 and <= 3600)
            return ForProfile(new OverlayAction("delays", Delays: new ClickDelays(min, max, seconds)));
        feedback.Text = "Use 0–60,000 ms (From ≤ To) and 0–3,600 seconds.";
        return Task.CompletedTask;
    }

    private async Task Run(string route, OverlayAction action)
    {
        if (busy) return;
        busy = true;
        tabs.Enabled = false;
        feedback.Text = "Applying…";
        ShowSelection();
        var error = await send(route, action);
        if (IsDisposed) return;
        busy = false;
        tabs.Enabled = true;
        feedback.Text = error ?? "Updated.";
        ShowSelection();
    }

    private static FlowLayoutPanel Row(FlowDirection direction = FlowDirection.LeftToRight) =>
        new() { AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, WrapContents = false, FlowDirection = direction };
    private static Label LabelFor(string text) => new() { AutoSize = true, Text = text, Margin = new Padding(3, 5, 3, 3) };
    private Label Section(string text) => new()
    {
        AutoSize = true, Text = text, Font = sectionFont, ForeColor = OverlayTheme.Accent,
        Margin = new Padding(4, 10, 4, 4),
    };
    private static TextBox Input(int width, int length, string placeholder = "") => new()
    {
        Width = width, MaxLength = length, PlaceholderText = placeholder,
        BackColor = OverlayTheme.Surface, ForeColor = OverlayTheme.Ink, BorderStyle = BorderStyle.FixedSingle,
    };
    private static Control Field(string title, Control input)
    {
        var field = Row(FlowDirection.TopDown);
        field.Controls.Add(LabelFor(title));
        field.Controls.Add(input);
        return field;
    }

    private Button ButtonFor(string title, Func<Task> click)
    {
        var button = new Button { AutoSize = true, Text = title };
        OverlayTheme.Style(button);
        button.Click += async (_, _) => await click();
        return button;
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            clock.Dispose();
            tabMenu.Dispose();
        }
        base.Dispose(disposing);
        if (disposing)
        {
            sectionFont.Dispose();
            bodyFont.Dispose();
        }
    }
}
