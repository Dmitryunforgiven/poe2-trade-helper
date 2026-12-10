namespace Poe2GridOverlay;

internal sealed class GridCalibration : Form
{
    [Flags]
    private enum Edge { None = 0, Left = 1, Right = 2, Top = 4, Bottom = 8, Move = 16 }

    private const int Grip = 12;
    private readonly GameWindow game;
    private readonly int columns;
    private readonly int rows;
    private readonly Size minimumGrid;
    private readonly Label instructions = new()
    {
        AutoEllipsis = true, TextAlign = ContentAlignment.MiddleLeft, ForeColor = Color.White,
        Text = "Drag this bar to move. Resize at the edges.",
        Dock = DockStyle.Fill,
    };
    private Edge dragging;
    private Point dragOrigin;
    private Rectangle dragBounds;

    public event Action<Calibration>? Saved;

    public GridCalibration(GameWindow game, int columns, int rows)
    {
        this.game = game;
        this.columns = columns;
        this.rows = rows;
        minimumGrid = new(Math.Min(game.Client.Width, Math.Max(250, columns * 8)),
            Math.Min(game.Client.Height, Math.Max(140, rows * 8)));
        Text = "Calibrate shop grid";
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        TopMost = true;
        BackColor = Color.Magenta;
        TransparencyKey = BackColor;
        DoubleBuffered = true;
        KeyPreview = true;
        Font = new Font("Segoe UI", 9);

        var bar = new Panel
        {
            BackColor = Color.FromArgb(21, 33, 39),
            Bounds = new(Grip, Grip, 200, 36),
            Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right,
            Padding = new(9, 3, 5, 3),
        };
        var cancel = new Button
        {
            Dock = DockStyle.Right, Text = "Cancel", Width = 62, FlatStyle = FlatStyle.Flat,
            ForeColor = Color.White, BackColor = Color.FromArgb(42, 59, 64),
        };
        var save = new Button
        {
            Dock = DockStyle.Right, Text = "Save grid", Width = 80, FlatStyle = FlatStyle.Flat,
            ForeColor = Color.FromArgb(17, 24, 28), BackColor = Color.FromArgb(178, 234, 205),
        };
        save.FlatAppearance.BorderSize = 0;
        cancel.FlatAppearance.BorderSize = 0;
        cancel.Click += (_, _) => Close();
        save.Click += (_, _) => SaveGrid();
        bar.Controls.Add(instructions);
        bar.Controls.Add(save);
        bar.Controls.Add(cancel);
        foreach (var control in new Control[] { bar, instructions })
        {
            control.Cursor = Cursors.SizeAll;
            control.MouseDown += (_, e) => { if (e.Button == MouseButtons.Left) StartDrag(Edge.Move); };
        }
        Controls.Add(bar);
        Bounds = InitialBounds();
        bar.Width = ClientSize.Width - Grip * 2;
        Resize += (_, _) => Invalidate();
        KeyDown += (_, e) => { if (e.KeyCode == Keys.Escape) Close(); };
    }

    private Rectangle InitialBounds()
    {
        var client = game.Client;
        if (LocalFiles.ReadCalibration() is { } saved
            && saved.ClientSize == client.Size && saved.ProcessName.Equals(game.ProcessName, StringComparison.OrdinalIgnoreCase)
            && saved.Grid.Width >= minimumGrid.Width && saved.Grid.Height >= minimumGrid.Height)
        {
            var grid = saved.Grid;
            grid.Offset(client.Location);
            return grid;
        }
        int side = (int)(client.Height * .58);
        int x = client.Left + (int)(client.Width * .16);
        int y = client.Top + (int)(client.Height * .20);
        int width = Math.Clamp(side, minimumGrid.Width, client.Width);
        int height = Math.Clamp(side, minimumGrid.Height, client.Height);
        return new(Math.Min(x, client.Right - width), Math.Min(y, client.Bottom - height), width, height);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        int width = ClientSize.Width, height = ClientSize.Height;
        using var line = new Pen(Color.FromArgb(83, 145, 133)) { DashStyle = System.Drawing.Drawing2D.DashStyle.Dot };
        using var border = new Pen(Color.FromArgb(116, 244, 202), 3);
        for (int col = 1; col < columns; col++)
            e.Graphics.DrawLine(line, col * width / columns, 0, col * width / columns, height);
        for (int row = 1; row < rows; row++)
            e.Graphics.DrawLine(line, 0, row * height / rows, width, row * height / rows);
        e.Graphics.DrawRectangle(border, 1, 1, width - 3, height - 3);
        using var handle = new SolidBrush(border.Color);
        foreach (var p in new[] {
            new Point(0, 0), new Point(width / 2 - Grip / 2, 0), new Point(width - Grip, 0),
            new Point(0, height / 2 - Grip / 2), new Point(width - Grip, height / 2 - Grip / 2),
            new Point(0, height - Grip), new Point(width / 2 - Grip / 2, height - Grip), new Point(width - Grip, height - Grip),
        }) e.Graphics.FillRectangle(handle, new Rectangle(p, new Size(Grip, Grip)));
    }

    private Edge Hit(Point p)
    {
        var edge = p.X < Grip ? Edge.Left : p.X >= ClientSize.Width - Grip ? Edge.Right : Edge.None;
        if (p.Y < Grip) edge |= Edge.Top;
        if (p.Y >= ClientSize.Height - Grip) edge |= Edge.Bottom;
        return edge;
    }

    private void StartDrag(Edge edge)
    {
        if (edge == Edge.None) return;
        dragging = edge;
        dragOrigin = Cursor.Position;
        dragBounds = Bounds;
        Capture = true;
    }

    protected override void OnMouseDown(MouseEventArgs e)
    {
        base.OnMouseDown(e);
        if (e.Button == MouseButtons.Left) StartDrag(Hit(e.Location));
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        base.OnMouseMove(e);
        var edge = dragging == Edge.None ? Hit(e.Location) : dragging;
        Cursor = edge switch
        {
            Edge.Left | Edge.Top or Edge.Right | Edge.Bottom => Cursors.SizeNWSE,
            Edge.Right | Edge.Top or Edge.Left | Edge.Bottom => Cursors.SizeNESW,
            Edge.Left or Edge.Right => Cursors.SizeWE,
            Edge.Top or Edge.Bottom => Cursors.SizeNS,
            Edge.Move => Cursors.SizeAll,
            _ => Cursors.Default,
        };
        if (dragging == Edge.None) return;
        var client = game.Client;
        var current = Cursor.Position;
        int dx = current.X - dragOrigin.X, dy = current.Y - dragOrigin.Y;
        if (edge == Edge.Move)
        {
            Bounds = new(Math.Clamp(dragBounds.X + dx, client.Left, client.Right - dragBounds.Width),
                Math.Clamp(dragBounds.Y + dy, client.Top, client.Bottom - dragBounds.Height),
                dragBounds.Width, dragBounds.Height);
            return;
        }
        int left = dragBounds.Left, top = dragBounds.Top, right = dragBounds.Right, bottom = dragBounds.Bottom;
        if (edge.HasFlag(Edge.Left)) left = Math.Clamp(left + dx, client.Left, right - minimumGrid.Width);
        if (edge.HasFlag(Edge.Right)) right = Math.Clamp(right + dx, left + minimumGrid.Width, client.Right);
        if (edge.HasFlag(Edge.Top)) top = Math.Clamp(top + dy, client.Top, bottom - minimumGrid.Height);
        if (edge.HasFlag(Edge.Bottom)) bottom = Math.Clamp(bottom + dy, top + minimumGrid.Height, client.Bottom);
        Bounds = Rectangle.FromLTRB(left, top, right, bottom);
    }

    protected override void OnMouseUp(MouseEventArgs e)
    {
        base.OnMouseUp(e);
        dragging = Edge.None;
        Capture = false;
    }

    protected override void OnMouseCaptureChanged(EventArgs e)
    {
        base.OnMouseCaptureChanged(e);
        if (!Capture) dragging = Edge.None;
    }

    private void SaveGrid()
    {
        if (game.ReadCurrent()?.Client != game.Client)
        {
            instructions.Text = "The game window moved. Close this frame and reopen calibration.";
            return;
        }
        var grid = Bounds;
        grid.Offset(-game.Client.Left, -game.Client.Top);
        var calibration = new Calibration(game.ProcessName, game.Client.Size, grid, columns, rows);
        if (!calibration.IsValid()) return;
        try
        {
            LocalFiles.SaveCalibration(calibration);
            Saved?.Invoke(calibration);
            Close();
        }
        catch (IOException) { instructions.Text = "Could not save calibration."; }
    }
}
