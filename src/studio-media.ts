import { ImageSource, VideoSource, type ScreenSource } from './engine/media';

export interface SceneMedia {
  file: File;
  video: boolean;
  poster: HTMLCanvasElement;
}

export async function openMedia(file: File, video: boolean, preview = true): Promise<ScreenSource> {
  if (video) return VideoSource.fromBlob(file, { preview });
  const url = URL.createObjectURL(file);
  try {
    return await ImageSource.fromUrl(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

interface PreparedMedia {
  media: SceneMedia;
  source?: ScreenSource;
  pending: Promise<ScreenSource>;
}

/** One paused source ahead of the playhead. Taking it transfers disposal to the stage. */
export class Lookahead {
  private slot: PreparedMedia | null = null;
  private paused = new Map<SceneMedia, ScreenSource>();

  prepare(media: SceneMedia | null, warm: (source: ScreenSource) => void) {
    if (this.slot?.media === media) return;
    this.clear();
    if (!media) return;
    const source = this.paused.get(media);
    this.paused.delete(media);
    // Rewind ahead of the cut so the decoder can deliver frame zero while paused.
    source?.tick?.(0);
    const pending = source ? Promise.resolve(source) : openMedia(media.file, media.video);
    const slot: PreparedMedia = { media, pending };
    this.slot = slot;
    // take() reports a decode failure if this scene is actually reached.
    void pending.then(source => {
      slot.source = source;
      if (this.slot === slot) warm(source);
    }).catch(() => {});
  }

  take(media: SceneMedia) {
    if (this.slot?.media !== media) return openMedia(media.file, media.video);
    const slot = this.slot;
    this.slot = null;
    return slot.source ?? slot.pending;
  }

  park(media: SceneMedia, source: ScreenSource) {
    // Destroying a live video pipeline can stall the compositor even after dispose()
    // returns. Pause it for reuse and release all parked decoders when playback stops.
    source.pause?.();
    this.paused.set(media, source);
  }

  releasePaused() {
    for (const source of this.paused.values()) source.dispose();
    this.paused.clear();
  }

  clear() {
    const slot = this.slot;
    this.slot = null;
    if (slot) void slot.pending.then(source => source.dispose(), () => {});
  }
}
