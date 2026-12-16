using System.Diagnostics;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Text.Json;

namespace Poe2GridOverlay;

internal sealed class ListingFeed : Form
{
    private sealed record Entry(string Route, string? Browser, FeedListing Listing);
    private sealed record Header(string Route, FeedTab Tab, int Count, bool Collapsed);
    private sealed record Snapshot(string? Browser, FeedTab[] Tabs, FeedListing[] Listings, long ReceivedAt, BrowserSettings? Settings);
    private static readonly Color Canvas = OverlayTheme.Canvas;
    private static readonly Color Row = Color.FromArgb(26, 36, 40);
    private static readonly Color Selected = Color.FromArgb(33, 48, 49);
    private static readonly Color Ink = Color.FromArgb(236, 244, 241);
    private static readonly Color Muted = Color.FromArgb(170, 197, 194);
    private static readonly Color Accent = Color.FromArgb(178, 234, 205);
    private static readonly Color Gold = Color.FromArgb(234, 192, 119);
    private static readonly Color[] TabColors = [Accent, Color.FromArgb(164, 199, 246), Gold,
        Color.FromArgb(206, 181, 244), Color.FromArgb(246, 173, 165)];
    private const string TravelLabel = "Travel to Hideout";
    private static string LayoutFile => Path.Combine(LocalFiles.DirectoryPath, "feed-window.json");

    private sealed class FeedGrid : DataGridView
    {
        public FeedGrid() => DoubleBuffered = true;
    }

    private sealed class FeedTitle : Panel
    {
        public FeedTitle() => DoubleBuffered = true;
    }

    private readonly FeedGrid grid = new()
    {
        Dock = DockStyle.Fill,
        ReadOnly = true,
        AllowUserToAddRows = false,
        AllowUserToDeleteRows = false,
        AllowUserToResizeRows = false,
        RowHeadersVisible = false,
        MultiSelect = false,
        SelectionMode = DataGridViewSelectionMode.FullRowSelect,
        AutoSizeColumnsMode = DataGridViewAutoSizeColumnsMode.Fill,
        BackgroundColor = Canvas,
        BorderStyle = BorderStyle.None,
        CellBorderStyle = DataGridViewCellBorderStyle.None,
        ColumnHeadersVisible = false,
        ScrollBars = ScrollBars.Vertical,
    };
    private readonly Label status = new()
    {
        Dock = DockStyle.Fill, Padding = new(10, 0, 0, 0),
        Text = "Waiting for listings from Live Search…",
        TextAlign = ContentAlignment.MiddleLeft, ForeColor = Muted, BackColor = Canvas,
        AutoEllipsis = true,
    };
    private readonly System.Windows.Forms.Timer clock = new() { Interval = 1000 };
    private readonly System.Windows.Forms.Timer hoverDelay = new() { Interval = 260 };
    private readonly ItemPreview itemPreview = new();
    private readonly Dictionary<string, Snapshot> snapshots = new();
    private readonly Dictionary<string, (string Route, TaskCompletionSource<string?> Reply)> pendingActions = new();
    private readonly Dictionary<(string Route, int Tab), string> headerActions = new();
    private readonly HashSet<(string Route, int Tab)> collapsed = new();
    private bool hoverOrderChanged;
    private bool renderingRows;
    private Entry? pressed;
    private Header? pressedHeader;
    private bool opening;
    private bool connected;
    private Entry? hovered;
    private readonly Font nameFont = new("Segoe UI Semibold", 10);
    private readonly Font secondaryFont = new("Segoe UI", 9);
    private int nameLineHeight = 22;
    private int secondaryLineHeight = 20;
    private readonly Panel titleBar = new FeedTitle { Dock = DockStyle.Top, Height = 44, Cursor = Cursors.SizeAll };
    private Rectangle dragBounds;
    private Point dragOrigin;
    private FeedControls? feedControls;

    public bool ShowOnLaunch { get; private set; }
    public event Action? HideRequested;

    public ListingFeed()
    {
        Text = "PoE2 · Recent Listings";
        Width = 538;
        Height = 270;
        MinimumSize = new(400, 150);
        FormBorderStyle = FormBorderStyle.None;
        AutoScaleMode = AutoScaleMode.Dpi;
        StartPosition = FormStartPosition.Manual;
        var area = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, 1024, 768);
        Location = new(area.Right - Width - 24, area.Top + 48);
        TopMost = true;
        Opacity = .88;
        ShowInTaskbar = false;
        Font = secondaryFont;
        BackColor = Canvas;
        Padding = new(9, 0, 9, 0);

        titleBar.Paint += (_, e) =>
        {
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            using var dot = new SolidBrush(snapshots.Count > 0 ? Accent : Muted);
            e.Graphics.FillEllipse(dot, 10, titleBar.Height / 2 - 3, 6, 6);
            TextRenderer.DrawText(e.Graphics, "Recent Listings", nameFont,
                new Rectangle(24, 0, Math.Max(1, titleBar.Width - CommandsWidth - 32), titleBar.Height), Ink,
                TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
        };
        var close = new Button
        {
            Text = "×", AccessibleName = "Hide Recent Listings", Dock = DockStyle.Right, Width = 36,
            FlatStyle = FlatStyle.Flat, ForeColor = Muted, BackColor = Canvas, Cursor = Cursors.Hand,
            UseVisualStyleBackColor = false,
        };
        close.FlatAppearance.BorderSize = 0;
        close.FlatAppearance.MouseOverBackColor = Selected;
        close.FlatAppearance.MouseDownBackColor = Row;
        close.Click += (_, _) => HideRequested?.Invoke();
        var commands = new TableLayoutPanel
        {
            Dock = DockStyle.Right, Width = CommandsWidth, ColumnCount = 2, RowCount = 1,
            Padding = new Padding(0, 4, 0, 4),
        };
        commands.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        commands.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 36));
        commands.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        close.Dock = DockStyle.Fill;
        close.Margin = new Padding(2, 0, 0, 0);
        var settingsButton = HeaderButton("Settings");
        settingsButton.Click += (_, _) => ShowFeedControls();
        commands.Controls.Add(settingsButton, 0, 0);
        commands.Controls.Add(close, 1, 0);
        titleBar.Controls.Add(commands);
        EnableDrag(titleBar, resize: false);

        var footer = new Panel { Dock = DockStyle.Bottom, Height = 30 };
        var grip = new Panel { Dock = DockStyle.Right, Width = 26, Cursor = Cursors.SizeNWSE };
        grip.Paint += (_, e) =>
        {
            using var pen = new Pen(Muted);
            for (int length = 4; length <= 12; length += 4)
                e.Graphics.DrawLine(pen, grip.Width - 3 - length, grip.Height - 6,
                    grip.Width - 3, grip.Height - 6 - length);
        };
        EnableDrag(grip, resize: true);
        footer.Controls.Add(status);
        footer.Controls.Add(grip);

        grid.RowTemplate.Height = ListingHeight(false);
        grid.HandleCreated += (_, _) => MeasureRows();
        grid.DpiChangedAfterParent += (_, _) => MeasureRows();
        grid.DefaultCellStyle.BackColor = Row;
        grid.DefaultCellStyle.ForeColor = Ink;
        grid.DefaultCellStyle.SelectionBackColor = Selected;
        grid.DefaultCellStyle.SelectionForeColor = Ink;
        AddColumn("Item", 57);
        AddColumn("Price / Fee", 28, minimumWidth: 150);
        grid.Columns.Add(new DataGridViewButtonColumn { HeaderText = TravelLabel, FillWeight = 30, MinimumWidth = 138 });
        grid.CellPainting += PaintCell;
        grid.Paint += (_, e) =>
        {
            if (grid.Rows.Count == 0)
                TextRenderer.DrawText(e.Graphics, "No recent listings", nameFont, grid.ClientRectangle, Muted,
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        };
        grid.MouseMove += (_, e) => TrackHover(e.Location);
        hoverDelay.Tick += (_, _) =>
        {
            hoverDelay.Stop();
            TrackHover(grid.PointToClient(Cursor.Position), showPreview: true);
        };
        grid.MouseLeave += (_, _) =>
        {
            if (renderingRows) return;
            TrackHover(grid.PointToClient(Cursor.Position));
            if (hoverOrderChanged && !PointerInGrid()) RenderRows();
        };
        grid.Scroll += (_, _) => TrackHover(grid.PointToClient(Cursor.Position), refreshPreview: true);
        grid.CellMouseDown += (_, e) =>
        {
            pressed = EntryAt(e.RowIndex);
            pressedHeader = e.RowIndex >= 0 ? grid.Rows[e.RowIndex].Tag as Header : null;
        };
        VisibleChanged += (_, _) => { if (!Visible) ClearHover(); else RaiseAboveGame(); };
        grid.CellMouseClick += async (_, e) =>
        {
            if (e.Button != MouseButtons.Left || e.RowIndex < 0 || e.ColumnIndex < 0
                || grid.Rows[e.RowIndex].Tag is not Header header) return;
            var cell = grid.GetCellDisplayRectangle(e.ColumnIndex, e.RowIndex, false);
            var location = new Point(cell.X + e.X, cell.Y + e.Y);
            var (live, clear) = HeaderButtons(grid.GetRowDisplayRectangle(e.RowIndex, false));
            if (live.Contains(location) || clear.Contains(location))
            {
                if (pressedHeader is { } intended && intended.Route == header.Route
                    && intended.Tab.TabId == header.Tab.TabId && intended.Tab.Search == header.Tab.Search)
                    await RunHeaderAction(header, clear.Contains(location));
                return;
            }
            var group = (header.Route, header.Tab.TabId);
            if (!collapsed.Add(group)) collapsed.Remove(group);
            RenderRows();
        };
        grid.CellContentClick += async (_, e) =>
        {
            if (e.ColumnIndex != 2) return;
            var selected = EntryAt(e.RowIndex);
            var intended = pressed;
            pressed = null;
            if (selected is not null && (intended is null || SameListing(intended, selected))) await OpenAsync(selected);
        };
        grid.KeyDown += (_, _) => { pressed = null; };
        clock.Tick += (_, _) =>
        {
            long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            foreach (var route in snapshots.Where(pair => now - pair.Value.ReceivedAt > 20000)
                         .Select(pair => pair.Key).ToArray())
                RemoveRoute(route);
            if (RemoveExpired(now) || hoverOrderChanged && !PointerInGrid()) RenderRows();
            if (Visible)
            {
                int first = Math.Max(0, grid.FirstDisplayedScrollingRowIndex);
                int end = Math.Min(grid.Rows.Count, first + grid.DisplayedRowCount(true));
                for (int i = first; i < end; i++)
                    if (EntryAt(i) is not null) grid.InvalidateRow(i);
            }
            RaiseAboveGame();
        };
        clock.Start();
        Controls.Add(grid);
        Controls.Add(footer);
        Controls.Add(titleBar);
        var appearance = OverlayTheme.Menu();
        foreach (int opacity in new[] { 75, 88, 100 })
        {
            appearance.Items.Add($"Window opacity: {opacity}%", null, (_, _) =>
            {
                Opacity = opacity / 100.0;
                SaveLayout();
            });
        }
        ContextMenuStrip = appearance;
        grid.ContextMenuStrip = appearance;
        RestoreLayout();
        UpdateShape();
    }

    protected override bool ShowWithoutActivation => true;
    private const int CommandsWidth = 125;

    private Button HeaderButton(string text)
    {
        var button = new Button
        {
            Text = text, Dock = DockStyle.Fill, Margin = new Padding(2, 0, 2, 0),
        };
        OverlayTheme.Style(button);
        return button;
    }

    private IEnumerable<TradeTabChoice> TradeTabs() => snapshots.SelectMany(pair =>
        pair.Value.Tabs.Select(tab => new TradeTabChoice(pair.Key, pair.Value.Browser, tab)));

    private void ShowFeedControls()
    {
        if (feedControls is null)
        {
            feedControls = new FeedControls(SendControlAsync);
            feedControls.FormClosed += (_, _) => feedControls = null;
            UpdateControls();
            feedControls.Show(this);
        }
        else feedControls.Activate();
    }

    private void UpdateControls() => feedControls?.RefreshState(TradeTabs(),
        snapshots.ToDictionary(pair => pair.Key, pair => pair.Value.Settings));

    private (Rectangle Live, Rectangle Clear) HeaderButtons(Rectangle row)
    {
        int height = Math.Max(Pixels(25), secondaryLineHeight + Pixels(3));
        int clearWidth = Pixels(78);
        int liveWidth = Pixels(84);
        var clear = new Rectangle(row.Right - clearWidth - Pixels(10), row.Y + Pixels(12), clearWidth, height);
        var live = new Rectangle(clear.Left - liveWidth - Pixels(5), clear.Y, liveWidth, height);
        return (live, clear);
    }

    private async Task RunHeaderAction(Header header, bool clear)
    {
        var key = (header.Route, header.Tab.TabId);
        string type = clear ? "clear-tab" : "live-search";
        if (!headerActions.TryAdd(key, type)) return;
        grid.Invalidate();
        try
        {
            var error = await SendControlAsync(header.Route, new OverlayAction(type,
                TabId: header.Tab.TabId, Search: header.Tab.Search, Live: clear ? null : !header.Tab.Live));
            if (IsDisposed) return;
            status.Text = error ?? (clear ? $"Cleared {header.Tab.Label}."
                : header.Tab.Live ? "Live Search stopped." : "Live Search started.");
        }
        finally
        {
            headerActions.Remove(key);
            if (!IsDisposed) grid.Invalidate();
        }
    }

    private async Task<string?> SendControlAsync(string route, OverlayAction action)
    {
        var key = Guid.NewGuid().ToString("N");
        var reply = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        pendingActions.Add(key, (route, reply));
        try
        {
            if (!await NativeHost.SendActionAsync(route, action with { RequestId = key }))
                return "The browser is no longer connected.";
            return await reply.Task.WaitAsync(TimeSpan.FromSeconds(5));
        }
        catch (TimeoutException) { return "The browser has not confirmed the change yet."; }
        finally { pendingActions.Remove(key); }
    }

    public bool CompleteAction(string route, string? requestId, string? error) => requestId is not null
        && pendingActions.TryGetValue(requestId, out var pending) && pending.Route == route
        && pending.Reply.TrySetResult(error);

    private void ClearHover()
    {
        hoverDelay.Stop();
        hovered = null;
        if (itemPreview.Visible) itemPreview.Dismiss();
    }

    private void TrackHover(Point position, bool showPreview = false, bool refreshPreview = false)
    {
        if (renderingRows || !Visible || !grid.IsHandleCreated) return;
        var hit = grid.HitTest(position.X, position.Y);
        var entry = hit.Type == DataGridViewHitTestType.Cell ? EntryAt(hit.RowIndex) : null;
        if (entry is not null && hovered is { } previous && SameListing(previous, entry))
        {
            hovered = entry;
            if (showPreview || refreshPreview && itemPreview.Visible)
            {
                var row = grid.RectangleToScreen(grid.GetRowDisplayRectangle(hit.RowIndex, true));
                itemPreview.Display(entry.Listing, row, Bounds);
            }
            return;
        }
        if (hovered is null && entry is null) return;
        ClearHover();
        hovered = entry;
        if (entry is not null) hoverDelay.Start();
        grid.Invalidate();
    }

    internal bool VerifyHoverTracking()
    {
        var tab = new FeedTab(1, "/staff", "Staves", "", true);
        var listing = new FeedListing(1, "hover-fixture", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            "Reaping Staff", "1 divine", "ready");
        ApplySnapshot("test", null, [tab], [listing]);
        itemPreview.Opacity = 0;
        var first = grid.GetCellDisplayRectangle(0, 1, false);
        TrackHover(new Point(first.Left + 4, first.Top + 4));
        hoverDelay.Stop();
        TrackHover(new Point(first.Left + 4, first.Top + 4), showPreview: true);
        if (!itemPreview.Visible || hovered?.Listing.Id != listing.Id) return false;
        int dismissals = 0;
        itemPreview.VisibleChanged += (_, _) => { if (!itemPreview.Visible) dismissals++; };
        grid.Rows[1].Tag = new Entry("test", null, listing with { Fee = "54,200" });
        for (int column = 0; column < grid.Columns.Count; column++)
        {
            var cell = grid.GetCellDisplayRectangle(column, 1, false);
            TrackHover(new Point(cell.Left + 4, cell.Top + 4), refreshPreview: true);
        }
        var fresh = listing with { Id = "fresh-fixture", FoundAt = listing.FoundAt + 1, State = "loading" };
        snapshots["test"] = snapshots["test"] with { Listings = [fresh, listing with { Fee = "54,200" }] };
        RenderRows(new Point(first.Left + 4, first.Top + 4));
        bool newListingShown = EntryAt(2)?.Listing == fresh && !CanOpen(fresh);
        bool stayedOpen = itemPreview.Visible && dismissals == 0 && hovered?.Listing.Fee == "54,200";
        TrackHover(new Point(-1, -1));
        bool dismissed = !itemPreview.Visible && dismissals == 1;
        var firstPoint = new Point(first.Left + 4, first.Top + 4);
        TrackHover(firstPoint);
        bool previewWasPending = hoverDelay.Enabled && !itemPreview.Visible;
        var header = grid.GetCellDisplayRectangle(0, 0, false);
        var headerPoint = new Point(header.Left + 4, header.Top + 4);
        TrackHover(headerPoint);
        TrackHover(headerPoint, showPreview: true);
        bool leaveBeforeDelay = !hoverDelay.Enabled && hovered is null && !itemPreview.Visible;
        TrackHover(firstPoint);
        hoverDelay.Stop();
        TrackHover(firstPoint, showPreview: true);
        var second = grid.GetCellDisplayRectangle(0, 2, false);
        var secondPoint = new Point(second.Left + 4, second.Top + 4);
        TrackHover(secondPoint);
        bool switchedWithoutStalePreview = hoverDelay.Enabled && !itemPreview.Visible && hovered?.Listing.Id == fresh.Id;
        hoverDelay.Stop();
        TrackHover(secondPoint, showPreview: true);
        bool displayedSecond = itemPreview.Visible && hovered?.Listing.Id == fresh.Id;
        ApplySnapshot("test", null, [tab], [fresh, listing with { State = "gone" },
            listing with { Id = "expired", FoundAt = listing.FoundAt - 61000 }]);
        return newListingShown && stayedOpen && dismissed && previewWasPending && leaveBeforeDelay
            && switchedWithoutStalePreview && displayedSecond && grid.Rows.Count == 2 && EntryAt(1)?.Listing == fresh
            && RemoveExpired(fresh.FoundAt + 60001);
    }

    private void RaiseAboveGame()
    {
        if (!Visible || !IsHandleCreated || GameWindow.Foreground() is not { } game) return;
        var window = GetWindow(game.Handle, 3);
        for (int examined = 0; window != IntPtr.Zero && examined < 1024; examined++, window = GetWindow(window, 3))
            if (window == Handle) return;
        SetWindowPos(Handle, new IntPtr(-1), 0, 0, 0, 0, 0x0013); // TOPMOST, NOACTIVATE | NOMOVE | NOSIZE
    }

    private sealed record WindowLayout(Rectangle Bounds, double Opacity, bool ShowOnLaunch = false);

    public void SetShowOnLaunch(bool show)
    {
        if (ShowOnLaunch == show) return;
        ShowOnLaunch = show;
        SaveLayout();
    }

    private void EnableDrag(Control handle, bool resize)
    {
        handle.MouseDown += (_, e) =>
        {
            if (e.Button != MouseButtons.Left) return;
            dragOrigin = Cursor.Position;
            dragBounds = Bounds;
            handle.Capture = true;
        };
        handle.MouseMove += (_, e) =>
        {
            if (!handle.Capture || (e.Button & MouseButtons.Left) == 0) return;
            var delta = Cursor.Position - (Size)dragOrigin;
            if (resize)
                Size = new Size(Math.Max(MinimumSize.Width, dragBounds.Width + delta.X),
                    Math.Max(MinimumSize.Height, dragBounds.Height + delta.Y));
            else
                Location = dragBounds.Location + (Size)delta;
        };
        handle.MouseUp += (_, e) => { if (e.Button == MouseButtons.Left) handle.Capture = false; };
        handle.MouseCaptureChanged += (_, _) => { if (!handle.Capture && !IsDisposed) SaveLayout(); };
    }

    protected override void OnSizeChanged(EventArgs e)
    {
        base.OnSizeChanged(e);
        UpdateShape();
    }

    private void UpdateShape()
    {
        if (Width < 24 || Height < 24) return;
        using var shape = RoundedRectangle(ClientRectangle, 11);
        Region = new Region(shape);
    }

    private static GraphicsPath RoundedRectangle(Rectangle bounds, int radius)
    {
        int diameter = radius * 2;
        var path = new GraphicsPath();
        path.AddArc(bounds.Left, bounds.Top, diameter, diameter, 180, 90);
        path.AddArc(bounds.Right - diameter, bounds.Top, diameter, diameter, 270, 90);
        path.AddArc(bounds.Right - diameter, bounds.Bottom - diameter, diameter, diameter, 0, 90);
        path.AddArc(bounds.Left, bounds.Bottom - diameter, diameter, diameter, 90, 90);
        path.CloseFigure();
        return path;
    }

    private void RestoreLayout()
    {
        try
        {
            if (JsonSerializer.Deserialize<WindowLayout>(File.ReadAllText(LayoutFile)) is not { } settings) return;
            if (Screen.AllScreens.Any(screen => screen.WorkingArea.IntersectsWith(settings.Bounds))
                && settings.Bounds.Width >= MinimumSize.Width && settings.Bounds.Height >= MinimumSize.Height)
                Bounds = settings.Bounds;
            if (settings.Opacity is >= .75 and <= 1) Opacity = settings.Opacity;
            ShowOnLaunch = settings.ShowOnLaunch;
        }
        catch (IOException) { }
        catch (JsonException) { }
    }

    private void SaveLayout()
    {
        try
        {
            Directory.CreateDirectory(LocalFiles.DirectoryPath);
            File.WriteAllText(LayoutFile, JsonSerializer.Serialize(new WindowLayout(Bounds, Opacity, ShowOnLaunch)));
        }
        catch (IOException) { }
    }

    private void AddColumn(string label, float width, int minimumWidth = 5) => grid.Columns.Add(new DataGridViewTextBoxColumn
    {
        HeaderText = label, FillWeight = width, MinimumWidth = minimumWidth, SortMode = DataGridViewColumnSortMode.NotSortable,
    });

    private Entry? EntryAt(int index) =>
        index >= 0 && index < grid.Rows.Count ? grid.Rows[index].Tag as Entry : null;

    public void ApplySnapshot(string route, string? browser, FeedTab[] tabs, FeedListing[] listings, BrowserSettings? settings = null)
    {
        connected = true;
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        listings = listings.Where(item => IsVisible(item, now)).ToArray();
        bool wasConnected = snapshots.Count != 0;
        var oldTabs = snapshots.TryGetValue(route, out var previous) ? previous.Tabs : [];
        if (tabs.Length == 0) snapshots.Remove(route);
        else snapshots[route] = new Snapshot(browser, tabs, listings, now, settings);
        if (wasConnected != (snapshots.Count != 0)) titleBar.Invalidate();
        bool tabsChanged = !oldTabs.SequenceEqual(tabs);
        if (tabsChanged || previous?.Settings != settings) UpdateControls();
        if (tabsChanged || previous is null && tabs.Length == 0)
            RenderRows();
        else if (previous is not null && (previous.Listings.Length != listings.Length
            || previous.Listings.Where((item, index) => !item.SameContent(listings[index])).Any()))
        {
            RenderRows();
        }
    }

    public void RemoveRoute(string route)
    {
        if (!snapshots.Remove(route)) return;
        UpdateControls();
        foreach (var pending in pendingActions.Values.Where(action => action.Route == route))
            pending.Reply.TrySetResult("The browser is no longer connected.");
        titleBar.Invalidate();
        RenderRows();
    }

    private bool PointerInGrid() => grid.Visible && grid.ClientRectangle.Contains(grid.PointToClient(Cursor.Position));

    private static bool SameListing(Entry left, Entry right) => left.Route == right.Route
        && left.Listing.TabId == right.Listing.TabId && left.Listing.Id == right.Listing.Id
        && left.Listing.FoundAt == right.Listing.FoundAt;

    private static bool CanOpen(FeedListing listing) => listing.State is not ("gone" or "loading")
        && IsVisible(listing, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());

    private static bool IsVisible(FeedListing listing, long now) => listing.State != "gone"
        && listing.FoundAt >= now - 60000 && listing.FoundAt <= now + 1000;

    private bool RemoveExpired(long now)
    {
        var stale = snapshots.Where(pair => pair.Value.Listings.Any(item => !IsVisible(item, now))).ToArray();
        foreach (var (route, snapshot) in stale)
            snapshots[route] = snapshot with { Listings = snapshot.Listings.Where(item => IsVisible(item, now)).ToArray() };
        return stale.Length > 0;
    }

    private int Pixels(int value) => grid.LogicalToDeviceUnits(value);

    private int HeaderHeight => Pixels(24) + nameLineHeight + secondaryLineHeight;

    private int ListingHeight(bool hasStats) => Pixels(17) + nameLineHeight
        + secondaryLineHeight + (hasStats ? Pixels(1) + secondaryLineHeight : 0);

    private void MeasureRows()
    {
        using var graphics = grid.CreateGraphics();
        const TextFormatFlags flags = TextFormatFlags.SingleLine | TextFormatFlags.NoPadding;
        nameLineHeight = TextRenderer.MeasureText(graphics, "Agjy", nameFont, Size.Empty, flags).Height + Pixels(3);
        secondaryLineHeight = TextRenderer.MeasureText(graphics, "Agjy", secondaryFont, Size.Empty, flags).Height + Pixels(3);
        grid.RowTemplate.Height = ListingHeight(false);
        foreach (DataGridViewRow row in grid.Rows)
        {
            if (row.Tag is Header) row.Height = HeaderHeight;
            else if (row.Tag is Entry entry) row.Height = ListingHeight(!string.IsNullOrEmpty(entry.Listing.Stats));
        }
        grid.Invalidate();
    }

    private void RenderRows(Point? pointer = null)
    {
        var position = pointer ?? (grid.IsHandleCreated ? grid.PointToClient(Cursor.Position) : new Point(-1, -1));
        var pin = grid.Visible && grid.ClientRectangle.Contains(position) ? hovered : null;
        hoverOrderChanged = false;
        object? anchor = grid.FirstDisplayedScrollingRowIndex is var first && first >= 0 ? grid.Rows[first].Tag : null;
        var pinnedPrefix = new Dictionary<(string Id, long FoundAt), (int Order, int Height)>();
        if (pin is not null)
        {
            foreach (DataGridViewRow row in grid.Rows)
            {
                if (row.Tag is not Entry entry || entry.Route != pin.Route || entry.Listing.TabId != pin.Listing.TabId) continue;
                pinnedPrefix[(entry.Listing.Id, entry.Listing.FoundAt)] = (row.Index, row.Height);
                if (SameListing(pin, entry)) break;
            }
        }
        collapsed.RemoveWhere(key => !snapshots.TryGetValue(key.Route, out var snapshot)
            || !snapshot.Tabs.Any(tab => tab.TabId == key.Tab));
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        int restore = -1;
        int pinnedRow = -1;
        renderingRows = true;
        grid.SuspendLayout();
        try
        {
            grid.Rows.Clear();
            foreach (var (route, snapshot) in snapshots)
            {
                foreach (var tab in snapshot.Tabs.Where(tab => tab.Enabled).OrderBy(tab => tab.TabId))
                {
                    var listings = snapshot.Listings.Where(item => tab.Live && item.TabId == tab.TabId && IsVisible(item, now))
                        .OrderByDescending(item => item.FoundAt).ToArray();
                    bool pinnedGroup = pin is not null && pin.Route == route && pin.Listing.TabId == tab.TabId
                        && listings.Any(item => item.Id == pin.Listing.Id && item.FoundAt == pin.Listing.FoundAt);
                    if (pinnedGroup)
                    {
                        // Keep the rows through the hovered item stable while inserting fresh items below it.
                        var ordered = listings.OrderBy(item => pinnedPrefix.TryGetValue((item.Id, item.FoundAt), out var old)
                            ? old.Order : int.MaxValue).ToArray();
                        hoverOrderChanged = !listings.SequenceEqual(ordered);
                        listings = ordered;
                    }
                    bool hidden = collapsed.Contains((route, tab.TabId));
                    var header = new Header(route, tab, listings.Length, hidden);
                    var index = grid.Rows.Add(tab.Title, "", "");
                    var row = grid.Rows[index];
                    row.Tag = header;
                    row.Height = HeaderHeight;
                    foreach (DataGridViewCell cell in row.Cells) cell.ToolTipText = tab.Filters;
                    if (anchor is Header old && old.Route == route && old.Tab.TabId == tab.TabId) restore = index;
                    if (hidden) continue;
                    foreach (var listing in listings)
                    {
                        var entry = new Entry(route, snapshot.Browser, listing);
                        index = grid.Rows.Add(listing.Name, listing.Price, CanOpen(listing) ? TravelLabel : "");
                        row = grid.Rows[index];
                        row.Tag = entry;
                        row.Height = pinnedGroup && pinnedPrefix.TryGetValue((listing.Id, listing.FoundAt), out var oldRow)
                            ? oldRow.Height : ListingHeight(!string.IsNullOrEmpty(listing.Stats));
                        if (pin is not null && SameListing(pin, entry)) pinnedRow = index;
                        if (anchor is Entry oldEntry && SameListing(oldEntry, entry)) restore = index;
                    }
                }
            }
            grid.ClearSelection();
            if (restore >= 0 && grid.IsHandleCreated) grid.FirstDisplayedScrollingRowIndex = restore;
            if (pinnedRow >= 0 && grid.HitTest(position.X, position.Y).RowIndex != pinnedRow)
                KeepPinnedRowUnderPointer(pinnedRow, position.Y);
        }
        finally
        {
            grid.ResumeLayout();
            renderingRows = false;
        }
        TrackHover(position, refreshPreview: true);
        status.Text = snapshots.Values.Any(snapshot => snapshot.Tabs.Any(tab => tab.Enabled))
            ? "Travel to Hideout opens the listing. Confirm in the browser."
            : connected ? "Enable the extension on a trade tab to show it here." : "Waiting for the browser…";
        grid.Invalidate();
    }

    private void KeepPinnedRowUnderPointer(int rowIndex, int pointerY)
    {
        int first = rowIndex;
        int heightBefore = 0;
        while (first > 0 && heightBefore + grid.Rows[first - 1].Height <= pointerY)
            heightBefore += grid.Rows[--first].Height;
        if (pointerY - heightBefore < grid.Rows[rowIndex].Height) grid.FirstDisplayedScrollingRowIndex = first;
    }

    private void PaintCell(object? sender, DataGridViewCellPaintingEventArgs e)
    {
        if (e.RowIndex < 0 || e.ColumnIndex < 0 || e.Graphics is not { } graphics) return;
        var textFlags = TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis
            | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.VerticalCenter;
        if (grid.Rows[e.RowIndex].Tag is Header header)
        {
            var cell = e.CellBounds;
            using var headerGap = new SolidBrush(Canvas);
            graphics.FillRectangle(headerGap, cell);
            var full = grid.GetRowDisplayRectangle(e.RowIndex, false);
            var clip = graphics.Save();
            graphics.SetClip(cell, CombineMode.Intersect);
            var tint = TabColors[(int)((uint)header.Tab.TabId % (uint)TabColors.Length)];
            using var background = new SolidBrush(Selected);
            using var rail = new SolidBrush(tint);
            int titleY = cell.Y + Pixels(13);
            var (liveButton, clearButton) = HeaderButtons(full);
            int filterY = Math.Max(titleY + nameLineHeight, liveButton.Bottom) + Pixels(2);
            using var headerShape = RoundedRectangle(new Rectangle(full.X, cell.Y + Pixels(9),
                full.Width - 2, cell.Height - Pixels(13)), 7);
            graphics.FillPath(background, headerShape);
            graphics.FillRectangle(rail, full.X + 4, cell.Y + Pixels(18), 3, cell.Height - Pixels(30));
            string title = string.IsNullOrWhiteSpace(header.Tab.Title) ? $"Trade tab {header.Tab.TabId}" : header.Tab.Title;
            string state = !header.Tab.Live ? "Live Search off" : header.Count == 0 ? "Waiting for listings"
                : $"{header.Count} recent";
            int stateWidth = clearButton.Right - liveButton.Left;
            TextRenderer.DrawText(graphics, $"{(header.Collapsed ? "▸" : "▾")}  {title}", nameFont,
                new Rectangle(full.X + 16, titleY, Math.Max(1, liveButton.Left - full.X - 25), nameLineHeight), tint,
                textFlags | TextFormatFlags.PreserveGraphicsClipping);
            TextRenderer.DrawText(graphics, state, secondaryFont,
                new Rectangle(liveButton.Left, filterY, stateWidth, secondaryLineHeight), Muted,
                textFlags | TextFormatFlags.Right | TextFormatFlags.PreserveGraphicsClipping);
            if (!string.IsNullOrWhiteSpace(header.Tab.Filters))
                TextRenderer.DrawText(graphics, header.Tab.Filters, secondaryFont,
                    new Rectangle(full.X + 29, filterY, Math.Max(1, liveButton.Left - full.X - 38), secondaryLineHeight), Muted,
                    textFlags | TextFormatFlags.PreserveGraphicsClipping);
            headerActions.TryGetValue((header.Route, header.Tab.TabId), out var action);
            PaintHeaderButton(graphics, liveButton, action == "live-search" ? "Applying…" : header.Tab.Live ? "Stop Live" : "Start Live",
                header.Tab.Live ? OverlayTheme.Surface : OverlayTheme.Hover, action is null ? Accent : Muted, textFlags);
            PaintHeaderButton(graphics, clearButton, action == "clear-tab" ? "Clearing…" : "Clear tab",
                OverlayTheme.Surface, action is null ? Ink : Muted, textFlags);
            graphics.Restore(clip);
            e.Handled = true;
            return;
        }
        if (EntryAt(e.RowIndex) is not { } entry) return;
        var item = entry.Listing;
        long age = Math.Max(0, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - item.FoundAt) / 1000;
        bool available = CanOpen(item);
        var bounds = e.CellBounds;
        int rowGap = Pixels(4);
        bounds.Height -= rowGap;
        using var fill = new SolidBrush(grid.Rows[e.RowIndex].Selected || (hovered is { } current && SameListing(entry, current))
            || age <= 5 && available ? Selected : Row);
        graphics.FillRectangle(fill, bounds);
        using var gap = new SolidBrush(Canvas);
        graphics.FillRectangle(gap, bounds.Left, bounds.Bottom, bounds.Width, rowGap);
        if (e.ColumnIndex == 0)
        {
            int titleY = bounds.Top + Pixels(6);
            int stateY = titleY + nameLineHeight + Pixels(1);
            int statsY = stateY + secondaryLineHeight + Pixels(1);
            TextRenderer.DrawText(graphics, item.Name, nameFont,
                new Rectangle(bounds.Left + 12, titleY, bounds.Width - 16, nameLineHeight),
                available ? Ink : Muted, textFlags);
            string state = item.State == "demand" ? "Item in Demand" : item.State == "loading" ? "Loading Travel…"
                : item.State == "visible" ? "On page" : "New";
            TextRenderer.DrawText(graphics, $"{state} · {age}s ago", secondaryFont,
                new Rectangle(bounds.Left + 12, stateY, bounds.Width - 16, secondaryLineHeight),
                item.State == "demand" && available ? Color.FromArgb(241, 191, 111) : Muted, textFlags);
            if (!string.IsNullOrWhiteSpace(item.Stats) && statsY + secondaryLineHeight <= bounds.Bottom)
                TextRenderer.DrawText(graphics, item.Stats, secondaryFont,
                    new Rectangle(bounds.Left + 12, statsY, bounds.Width - 16, secondaryLineHeight), Muted, textFlags);
        }
        else if (e.ColumnIndex == 1)
        {
            int x = bounds.Left + 6;
            int gapBetween = Pixels(5);
            int y = bounds.Top + (bounds.Height - nameLineHeight - gapBetween - secondaryLineHeight) / 2;
            int feeY = y + nameLineHeight + gapBetween;
            int label = 46;
            int width = bounds.Width - label - 12;
            using var divider = new Pen(Color.FromArgb(62, 78, 82));
            TextRenderer.DrawText(graphics, "Price", secondaryFont, new Rectangle(x, y, label, nameLineHeight), Muted, textFlags);
            TextRenderer.DrawText(graphics, string.IsNullOrWhiteSpace(item.Price) ? "—" : item.Price, nameFont,
                new Rectangle(x + label, y, width, nameLineHeight), available ? Accent : Muted, textFlags);
            graphics.DrawLine(divider, x, feeY - gapBetween / 2, bounds.Right - 8, feeY - gapBetween / 2);
            TextRenderer.DrawText(graphics, "Fee", secondaryFont, new Rectangle(x, feeY, label, secondaryLineHeight), Muted, textFlags);
            TextRenderer.DrawText(graphics, string.IsNullOrWhiteSpace(item.Fee) ? "—" : item.Fee + " gold",
                secondaryFont, new Rectangle(x + label, feeY, width, secondaryLineHeight), available ? Gold : Muted, textFlags);
        }
        else if (available)
        {
            int width = Math.Min(146, bounds.Width - 12);
            int height = Math.Max(Pixels(28), secondaryLineHeight + Pixels(6));
            var button = new Rectangle(bounds.Right - width - 8, bounds.Top + (bounds.Height - height) / 2, width, height);
            using var buttonFill = new SolidBrush(Accent);
            using var buttonShape = RoundedRectangle(button, 6);
            var smoothing = graphics.SmoothingMode;
            graphics.SmoothingMode = SmoothingMode.AntiAlias;
            graphics.FillPath(buttonFill, buttonShape);
            graphics.SmoothingMode = smoothing;
            TextRenderer.DrawText(graphics, TravelLabel, secondaryFont, button, Canvas,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        }
        e.Handled = true;
    }

    private void PaintHeaderButton(Graphics graphics, Rectangle bounds, string label, Color background, Color foreground,
        TextFormatFlags textFlags)
    {
        using var fill = new SolidBrush(background);
        using var border = new Pen(OverlayTheme.Border);
        using var shape = RoundedRectangle(bounds, 5);
        graphics.FillPath(fill, shape);
        graphics.DrawPath(border, shape);
        TextRenderer.DrawText(graphics, label, secondaryFont, bounds, foreground,
            textFlags | TextFormatFlags.HorizontalCenter | TextFormatFlags.PreserveGraphicsClipping);
    }

    private async Task OpenAsync(Entry entry)
    {
        if (opening || !CanOpen(entry.Listing)) return;
        ClearHover();
        opening = true;
        try
        {
            AllowBrowserToActivate(entry.Browser);
            bool sent = await NativeHost.OpenListingAsync(entry.Route, entry.Listing);
            status.Text = sent ? "Opening the listing in the browser…" : "The browser is no longer connected.";
        }
        finally { opening = false; }
    }

    private static void AllowBrowserToActivate(string? browser)
    {
        if (browser is not ("chrome" or "msedge")) return;
        bool granted = false;
        foreach (var process in Process.GetProcessesByName(browser))
        {
            using (process)
            {
                try
                {
                    if (!granted && process.MainWindowHandle != IntPtr.Zero)
                        granted = AllowSetForegroundWindow((uint)process.Id);
                }
                catch (InvalidOperationException) { }
            }
        }
    }

    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool AllowSetForegroundWindow(uint processId);

    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")]
    private static extern IntPtr GetWindow(IntPtr window, uint command);

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (e.CloseReason == CloseReason.UserClosing)
        {
            HideRequested?.Invoke();
            e.Cancel = true;
        }
        base.OnFormClosing(e);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            clock.Dispose();
            hoverDelay.Dispose();
            itemPreview.Dispose();
            feedControls?.Dispose();
            ContextMenuStrip?.Dispose();
        }
        base.Dispose(disposing);
        if (disposing)
        {
            nameFont.Dispose();
            secondaryFont.Dispose();
        }
    }
}
