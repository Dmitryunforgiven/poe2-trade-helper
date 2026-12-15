using System.Buffers.Binary;
using System.IO.Pipes;
using System.Text.Json;

namespace Poe2GridOverlay;

internal sealed record OverlayCommand(string Kind, int X, int Y, int W, int H, long StartedAt,
    FeedListing[]? Listings = null, string? Route = null, string? Browser = null, FeedTab[]? Tabs = null,
    BrowserSettings? Settings = null, string? RequestId = null, string? Error = null, string? Price = null)
{
    public Cell Cell => new(X, Y, W, H);
    public bool IsFeed => Kind == "feed" && Tabs is { Length: <= 100 } && Listings is { Length: <= 40 };
}

internal sealed record FeedTab(int TabId, string Search, string Title, string Filters, bool Live,
    bool Enabled = true, bool AutoClick = false, bool CanLive = false, string? FeedName = null, PriceLimits? PriceLimits = null)
{
    public string Label => string.IsNullOrWhiteSpace(Title) ? $"Trade tab {TabId}" : Title;
}
internal sealed record PriceLimits(long? Exalted = null, long? Divine = null, long? Chaos = null);
internal sealed record BrowserSettings(long PauseUntil, ClickDelays? Delays);
internal sealed record ClickDelays(int MinDelay, int MaxDelay, int CooldownSeconds);
internal sealed record OverlayAction(string Type, string? RequestId = null, FeedListing? Listing = null,
    int? TabId = null, string? Search = null, bool? Enabled = null, bool? AutoClick = null,
    bool? Live = null, string? FeedName = null, int? Minutes = null, ClickDelays? Delays = null,
    PriceLimits? PriceLimits = null);
internal sealed record FeedListing(int TabId, string Id, long FoundAt, string Name, string Price, string State,
    string? Stats = null, string? Fee = null, ItemCard? Card = null)
{
    public bool SameContent(FeedListing other) => TabId == other.TabId && Id == other.Id && FoundAt == other.FoundAt
        && Name == other.Name && Price == other.Price && State == other.State && Stats == other.Stats && Fee == other.Fee
        && ItemCard.SameContent(Card, other.Card);
}
internal sealed record ItemCard(string? Title, string? BaseType, string? Rarity, string? Icon, ItemLine[]? Lines)
{
    public static bool SameContent(ItemCard? left, ItemCard? right) => ReferenceEquals(left, right)
        || left is not null && right is not null && left.Title == right.Title && left.BaseType == right.BaseType
            && left.Rarity == right.Rarity && left.Icon == right.Icon
            && (left.Lines ?? []).SequenceEqual(right.Lines ?? []);
}
internal sealed record ItemLine(string Kind, string Text, string? Tier = null);

internal static class NativeHost
{
    public const string Name = "com.poe2.grid_overlay";
    private static readonly string PipeName =
        Environment.GetEnvironmentVariable("POE2_GRID_TEST_PIPE") ?? "Poe2GridOverlay.Display.1";
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
    };

    public static void Run()
    {
        using var input = Console.OpenStandardInput();
        using var output = Console.OpenStandardOutput();
        using var lifetime = new CancellationTokenSource();
        using var writeLock = new SemaphoreSlim(1);
        Task? actions = null;
        var route = Guid.NewGuid().ToString("N");

        async Task ReplyAsync<T>(T message)
        {
            await writeLock.WaitAsync(lifetime.Token).ConfigureAwait(false);
            try
            {
                await WritePacketAsync(output, JsonSerializer.SerializeToUtf8Bytes(message, Json), lifetime.Token)
                    .ConfigureAwait(false);
            }
            finally { writeLock.Release(); }
        }

        try
        {
            while (ReadAsync<OverlayCommand>(input, lifetime.Token).GetAwaiter().GetResult() is { } message)
            {
                if (message.Kind == "foreground")
                {
                    ReplyAsync(new { kind = "foreground", message.RequestId,
                        allowed = GameWindow.BrowserForeground(message.Browser) }).GetAwaiter().GetResult();
                    continue;
                }
                bool current = message.Kind == "ping"
                    || IsCurrentCommand(message, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                if (message.IsFeed)
                {
                    actions ??= ListenPipeAsync<OverlayAction>(ActionPipe(route), async action =>
                    {
                        if (action is { Type: "open-listing", Listing: { } listing })
                            await ReplyAsync(new { kind = "open-listing", listing }).ConfigureAwait(false);
                        else
                            await ReplyAsync(new { kind = "overlay-action", action }).ConfigureAwait(false);
                        return true;
                    }, lifetime.Token);
                    message = message with { Route = route };
                    current = true;
                }
                else if (message.Kind == "control-result" && Guid.TryParseExact(message.RequestId, "N", out _))
                {
                    message = message with { Route = route };
                    current = true;
                }
                bool delivered = current && SendAsync(PipeName, message).GetAwaiter().GetResult();
                ReplyAsync(new
                {
                    ok = true,
                    kind = message.Kind,
                    startedAt = message.StartedAt,
                    delivered,
                    calibrated = LocalFiles.ReadCalibration() is not null,
                }).GetAwaiter().GetResult();
            }
        }
        catch (IOException) { }
        finally
        {
            lifetime.Cancel();
            try { actions?.GetAwaiter().GetResult(); }
            catch (OperationCanceledException) { }
            if (actions is not null)
                SendAsync(PipeName, new OverlayCommand("feed-closed", 0, 0, 0, 0, 0, Route: route))
                    .GetAwaiter().GetResult();
        }
    }

    public static bool IsCurrentCommand(OverlayCommand message, long now) =>
        message.StartedAt >= now - 5000 && message.StartedAt <= now + 1000
        && (message.Kind == "clear" || message.Kind == "mark" && message.Cell.Fits(24, 24));

    public static Task ListenAsync(Func<OverlayCommand, Task<bool>> receive, CancellationToken cancellation) =>
        ListenPipeAsync(PipeName, receive, cancellation);

    public static Task<bool> OpenListingAsync(string route, FeedListing listing) =>
        SendActionAsync(route, new OverlayAction("open-listing", Listing: listing));

    public static Task<bool> SendActionAsync(string route, OverlayAction action) =>
        Guid.TryParseExact(route, "N", out _) ? SendAsync(ActionPipe(route), action) : Task.FromResult(false);

    private static string ActionPipe(string route) => PipeName + ".Actions." + route;

    private static async Task ListenPipeAsync<T>(
        string pipeName, Func<T, Task<bool>> receive, CancellationToken cancellation) where T : class
    {
        while (!cancellation.IsCancellationRequested)
        {
            using var server = new NamedPipeServerStream(pipeName, PipeDirection.InOut, 1,
                PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            try
            {
                await server.WaitForConnectionAsync(cancellation).ConfigureAwait(false);
                using var requestTimeout = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
                requestTimeout.CancelAfter(2000);
                var command = await ReadAsync<T>(server, requestTimeout.Token).ConfigureAwait(false);
                bool accepted = command is not null && await receive(command).ConfigureAwait(false);
                await server.WriteAsync(new byte[] { accepted ? (byte)1 : (byte)0 }, requestTimeout.Token)
                    .ConfigureAwait(false);
            }
            catch (IOException) { }
            catch (OperationCanceledException) when (!cancellation.IsCancellationRequested) { }
        }
    }

    private static async Task<bool> SendAsync<T>(string pipeName, T message)
    {
        using var client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        using var timeout = new CancellationTokenSource(900);
        try
        {
            await client.ConnectAsync(timeout.Token).ConfigureAwait(false);
            await WritePacketAsync(client, JsonSerializer.SerializeToUtf8Bytes(message, Json), timeout.Token)
                .ConfigureAwait(false);
            var reply = new byte[1];
            await client.ReadExactlyAsync(reply, timeout.Token).ConfigureAwait(false);
            return reply[0] == 1;
        }
        catch (IOException) { return false; }
        catch (OperationCanceledException) { return false; }
    }

    private static async Task<T?> ReadAsync<T>(Stream stream, CancellationToken cancellation) where T : class
    {
        var header = new byte[4];
        await stream.ReadExactlyAsync(header, cancellation).ConfigureAwait(false);
        int length = BinaryPrimitives.ReadInt32LittleEndian(header);
        if (length is < 2 or > 1048576) return null;
        var payload = new byte[length];
        await stream.ReadExactlyAsync(payload, cancellation).ConfigureAwait(false);
        try { return JsonSerializer.Deserialize<T>(payload, Json); }
        catch (JsonException) { return null; }
    }

    private static async Task WritePacketAsync(Stream stream, byte[] payload, CancellationToken cancellation)
    {
        var header = new byte[4];
        BinaryPrimitives.WriteInt32LittleEndian(header, payload.Length);
        await stream.WriteAsync(header, cancellation).ConfigureAwait(false);
        await stream.WriteAsync(payload, cancellation).ConfigureAwait(false);
        await stream.FlushAsync(cancellation).ConfigureAwait(false);
    }
}
