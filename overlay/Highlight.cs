namespace Poe2GridOverlay;

internal sealed class Highlight : IDisposable
{
    private const int WaitForGameMs = 30000;
    private const int VisibleMs = 5000;
    private readonly Frame frame = new();
    private readonly System.Windows.Forms.Timer timer = new() { Interval = 30 };
    private Calibration? calibration;
    private Cell? target;
    private long expires;
    private long waitUntil;
    private bool mismatch;
    public event Action<string>? StatusChanged;

    public Highlight() => timer.Tick += (_, _) => Render();

    public void ShowCell(Cell cell, long startedAt)
    {
        calibration = LocalFiles.ReadCalibration();
        target = cell;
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
        if (frame.Bounds != rect) frame.Bounds = rect;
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

    private sealed class Frame : Form
    {
        public Frame()
        {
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

        protected override void OnPaint(PaintEventArgs e)
        {
            using var shadow = new Pen(Color.FromArgb(22, 27, 24), 6);
            using var edge = new Pen(Color.FromArgb(102, 255, 139), 3);
            var rect = new Rectangle(3, 3, ClientSize.Width - 7, ClientSize.Height - 7);
            e.Graphics.DrawRectangle(shadow, rect);
            e.Graphics.DrawRectangle(edge, rect);
        }
    }
}
