using Microsoft.Win32;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Poe2GridOverlay;

internal sealed class Setup : Form
{
    private readonly TextBox extensionId = new() { Width = 400, PlaceholderText = "32-character extension ID" };
    private readonly NumericUpDown columns = new() { Minimum = 1, Maximum = 24, Value = 12, Width = 52 };
    private readonly NumericUpDown rows = new() { Minimum = 1, Maximum = 24, Value = 12, Width = 52 };
    private readonly Label status = new() { AutoSize = true, MaximumSize = new(450, 0) };
    private readonly Button calibrate = new() { AutoSize = true, Text = "Calibrate grid" };
    private readonly CheckBox showListings = new() { AutoSize = true, Text = "Show Recent Listings" };
    private readonly ToolStripMenuItem showListingsMenu = new("Show Recent Listings");
    private readonly Highlight preview = new();
    private readonly ListingFeed feed = new();
    private readonly CancellationTokenSource listen = new();
    private readonly NotifyIcon tray;
    private GridCalibration? calibrationWindow;
    private bool exitRequested;
    private long newestMark;

    public Setup()
    {
        Text = "PoE2 Grid Overlay";
        StartPosition = FormStartPosition.CenterScreen;
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        Font = new Font("Segoe UI", 10);

        var panel = new FlowLayoutPanel
        {
            AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
            FlowDirection = FlowDirection.TopDown, WrapContents = false, Padding = new(16)
        };
        panel.Controls.Add(LabelFor("PoE2 Live Travel extension ID"));
        panel.Controls.Add(extensionId);
        var register = new Button { AutoSize = true, Text = "Connect Chrome and Edge" };
        register.Click += (_, _) => Register();
        panel.Controls.Add(register);
        showListings.Checked = feed.ShowOnLaunch;
        panel.Controls.Add(showListings);

        var size = new FlowLayoutPanel { AutoSize = true, WrapContents = false, FlowDirection = FlowDirection.LeftToRight };
        size.Controls.Add(LabelFor("Columns"));
        size.Controls.Add(columns);
        size.Controls.Add(LabelFor("Rows"));
        size.Controls.Add(rows);
        panel.Controls.Add(size);

        calibrate.Click += (_, _) => BeginCalibration();
        panel.Controls.Add(calibrate);
        var test = new Button { AutoSize = true, Text = "Test highlight" };
        test.Click += (_, _) => PreviewCell();
        panel.Controls.Add(test);
        panel.Controls.Add(status);
        Controls.Add(panel);
        LoadRegisteredId();

        var trayMenu = new ContextMenuStrip();
        showListingsMenu.Checked = showListings.Checked;
        showListingsMenu.Click += (_, _) => showListings.Checked = !showListings.Checked;
        trayMenu.Items.Add(showListingsMenu);
        trayMenu.Items.Add("Open settings", null, (_, _) => RestoreSetup());
        trayMenu.Items.Add("Quit", null, (_, _) => { exitRequested = true; Close(); });
        tray = new NotifyIcon
        {
            Icon = SystemIcons.Application,
            Text = "PoE2 Grid Overlay",
            ContextMenuStrip = trayMenu,
            Visible = true,
        };
        tray.DoubleClick += (_, _) => RestoreSetup();
        preview.StatusChanged += (value) => status.Text = value;
        showListings.CheckedChanged += (_, _) =>
        {
            showListingsMenu.Checked = showListings.Checked;
            feed.SetShowOnLaunch(showListings.Checked);
            ApplyFeedVisibility();
        };
        feed.HideRequested += () => showListings.Checked = false;
        Shown += async (_, _) =>
        {
            ApplyFeedVisibility();
            await ListenAsync();
        };

        if (LocalFiles.ReadCalibration() is { } existing)
        {
            columns.Value = existing.Columns;
            rows.Value = existing.Rows;
            status.Text = "Grid saved. You can test the highlight.";
        }
        else
        {
            status.Text = "Open Ange’s shop grid before calibrating.";
        }
    }

    private void ApplyFeedVisibility()
    {
        if (showListings.Checked && calibrationWindow is null && !exitRequested)
            feed.Show();
        else
            feed.Hide();
    }

    private void LoadRegisteredId()
    {
        try
        {
            string manifest = Path.Combine(LocalFiles.DirectoryPath, "native-host.json");
            using var config = JsonDocument.Parse(File.ReadAllText(manifest));
            string? origin = config.RootElement.GetProperty("allowed_origins")[0].GetString();
            if (origin is not null && Regex.Match(origin, "^chrome-extension://([a-p]{32})/$") is { Success: true } match)
                extensionId.Text = match.Groups[1].Value;
        }
        catch (Exception error) when (error is IOException or JsonException or KeyNotFoundException
            or InvalidOperationException or IndexOutOfRangeException) { }
    }

    private void RestoreSetup()
    {
        Show();
        WindowState = FormWindowState.Normal;
        Activate();
    }

    private async Task ListenAsync()
    {
        try
        {
            await NativeHost.ListenAsync(command =>
                InvokeAsync(() => ApplyCommand(command), listen.Token), listen.Token);
        }
        catch (OperationCanceledException) when (listen.IsCancellationRequested) { }
        catch (IOException error) { status.Text = "Could not connect to the browser. " + error.Message; }
    }

    private bool ApplyCommand(OverlayCommand command)
    {
        if (command.Kind == "ping") return true;
        if (command.Route is { } route && Guid.TryParseExact(route, "N", out _))
        {
            if (command.IsFeed)
            {
                feed.ApplySnapshot(route, command.Browser, command.Tabs!, command.Listings!, command.Settings);
                return true;
            }
            if (command.Kind == "control-result")
                return feed.CompleteAction(route, command.RequestId, command.Error);
            if (command.Kind == "feed-closed")
            {
                feed.RemoveRoute(route);
                return true;
            }
        }
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (command.StartedAt < newestMark || !NativeHost.IsCurrentCommand(command, now)) return false;
        newestMark = command.StartedAt;
        if (command.Kind == "clear")
        {
            preview.Clear();
            status.Text = "This listing does not have grid coordinates yet.";
            return true;
        }
        if (LocalFiles.ReadCalibration() is not { } settings || !command.Cell.Fits(settings.Columns, settings.Rows))
        {
            status.Text = "The listing coordinates do not fit the calibrated grid.";
            return false;
        }
        status.Text = $"Listing received ({command.X}, {command.Y}, {command.W}×{command.H}). Waiting for game focus.";
        preview.ShowCell(command.Cell, command.StartedAt, command.Price);
        return true;
    }

    private static Label LabelFor(string text) => new() { Text = text, AutoSize = true };

    private void Register()
    {
        var id = extensionId.Text.Trim();
        if (!Regex.IsMatch(id, "^[a-p]{32}$"))
        {
            status.Text = "Copy the extension ID from chrome://extensions or edge://extensions.";
            return;
        }
        try
        {
            Directory.CreateDirectory(LocalFiles.DirectoryPath);
            string manifest = Path.Combine(LocalFiles.DirectoryPath, "native-host.json");
            File.WriteAllText(manifest, JsonSerializer.Serialize(new
            {
                name = NativeHost.Name,
                description = "PoE2 Grid Overlay",
                path = Environment.ProcessPath,
                type = "stdio",
                allowed_origins = new[] { $"chrome-extension://{id}/" },
            }));
            foreach (var browser in new[] { @"Google\Chrome", @"Microsoft\Edge" })
            {
                using var key = Registry.CurrentUser.CreateSubKey(
                    $@"Software\{browser}\NativeMessagingHosts\{NativeHost.Name}");
                key.SetValue("", manifest);
            }
            status.Text = "Browser connection registered. Check it from the extension menu.";
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            status.Text = "Could not register the browser connection. " + error.Message;
        }
    }

    private void BeginCalibration()
    {
        if (calibrationWindow is not null)
        {
            calibrationWindow.Activate();
            return;
        }
        if (GameWindow.FindForCalibration() is not { } game)
        {
            status.Text = "Open Path of Exile 2 in windowed or borderless mode and bring up Ange’s shop grid.";
            return;
        }
        preview.Clear();
        calibrationWindow = new GridCalibration(game, (int)columns.Value, (int)rows.Value);
        ApplyFeedVisibility();
        calibrationWindow.Saved += _ => status.Text = "Grid saved. Use Test highlight to check the fit.";
        calibrationWindow.FormClosed += (_, _) =>
        {
            calibrationWindow = null;
            ApplyFeedVisibility();
        };
        calibrationWindow.Show();
    }

    private void PreviewCell()
    {
        var calibration = LocalFiles.ReadCalibration();
        if (calibration is null)
        {
            status.Text = "Calibrate the shop grid first.";
            return;
        }
        int height = Math.Min(4, calibration.Rows);
        var testCell = new Cell(Math.Min(4, calibration.Columns - 1), Math.Min(8, calibration.Rows - height), 1, height);
        preview.ShowCell(testCell, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), "20 divine");
        status.Text = "Switch to the game to see the five-second test highlight.";
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (!exitRequested && e.CloseReason == CloseReason.UserClosing)
        {
            Hide();
            e.Cancel = true;
        }
        base.OnFormClosing(e);
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        calibrationWindow?.Close();
        listen.Cancel();
        tray.Visible = false;
        tray.ContextMenuStrip?.Dispose();
        tray.Dispose();
        feed.Dispose();
        preview.Dispose();
        base.OnFormClosed(e);
    }
}
