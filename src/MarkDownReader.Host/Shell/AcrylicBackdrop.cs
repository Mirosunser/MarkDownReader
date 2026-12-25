using System.Runtime.InteropServices;

namespace MarkDownReader.Host.Shell;

/// <summary>
/// Enables the system Acrylic backdrop for the borderless window:
///   Windows 11: DwmExtendFrameIntoClientArea(-1) + DWMWA_SYSTEMBACKDROP_TYPE = Acrylic (3).
///   Fallback:   SetWindowCompositionAttribute(ACCENT_ENABLE_ACRYLICBLURBEHIND, tinted ABGR).
///
/// Every native call is best effort. Unsupported builds, disabled transparency effects or any
/// exception leave <see cref="IsEnabled"/> false (and any partial state undone), so the host can
/// fall back to opaque theme surfaces instead of showing black or garbled pixels.
/// </summary>
public static class AcrylicBackdrop
{
    /// <summary>True only when the last TryEnable/Update succeeded for the current window.</summary>
    public static bool IsEnabled { get; private set; }

    private const int DwmwaUseImmersiveDarkMode = 20;
    private const int DwmwaUseImmersiveDarkModeLegacy = 19;
    private const int DwmwaSystemBackdropType = 38;
    private const int DwmsbtNone = 1;
    private const int DwmsbtTransientWindow = 3; // Acrylic
    private const int AccentDisabled = 0;
    private const int AccentEnableAcrylicBlurBehind = 4;
    private const int AccentFlagDrawAllLayers = 2;
    private const int WindowCompositionAttributeAccentPolicy = 19;

    [StructLayout(LayoutKind.Sequential)]
    private struct Margins
    {
        public int Left;
        public int Right;
        public int Top;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct AccentPolicy
    {
        public int AccentState;
        public int AccentFlags;
        public uint GradientColor;
        public int AnimationId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WindowCompositionAttributeData
    {
        public int Attribute;
        public IntPtr Data;
        public int SizeOfData;
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref Margins pMarInset);

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    [DllImport("user32.dll")]
    private static extern int SetWindowCompositionAttribute(IntPtr hwnd, ref WindowCompositionAttributeData data);

    /// <summary>
    /// Tries to enable Acrylic. <paramref name="tintAbgr"/> is AABBGGRR for the Win10 fallback.
    /// Returns true only when a backdrop was actually accepted; never throws.
    /// </summary>
    public static bool TryEnable(IntPtr hwnd, uint tintAbgr, bool dark)
    {
        IsEnabled = false;
        if (hwnd == IntPtr.Zero) return false;

        try
        {
            var margins = new Margins { Left = -1, Right = -1, Top = -1, Bottom = -1 };
            DwmExtendFrameIntoClientArea(hwnd, ref margins);
            ApplyDarkMode(hwnd, dark);

            // Windows 11 22H2+: system Acrylic. Older builds reject the attribute and we fall
            // through to the composition-attribute Acrylic below.
            var backdrop = DwmsbtTransientWindow;
            if (DwmSetWindowAttribute(hwnd, DwmwaSystemBackdropType, ref backdrop, sizeof(int)) == 0)
            {
                IsEnabled = true;
                return true;
            }

            if (TryLegacyAcrylic(hwnd, tintAbgr))
            {
                IsEnabled = true;
                return true;
            }

            // Neither route worked: undo any partial state so the window is a plain opaque
            // borderless window rather than a half-transparent / black one.
            TryResetBackdrop(hwnd);
            return false;
        }
        catch
        {
            IsEnabled = false;
            return false;
        }
    }

    /// <summary>Updates dark-mode / tint / backdrop after a theme change. No-op when inactive.</summary>
    public static void Update(IntPtr hwnd, uint tintAbgr, bool dark)
    {
        if (hwnd == IntPtr.Zero || !IsEnabled) return;

        try
        {
            ApplyDarkMode(hwnd, dark);
            var backdrop = DwmsbtTransientWindow;
            if (DwmSetWindowAttribute(hwnd, DwmwaSystemBackdropType, ref backdrop, sizeof(int)) == 0)
                return;
            TryLegacyAcrylic(hwnd, tintAbgr);
        }
        catch
        {
            // Keep the last successful backdrop; the surface fallback still uses the theme colors.
        }
    }

    /// <summary>
    /// Turns the backdrop off (glass setting disabled). Clears the Win11 backdrop type to None and
    /// disables the legacy accent policy. Best effort, idempotent, never throws.
    /// </summary>
    public static void Disable(IntPtr hwnd)
    {
        IsEnabled = false;
        if (hwnd == IntPtr.Zero) return;
        try
        {
            TryResetBackdrop(hwnd);
        }
        catch
        {
            // Unsupported / already off.
        }
    }

    private static void TryResetBackdrop(IntPtr hwnd)
    {
        try
        {
            var none = DwmsbtNone;
            DwmSetWindowAttribute(hwnd, DwmwaSystemBackdropType, ref none, sizeof(int));
        }
        catch
        {
            // Win10: attribute unsupported.
        }

        try
        {
            TrySetAccent(hwnd, AccentDisabled, 0, 0);
        }
        catch
        {
            // user32 entry point missing on very old Windows.
        }
    }

    private static void ApplyDarkMode(IntPtr hwnd, bool dark)
    {
        try
        {
            var useDark = dark ? 1 : 0;
            if (DwmSetWindowAttribute(hwnd, DwmwaUseImmersiveDarkMode, ref useDark, sizeof(int)) != 0)
            {
                var legacy = dark ? 1 : 0;
                DwmSetWindowAttribute(hwnd, DwmwaUseImmersiveDarkModeLegacy, ref legacy, sizeof(int));
            }
        }
        catch
        {
            // Dark-mode hint is cosmetic.
        }
    }

    private static bool TryLegacyAcrylic(IntPtr hwnd, uint tintAbgr)
    {
        try
        {
            return TrySetAccent(hwnd, AccentEnableAcrylicBlurBehind, AccentFlagDrawAllLayers, tintAbgr);
        }
        catch
        {
            return false;
        }
    }

    private static bool TrySetAccent(IntPtr hwnd, int state, int flags, uint gradientColor)
    {
        var accent = new AccentPolicy
        {
            AccentState = state,
            AccentFlags = flags,
            GradientColor = gradientColor,
            AnimationId = 0,
        };
        var size = Marshal.SizeOf(accent);
        var ptr = Marshal.AllocHGlobal(size);
        try
        {
            Marshal.StructureToPtr(accent, ptr, false);
            var data = new WindowCompositionAttributeData
            {
                Attribute = WindowCompositionAttributeAccentPolicy,
                Data = ptr,
                SizeOfData = size,
            };
            return SetWindowCompositionAttribute(hwnd, ref data) != 0;
        }
        finally
        {
            Marshal.FreeHGlobal(ptr);
        }
    }
}
