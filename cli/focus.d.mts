export interface FocusZoom {
  at: number;
  x: number;
  y: number;
  scale: number;
  hold: number;
}

export function focusTuple(text: string, index: number): Partial<FocusZoom>;
export function normalizeFocus(value: unknown, duration: number, label?: string): FocusZoom[];
