import { useEffect, useState } from 'react';
import { useAppStore } from '../state/useAppStore';

/**
 * L0 canvas: clean-room CSS fluid field, optional local image/video wallpaper and the
 * ambient blobs. Every media URL is served by the host's guarded /wallpaper endpoint.
 */
export function BackgroundLayer() {
  const appearance = useAppStore((state) => state.appearance);
  const wallpapers = useAppStore((state) => state.wallpapers);
  const showToast = useAppStore((state) => state.showToast);
  const [failedVideoId, setFailedVideoId] = useState<string | null>(null);
  const selected = wallpapers.find((item) => item.id === appearance.selectedWallpaperId) ?? null;

  useEffect(() => {
    setFailedVideoId(null);
  }, [selected?.id, appearance.bgSource]);

  const showImage = appearance.bgSource === 'image' && selected?.kind === 'image';
  const showVideo =
    appearance.bgSource === 'video' &&
    selected?.kind === 'video' &&
    failedVideoId !== selected.id;
  const mode = showImage ? 'image' : showVideo ? 'video' : 'fluid';
  const mediaUrl = selected
    ? `https://local-media.invalid/wallpaper?id=${encodeURIComponent(selected.id)}`
    : '';

  return (
    <div className={`background-layer bg-${mode}`} aria-hidden="true">
      {mode === 'fluid' && <div className="bg-fluid-field" />}
      {showImage && (
        <div
          className="bg-image-field"
          style={{ backgroundImage: `url("${mediaUrl}")` }}
        />
      )}
      {showVideo && (
        <video
          key={selected?.id}
          className="bg-video-field"
          src={mediaUrl}
          autoPlay
          muted
          loop
          playsInline
          preload="auto"
          onError={() => {
            if (!selected) return;
            setFailedVideoId(selected.id);
            showToast('当前视频编码无法在 WebView2 中解码，已回退到流体背景。', 'error');
          }}
        />
      )}
      <div className="bg-media-frost" />
      <div className="bg-scrim" />
      <div className="ambient-canvas">
        <span className="ambient-blob ambient-blob-blue" />
        <span className="ambient-blob ambient-blob-alt" />
        <span className="ambient-blob ambient-blob-green" />
      </div>
    </div>
  );
}
