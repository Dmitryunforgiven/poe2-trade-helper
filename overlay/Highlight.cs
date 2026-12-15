namespace Poe2GridOverlay;

internal sealed class Highlight : IDisposable
{
    private const int WaitForGameMs = 30000;
    private const int VisibleMs = 5000;
    private readonly Frame frame = new();
    private readonly System.Windows.Forms.Timer timer = new() { Interval = 30 };
    private Calibration? calibration;
    private Cell? target;
    private string price = "";
    private long expires;
    private long waitUntil;
    private bool mismatch;
    public event Action<string>? StatusChanged;

    public Highlight() => timer.Tick += (_, _) => Render();

    public void ShowCell(Cell cell, long startedAt, string? askingPrice)
    {
        calibration = LocalFiles.ReadCalibration();
        target = cell;
        price = askingPrice is { Length: <= 60 } ? askingPrice.Trim() : "";
        mismatch = false;
        expires = 0;
        waitUntil = startedAt + WaitForGameMs;
        timer.Start();
        Render();
    }

    public void Clear()
    {
        target = null;
        timer.Stop();
        frame.Hide();
    }

    private void Render()
    {
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (target is null || calibration is null || now >= (expires == 0 ? waitUntil : expires))
        {
            Clear();
            return;
        }

        var game = GameWindow.Foreground();
        var bounds = game is null ? null : calibration.Project(target, game.Client, game.ProcessName);
        if (bounds is not Rectangle rect)
        {
            frame.Hide();
            if (game is not null && !mismatch)
            {
                mismatch = true;
                StatusChanged?.Invoke("The game window no longer matches the saved grid calibration.");
            }
            return;
        }
        if (expires == 0) expires = now + VisibleMs;
        frame.Place(rect, game!.Client, price);
        if (!frame.Visible)
        {
            frame.Show();
            StatusChanged?.Invoke("Item highlighted in the game.");
        }
    }

    public void Dispose()
    {
        timer.Dispose();
        frame.Dispose();
    }

    private static Rectangle PriceBounds(Rectangle item, Rectangle client, Size size)
    {
        if (size.IsEmpty || size.Width > client.Width) return Rectangle.Empty;
        int left = Math.Clamp(item.Left + (item.Width - size.Width) / 2, client.Left, client.Right - size.Width);
        int top = item.Top - size.Height - 3;
        if (top < client.Top) top = item.Bottom + 3;
        return top + size.Height <= client.Bottom ? new(left, top, size.Width, size.Height) : Rectangle.Empty;
    }

    internal static bool VerifyLayout()
    {
        var client = new Rectangle(-1920, 100, 1920, 1080);
        var size = new Size(110, 30);
        foreach (var item in new[] { new Rectangle(-1920, 100, 50, 50), new(-50, 1130, 50, 50), new(-800, 200, 80, 160) })
        {
            var badge = PriceBounds(item, client, size);
            if (!client.Contains(badge) || badge.Size != size || badge.IntersectsWith(item)
                || (item.Top == client.Top ? badge.Top <= item.Bottom : badge.Bottom >= item.Top)
                || !PriceBounds(item, client, Size.Empty).IsEmpty) return false;
        }
        return true;
    }

    internal static void SavePreview(string path)
    {
        using var frame = new Frame();
        using var image = new Bitmap(360, 240);
        using var graphics = Graphics.FromImage(image);
        graphics.Clear(Color.FromArgb(29, 26, 24));
        frame.Place(new Rectangle(140, 80, 80, 120), new Rectangle(0, 0, 360, 240), "20 divine");
        graphics.TranslateTransform(frame.Left, frame.Top);
        frame.DrawHighlight(graphics);
        image.Save(path, System.Drawing.Imaging.ImageFormat.Png);
    }

    private sealed class Frame : Form
    {
        private Rectangle item, badge, lastClient, lastItem;
        private string label = "";
        private const TextFormatFlags Flags = TextFormatFlags.SingleLine | TextFormatFlags.HorizontalCenter
            | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.PreserveGraphicsTranslateTransform;

        public void Place(Rectangle rect, Rectangle client, string price)
        {
            if (lastItem == rect && lastClient == client && label == price) return;
            lastItem = rect;
            lastClient = client;
            label = price;
            var size = price.Length == 0 ? Size.Empty
                : TextRenderer.MeasureText(price, Font, Size.Empty, Flags) + new Size(12, 8);
            badge = PriceBounds(rect, client, size);
            var bounds = badge.IsEmpty ? rect : Rectangle.Union(rect, badge);
            item = rect;
            item.Offset(-bounds.X, -bounds.Y);
            if (!badge.IsEmpty) badge.Offset(-bounds.X, -bounds.Y);
            Bounds = bounds;
            Invalidate();
        }

        public Frame()
        {
            AutoScaleMode = AutoScaleMode.None;
            Font = new Font("Segoe UI", 18, FontStyle.Bold, GraphicsUnit.Pixel);
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            ShowInTaskbar = false;
            TopMost = true;
            BackColor = Color.Magenta;
            TransparencyKey = BackColor;
            DoubleBuffered = true;
        }

        protected override bool ShowWithoutActivation => true;

        protected override CreateParams CreateParams
        {
            get
            {
                var parameters = base.CreateParams;
                const int transparent = 0x20, toolWindow = 0x80, layered = 0x80000, noActivate = 0x08000000;
                parameters.ExStyle |= transparent | toolWindow | layered | noActivate;
                return parameters;
            }
        }

        protected override void OnPaint(PaintEventArgs e) => DrawHighlight(e.Graphics);

        public void DrawHighlight(Graphics graphics)
        {
            using var shadow = new Pen(Color.FromArgb(48, 5, 10), 8);
            using var edge = new Pen(Color.FromArgb(255, 28, 38), 4);
            var rect = new Rectangle(item.X + 4, item.Y + 4, Math.Max(1, item.Width - 9), Math.Max(1, item.Height - 9));
            graphics.DrawRectangle(shadow, rect);
            graphics.DrawRectangle(edge, rect);
            if (badge.IsEmpty) return;
            using var background = new SolidBrush(Color.FromArgb(22, 16, 11));
            using var border = new Pen(Color.FromArgb(182, 136, 65));
            graphics.FillRectangle(background, badge);
            graphics.DrawRectangle(border, badge.Left, badge.Top, badge.Width - 1, badge.Height - 1);
            TextRenderer.DrawText(graphics, label, Font, badge, Color.FromArgb(255, 222, 142), Flags);
        }
    }
}
