using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;

namespace MarkDownReader.Host.Shell;

/// <summary>
/// Keeps a borderless window inside the monitor work area when maximized, so the taskbar never
/// covers the bottom of the reader. Uses the standard WM_GETMINMAXINFO clamp.
/// </summary>
public static class MaximizeWorkAreaHook
{
    private const int WmGetMinMaxInfo = 0x0024;
    private const int MonitorDefaultToNearest = 2;

    /// <summary>Attach once, before the window handle is created (e.g. right after InitializeComponent).</summary>
    public static void Attach(Window window)
    {
        if (window == null) throw new ArgumentNullException(nameof(window));
        window.SourceInitialized += (_, _) =>
        {
            try
            {
                var hwnd = new WindowInteropHelper(window).EnsureHandle();
                HwndSource.FromHwnd(hwnd)?.AddHook(WndProc);
            }
            catch
            {
                // If the hook cannot be installed, the window still works; only the clamp is lost.
            }
        };
    }

    private static IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg != WmGetMinMaxInfo || lParam == IntPtr.Zero)
            return IntPtr.Zero;

        try
        {
            var info = Marshal.PtrToStructure<MinMaxInfo>(lParam);
            var monitor = MonitorFromWindow(hwnd, MonitorDefaultToNearest);
            if (monitor != IntPtr.Zero)
            {
                var monitorInfo = new MonitorInfo { Size = Marshal.SizeOf<MonitorInfo>() };
                if (GetMonitorInfo(monitor, ref monitorInfo))
                {
                    var work = monitorInfo.Work;
                    var screen = monitorInfo.Monitor;
                    info.MaxPosition.X = Math.Abs(work.Left - screen.Left);
                    info.MaxPosition.Y = Math.Abs(work.Top - screen.Top);
                    info.MaxSize.X = Math.Abs(work.Right - work.Left);
                    info.MaxSize.Y = Math.Abs(work.Bottom - work.Top);
                    info.MaxTrackSize = info.MaxSize;
                    Marshal.StructureToPtr(info, lParam, true);
                    handled = true;
                }
            }
        }
        catch
        {
            // Let DefWindowProc provide the default maximized bounds.
        }
        return IntPtr.Zero;
    }

    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromWindow(IntPtr hwnd, int flags);

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    private static extern bool GetMonitorInfo(IntPtr hMonitor, ref MonitorInfo lpmi);

    [StructLayout(LayoutKind.Sequential)]
    private struct Point
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MinMaxInfo
    {
        public Point Reserved;
        public Point MaxSize;
        public Point MaxPosition;
        public Point MinTrackSize;
        public Point MaxTrackSize;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    private struct MonitorInfo
    {
        public int Size;
        public Rect Monitor;
        public Rect Work;
        public int Flags;
    }
}
