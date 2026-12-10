namespace Poe2GridOverlay;

internal sealed class ItemPreview : Form
{
    private static readonly HttpClient Art = new(new HttpClientHandler
    {
        AllowAutoRedirect = false,
        UseCookies = false,
    }) { MaxResponseContentBufferSize = 512 * 1024, Timeout = TimeSpan.FromSeconds(4) };
    private static readonly Color Ink = Color.FromArgb(232, 237, 236);
    private static readonly Color Muted = Color.FromArgb(170, 192, 192);
    private static readonly Color Gold = Color.FromArgb(244, 202, 120);
    private static readonly Color Teal = Color.FromArgb(177, 229, 208);
    private readonly Font heading = new("Segoe UI Semibold", 13);
    private readonly Font body = new("Segoe UI", 9);
    private readonly Dictionary<Uri, Bitmap> icons = new();
    private readonly List<(ItemLine Line, Rectangle Bounds, Rectangle TierBounds)> lines = new();
    private readonly List<int> dividers = new();
    private FeedListing? listing;
    private Uri? icon;
    private CancellationTokenSource? download;
    private bool truncated;
    private Size layoutSpace;

    public ItemPreview()
    {
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        BackColor = Color.FromArgb(24, 31, 35);
        DoubleBuffered = true;
    }

    protected override bool ShowWithoutActivation => true;
    protected override CreateParams CreateParams
    {
        get
        {
            var parameters = base.CreateParams;
            parameters.ExStyle |= 0x08000000 | 0x00000080; // WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW
            return parameters;
        }
    }

    public void Display(FeedListing entry, Rectangle row, Rectangle feed, bool show = true)
    {
        bool contentChanged = listing is null || listing.Name != entry.Name || listing.Price != entry.Price
            || listing.Fee != entry.Fee || !ItemCard.SameContent(listing.Card, entry.Card);
        listing = entry;
        var source = ArtUri(entry.Card?.Icon);
        if (icon != source)
        {
            CancelArt();
            icon = source;
        }
        var area = Screen.FromRectangle(row).WorkingArea;
        int width = Math.Min(420, area.Width);
        int right = feed.Right + 8;
        int left = feed.Left - width - 8;
        bool fitsRight = right + width <= area.Right && right >= area.Left;
        bool fitsLeft = left >= area.Left && left + width <= area.Right;
        bool beside = fitsRight || fitsLeft;
        int above = row.Top - area.Top - 8;
        int below = area.Bottom - row.Bottom - 8;
        bool belowRow = below >= above;
        int heightLimit = Math.Max(1, Math.Min(area.Height, beside ? area.Height - 28 : Math.Max(above, below)));
        var space = new Size(width, heightLimit);
        if (contentChanged || layoutSpace != space)
        {
            LayoutCard(entry.Card, width, heightLimit);
            layoutSpace = space;
        }
        int height = Math.Min(heightLimit, Math.Max(icon is null ? 121 : 170,
            (lines.Count == 0 ? 58 : lines[^1].Bounds.Bottom) + (truncated ? 54 : 36)));
        int x = fitsRight ? right : fitsLeft ? left : Math.Clamp(row.Left, area.Left, area.Right - width);
        int y = beside ? row.Top : belowRow ? row.Bottom + 8 : row.Top - height - 8;
        Bounds = new Rectangle(x, Math.Clamp(y, area.Top, area.Bottom - height), width, height);
        if (!show) return;
        if (!Visible) Show();
        if (contentChanged) Invalidate();
        if (icon is not null && download is null && !icons.ContainsKey(icon))
        {
            download = new CancellationTokenSource();
            _ = LoadArtAsync(icon, download.Token);
        }
    }

    private void LayoutCard(ItemCard? card, int width, int heightLimit)
    {
        int textLeft = icon is null ? 16 : 94;
        int textWidth = width - textLeft - 16;
        var tiers = (card?.Lines ?? []).Where(line => !string.IsNullOrWhiteSpace(line.Tier)).ToArray();
        int tierWidth = tiers.Length == 0 ? 0 : Math.Min(112, tiers.Max(line => TextRenderer.MeasureText(line.Tier, body).Width) + 10);
        int y = string.IsNullOrWhiteSpace(card?.Title) || string.IsNullOrWhiteSpace(card.BaseType) ? 58 : 76;
        lines.Clear();
        dividers.Clear();
        string? group = null;
        truncated = false;
        foreach (var line in card?.Lines ?? [])
        {
            if (string.IsNullOrWhiteSpace(line.Text)) continue;
            var nextGroup = line.Kind == "requirement" ? "property" : line.Kind;
            bool separate = group is not null && nextGroup != group;
            int leading = line.Kind is "mod" or "implicit" || !string.IsNullOrWhiteSpace(line.Tier) ? tierWidth : 0;
            int widthAvailable = Math.Max(1, textWidth - leading);
            int height = Math.Max(19, TextRenderer.MeasureText(line.Text, body, new Size(widthAvailable, 0), Wrap).Height + 3);
            if (y + height + (separate ? 10 : 0) + 54 > heightLimit) { truncated = true; break; }
            if (separate)
            {
                dividers.Add(y + 3);
                y += 10;
            }
            lines.Add((line, new Rectangle(textLeft + leading, y, widthAvailable, height),
                new Rectangle(textLeft, y, Math.Max(0, leading - 8), 19)));
            group = nextGroup;
            y += height;
        }
    }

    public void Dismiss()
    {
        CancelArt();
        Hide();
    }

    private void CancelArt()
    {
        download?.Cancel();
        download?.Dispose();
        download = null;
    }

    private const TextFormatFlags Wrap = TextFormatFlags.WordBreak | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix;

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        if (listing is not { } entry) return;
        var graphics = e.Graphics;
        var accent = entry.Card?.Rarity switch { "Unique" => Color.FromArgb(228, 163, 106), "Rare" => Gold, _ => Teal };
        using var accentFill = new SolidBrush(accent);
        graphics.FillRectangle(accentFill, 0, 0, Width, 3);
        string title = string.IsNullOrWhiteSpace(entry.Card?.Title) ? entry.Name : entry.Card.Title;
        var titleFlags = TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding;
        TextRenderer.DrawText(graphics, title, heading, new Rectangle(16, 13, Width - 32, 25), accent, titleFlags);
        if (entry.Card is { Title.Length: > 0, BaseType.Length: > 0 } card)
            TextRenderer.DrawText(graphics, card.BaseType, body, new Rectangle(16, 40, Width - 32, 20), Muted, titleFlags);

        if (icon is not null && icons.TryGetValue(icon, out var image))
        {
            double scale = Math.Min(60d / image.Width, 101d / image.Height);
            int w = Math.Max(1, (int)(image.Width * scale)), h = Math.Max(1, (int)(image.Height * scale));
            graphics.DrawImage(image, 16 + (60 - w) / 2, 60 + (101 - h) / 2, w, h);
        }
        using var divider = new Pen(Color.FromArgb(54, 67, 70));
        foreach (int y in dividers) graphics.DrawLine(divider, icon is null ? 16 : 94, y, Width - 16, y);
        foreach (var (line, bounds, tierBounds) in lines)
        {
            var color = line.Kind switch
            {
                "metric" => Teal, "mod" => Color.FromArgb(188, 195, 243), "implicit" => Color.FromArgb(179, 209, 241),
                "flag" => Color.FromArgb(246, 147, 136), "requirement" => Muted, _ => Ink,
            };
            TextRenderer.DrawText(graphics, line.Text, body, bounds, color, Wrap);
            if (!string.IsNullOrWhiteSpace(line.Tier))
            {
                var tierColor = line.Tier.StartsWith('P') && !line.Tier.Contains('S') ? Color.FromArgb(246, 147, 136)
                    : line.Tier.StartsWith('S') && !line.Tier.Contains('P') ? Color.FromArgb(161, 206, 247) : Gold;
                TextRenderer.DrawText(graphics, line.Tier, body, tierBounds, tierColor, titleFlags);
            }
        }
        if (truncated)
            TextRenderer.DrawText(graphics, "More details in the browser", body,
                new Rectangle(16, Height - 49, Width - 32, 19), Muted, titleFlags);
        graphics.DrawLine(divider, 16, Height - 28, Width - 16, Height - 28);
        string price = string.IsNullOrWhiteSpace(entry.Price) ? "—" : entry.Price;
        string fee = string.IsNullOrWhiteSpace(entry.Fee) ? "—" : entry.Fee + " gold";
        TextRenderer.DrawText(graphics, $"Price   {price}", body,
            new Rectangle(16, Height - 23, Width / 2 - 20, 19), Teal, titleFlags);
        TextRenderer.DrawText(graphics, $"Fee   {fee}", body,
            new Rectangle(Width / 2, Height - 23, Width / 2 - 16, 19), Gold, titleFlags | TextFormatFlags.Right);
    }

    private static Uri? ArtUri(string? value) => Uri.TryCreate(new Uri("https://www.pathofexile.com"), value, out var uri)
        && uri.Scheme == "https" && uri.IsDefaultPort && uri.UserInfo.Length == 0
        && uri.Host is "web.poecdn.com" or "www.pathofexile.com"
        && (uri.AbsolutePath.StartsWith("/image/") || uri.AbsolutePath.StartsWith("/gen/image/"))
        ? uri : null;

    private async Task LoadArtAsync(Uri uri, CancellationToken token)
    {
        try
        {
            using var response = await Art.GetAsync(uri, token);
            if (!response.IsSuccessStatusCode || response.Content.Headers.ContentType?.MediaType
                    is not ("image/png" or "image/jpeg" or "image/gif")) return;
            using var stream = await response.Content.ReadAsStreamAsync(token);
            using var source = Image.FromStream(stream);
            if (token.IsCancellationRequested || source.Width > 1024 || source.Height > 1024) return;
            if (icons.Count >= 30 && icons.Remove(icons.Keys.First(), out var old)) old.Dispose();
            icons[uri] = new Bitmap(source);
            Invalidate();
        }
        catch (Exception error) when (error is HttpRequestException or OperationCanceledException
            or IOException or ArgumentException or System.Runtime.InteropServices.ExternalException) { }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            Dismiss();
            foreach (var image in icons.Values) image.Dispose();
            heading.Dispose();
            body.Dispose();
        }
        base.Dispose(disposing);
    }
}
