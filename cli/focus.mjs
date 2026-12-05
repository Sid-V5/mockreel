const fields = ['at', 'x', 'y', 'scale', 'hold'];

export function focusTuple(text, index) {
  const parts = text.split(',');
  if (parts.length > fields.length) throw new Error(`Focus ${index + 1} expects at,x,y[,scale[,hold]].`);
  return Object.fromEntries(parts.map((part, i) => [fields[i], part.trim() ? Number(part) : NaN]));
}

export function normalizeFocus(value, duration, label = 'Focus') {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array of zoom objects.`);
  return value.map((item, i) => {
    const name = `${label} ${i + 1}`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`${name} must be an object with at, x and y.`);
    for (const field of Object.keys(item)) {
      if (!fields.includes(field)) throw new Error(`${name} field "${field}" is unknown. Use ${fields.join(', ')}.`);
    }
    const { at, x, y, scale = 2.2, hold = 1.6 } = item;
    if (!Number.isFinite(at) || at < 0 || at >= duration) throw new Error(`${name} at must be at least 0 and less than ${duration} seconds.`);
    for (const [field, n] of [['x', x], ['y', y]]) {
      if (!Number.isFinite(n) || n < 0 || n > 1) throw new Error(`${name} ${field} must be a number from 0 to 1.`);
    }
    if (!Number.isFinite(scale) || scale < 1.5 || scale > 4) throw new Error(`${name} scale must be a number from 1.5 to 4.`);
    if (!Number.isFinite(hold) || hold < 0) throw new Error(`${name} hold must be a finite number of seconds, 0 or greater.`);
    return { at, x, y, scale, hold };
  }).sort((a, b) => a.at - b.at);
}
