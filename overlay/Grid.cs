using System.Runtime.InteropServices;
using System.Text.Json;
using System.Diagnostics;

namespace Poe2GridOverlay;

internal sealed record Cell(int X, int Y, int W, int H)
{
    public bool Fits(int columns, int rows) =>
        W >= 1 && H >= 1 && W <= columns && H <= rows
        && X >= 0 && Y >= 0 && X <= columns - W && Y <= rows - H;
}

internal sealed record Calibration(
    string ProcessName, Size ClientSize, Rectangle Grid, int Columns, int Rows)
{
    public Rectangle? Project(Cell cell, Rectangle client, string processName)
    {
        if (!string.Equals(ProcessName, processName, StringComparison.OrdinalIgnoreCase)
            || client.Size != ClientSize || !cell.Fits(Columns, Rows)) return null;

        int X(int col) => client.Left + Grid.Left + (int)Math.Round((double)col * Grid.Width / Columns);
        int Y(int row) => client.Top + Grid.Top + (int)Math.Round((double)row * Grid.Height / Rows);
        return Rectangle.FromLTRB(X(cell.X), Y(cell.Y), X(cell.X + cell.W), Y(cell.Y + cell.H));
    }

    public bool IsValid() =>
        Columns is >= 1 and <= 24 && Rows is >= 1 and <= 24
        && Grid.Width >= Columns * 8 && Grid.Height >= Rows * 8
        && Grid.Left >= 0 && Grid.Top >= 0
        && Grid.Right <= ClientSize.Width && Grid.Bottom <= ClientSize.Height
        && !string.IsNullOrWhiteSpace(ProcessName);
}

internal static class LocalFiles
{
    public static string DirectoryPath { get; } = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Poe2GridOverlay");

    private static string CalibrationPath => Path.Combine(DirectoryPath, "calibration.json");

    public static Calibration? ReadCalibration()
    {
        try
        {
            var value = JsonSerializer.Deserialize<Calibration>(File.ReadAllText(CalibrationPath));
            return value?.IsValid() == true ? value : null;
        }
        catch (IOException) { return null; }
        catch (JsonException) { return null; }
    }

    public static void SaveCalibration(Calibration calibration)
    {
        Directory.CreateDirectory(DirectoryPath);
        string temporary = CalibrationPath + ".tmp";
        File.WriteAllText(temporary, JsonSerializer.Serialize(calibration));
        File.Move(temporary, CalibrationPath, overwrite: true);
    }
}

internal sealed record GameWindow(string ProcessName, Rectangle Client, IntPtr Handle)
{
    private static IntPtr previousHandle;
    private static uint previousProcessId;
    private static string? previousProcessName;

    public static bool BrowserForeground(string? browser)
    {
        if (browser is not ("chrome" or "msedge")) return false;
        var window = GetForegroundWindow();
        if (window == IntPtr.Zero || GetWindowThreadProcessId(window, out uint pid) == 0) return false;
        try
        {
            using var process = Process.GetProcessById((int)pid);
            return browser.Equals(process.ProcessName, StringComparison.OrdinalIgnoreCase)
                && window == GetForegroundWindow();
        }
        catch (Exception) { return false; }
    }

    public static GameWindow? Foreground()
    {
        IntPtr window = GetForegroundWindow();
        if (window == IntPtr.Zero) return null;
        GetWindowThreadProcessId(window, out uint pid);
        if (window != previousHandle || pid != previousProcessId)
        {
            previousHandle = window;
            previousProcessId = pid;
            previousProcessName = null;
            try
            {
                using var process = Process.GetProcessById((int)pid);
                if (process.ProcessName.StartsWith("PathOfExile", StringComparison.OrdinalIgnoreCase))
                    previousProcessName = process.ProcessName;
            }
            catch (ArgumentException) { return null; }
            catch (InvalidOperationException) { return null; }
        }
        return previousProcessName is null ? null : Read(window, previousProcessName);
    }

    public static GameWindow? FindForCalibration()
    {
        GameWindow? game = null;
        foreach (var process in Process.GetProcesses())
        {
            using (process)
            {
                try
                {
                    if (game is null && process.ProcessName.StartsWith("PathOfExile", StringComparison.OrdinalIgnoreCase)
                        && process.MainWindowTitle.StartsWith("Path of Exile 2", StringComparison.OrdinalIgnoreCase))
                    {
                        IntPtr handle = process.MainWindowHandle;
                        if (IsIconic(handle)) ShowWindow(handle, 9);
                        SetForegroundWindow(handle);
                        game = Read(handle, process.ProcessName);
                    }
                }
                catch (InvalidOperationException) { }
            }
        }
        return game;
    }

    public GameWindow? ReadCurrent() => Read(Handle, ProcessName);

    private static GameWindow? Read(IntPtr window, string name)
    {
        if (window == IntPtr.Zero || !GetClientRect(window, out var rect)
            || rect.Right <= 0 || rect.Bottom <= 0) return null;
        var origin = new NativePoint();
        if (!ClientToScreen(window, ref origin)) return null;
        return new(name, new Rectangle(origin.X, origin.Y, rect.Right, rect.Bottom), window);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NativePoint { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetClientRect(IntPtr window, out NativeRect rect);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ClientToScreen(IntPtr window, ref NativePoint point);
}
