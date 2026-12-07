export interface CursorCue {
  x: number;
  y: number;
  at: number;
  to?: { x: number; y: number };
}

export interface SiteCursor extends CursorCue {
  click: number;
  width: number;
  height: number;
}

export interface CursorSample {
  x: number;
  y: number;
  age: number;
  alpha: number;
}

export function sampleCursor(cursor: CursorCue, time: number, duration: number, click: number, out: CursorSample): CursorSample;
