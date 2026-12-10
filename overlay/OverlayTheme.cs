namespace Poe2GridOverlay;

internal static class OverlayTheme
{
    public static readonly Color Canvas = Color.FromArgb(19, 26, 30);
    public static readonly Color Surface = Color.FromArgb(27, 38, 42);
    public static readonly Color Hover = Color.FromArgb(42, 60, 60);
    public static readonly Color Border = Color.FromArgb(57, 78, 80);
    public static readonly Color Ink = Color.FromArgb(236, 244, 241);
    public static readonly Color Muted = Color.FromArgb(170, 197, 194);
    public static readonly Color Accent = Color.FromArgb(178, 234, 205);

    public static ContextMenuStrip Menu() => new()
    {
        BackColor = Surface, ForeColor = Ink, ShowImageMargin = false, Padding = new Padding(4),
        Renderer = new ToolStripProfessionalRenderer(new MenuColors()) { RoundedEdges = false },
    };

    private sealed class MenuColors : ProfessionalColorTable
    {
        public override Color ToolStripDropDownBackground => Surface;
        public override Color MenuBorder => Border;
        public override Color MenuItemBorder => Border;
        public override Color MenuItemSelected => Hover;
        public override Color MenuItemSelectedGradientBegin => Hover;
        public override Color MenuItemSelectedGradientEnd => Hover;
        public override Color MenuItemPressedGradientBegin => Hover;
        public override Color MenuItemPressedGradientMiddle => Hover;
        public override Color MenuItemPressedGradientEnd => Hover;
        public override Color SeparatorDark => Border;
        public override Color SeparatorLight => Border;
    }

    public static void Style(Button button)
    {
        button.FlatStyle = FlatStyle.Flat;
        button.FlatAppearance.BorderColor = Border;
        button.FlatAppearance.MouseOverBackColor = Hover;
        button.FlatAppearance.MouseDownBackColor = Surface;
        button.UseVisualStyleBackColor = false;
        button.BackColor = Surface;
        button.ForeColor = Ink;
        button.Cursor = Cursors.Hand;
    }

    public static void ClearItems(ContextMenuStrip menu)
    {
        foreach (ToolStripItem item in menu.Items.Cast<ToolStripItem>().ToArray()) item.Dispose();
        menu.Items.Clear();
    }
}
