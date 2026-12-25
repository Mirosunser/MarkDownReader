using System.Windows.Media;

namespace MarkDownReader.Host.Shell;

/// <summary>
/// Protocol Lab token subset used by the WPF shell: the 40px title bar, its window buttons and
/// the Acrylic fallback tint. The mapping is Night -> dark, Day -> light, EyeCare -> sepia.
/// </summary>
public sealed record HostThemePalette(
    string Name,
    bool IsDark,
    Color Bg,
    Color Top,
    Color TopInk,
    Color TopMute,
    Color TopHover,
    Color TopActiveBg,
    Color TopStroke,
    Color LogoBg,
    Color LogoInk,
    Color HeadStrong)
{
    /// <summary>Legacy Win10 Acrylic tint: AABBGGRR (Bg with 0xC8 alpha, per the design system).</summary>
    public uint LegacyTintAbgr => (uint)((0xC8 << 24) | (Bg.B << 16) | (Bg.G << 8) | Bg.R);
}

public static class HostTheme
{
    public static readonly HostThemePalette Dark = new(
        Name: "dark",
        IsDark: true,
        Bg: Rgb(0x0A, 0x16, 0x26),          // --pl-bg
        Top: Rgb(0x08, 0x13, 0x1F),         // --pl-top
        TopInk: Rgb(0xE9, 0xF2, 0xFA),      // --pl-top-ink
        TopMute: Rgb(0x8F, 0xA9, 0xBE),     // --pl-top-mute
        TopHover: Rgb(0x0F, 0x27, 0x40),    // --pl-top-hover
        TopActiveBg: Rgb(0x16, 0x32, 0x4A), // --pl-top-active-bg
        TopStroke: Rgb(0x1C, 0x31, 0x45),   // --pl-top-stroke
        LogoBg: Rgb(0x35, 0xE0, 0xC8),      // --pl-logo-bg
        LogoInk: Rgb(0x06, 0x13, 0x1F),     // --pl-logo-ink
        HeadStrong: Rgb(0xFF, 0xFF, 0xFF)); // --pl-head-strong

    public static readonly HostThemePalette Light = new(
        Name: "light",
        IsDark: false,
        Bg: Rgb(0xF2, 0xF5, 0xF9),
        Top: Rgb(0xFF, 0xFF, 0xFF),
        TopInk: Rgb(0x08, 0x14, 0x1F),
        TopMute: Rgb(0x3A, 0x4E, 0x60),
        TopHover: Rgb(0xE8, 0xF0, 0xF5),
        TopActiveBg: Rgb(0xD2, 0xEB, 0xED),
        TopStroke: Rgb(0xD6, 0xE1, 0xEB),
        LogoBg: Rgb(0x0F, 0xA3, 0x94),
        LogoInk: Rgb(0xFF, 0xFF, 0xFF),
        HeadStrong: Rgb(0x08, 0x14, 0x1F));

    public static readonly HostThemePalette Sepia = new(
        Name: "sepia",
        IsDark: false,
        Bg: Rgb(0xEA, 0xE2, 0xC9),
        Top: Rgb(0xF1, 0xE9, 0xD1),
        TopInk: Rgb(0x1C, 0x1A, 0x0E),
        TopMute: Rgb(0x4A, 0x42, 0x28),
        TopHover: Rgb(0xEA, 0xE1, 0xC2),
        TopActiveBg: Rgb(0xE2, 0xD6, 0xAC),
        TopStroke: Rgb(0xD8, 0xCB, 0xA6),
        LogoBg: Rgb(0x55, 0x80, 0x3A),
        LogoInk: Rgb(0xF6, 0xEF, 0xDA),
        HeadStrong: Rgb(0x14, 0x12, 0x0A));

    public static HostThemePalette Get(string? theme)
    {
        return (theme ?? string.Empty).Trim().ToLowerInvariant() switch
        {
            "light" => Light,
            "sepia" => Sepia,
            _ => Dark,
        };
    }

    private static Color Rgb(byte r, byte g, byte b) => Color.FromRgb(r, g, b);
}
