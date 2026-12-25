export type PlotType = 'line' | 'bar';

/** Line markers sit at the endpoints. Bars occupy equal-width slots. */
export function indexAtPosition(position: number, width: number, count: number, type: PlotType): number | null {
  if (!Number.isFinite(position) || !Number.isFinite(width) || width <= 0 || count < 1) return null;
  const ratio = Math.max(0, Math.min(1, position / width));
  return type === 'bar' ? Math.min(count - 1, Math.floor(ratio * count)) : Math.round(ratio * (count - 1));
}

export function moveCursor(key: string, activeIndex: number | null, count: number) {
  if (!count) return null;
  const index = Math.min(count - 1, Math.max(0, activeIndex ?? count - 1));
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowDown': return Math.max(0, index - 1);
    case 'ArrowRight':
    case 'ArrowUp': return Math.min(count - 1, index + 1);
    case 'PageDown': return Math.max(0, index - Math.max(1, Math.ceil(count / 10)));
    case 'PageUp': return Math.min(count - 1, index + Math.max(1, Math.ceil(count / 10)));
    case 'Home': return 0;
    case 'End': return count - 1;
    case 'Escape': return null;
    default: return activeIndex;
  }
}

export function nearestPlotMarker(position: number, markers: { x: number }[]): number | null {
  if (!Number.isFinite(position) || !markers.length) return null;
  let low = 0;
  let high = markers.length - 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (position <= (markers[mid]!.x + markers[mid + 1]!.x) / 2) high = mid;
    else low = mid + 1;
  }
  return low;
}

type BalanceMarker = { x: number; y: number; date: string; scope: string; recorded: boolean };

function adjacentDays(previous: BalanceMarker, current: BalanceMarker) {
  return Date.parse(current.date + 'T00:00:00Z') - Date.parse(previous.date + 'T00:00:00Z') === 86_400_000;
}

/** Shade only consecutive observations. A carried day or a scope change
 * ends a shape, so neither gaps nor missing accounts look like fresh data. */
export function recordedBalanceArea(points: BalanceMarker[], baseline: number, dense = false) {
  const paths: string[] = [];
  let open = false;
  for (let index = 1; index < points.length; index++) {
    const left = points[index - 1]!;
    const right = points[index]!;
    if (left.recorded && right.recorded && left.scope === right.scope && adjacentDays(left, right)) {
      if (!open) paths.push(`M${left.x},${baseline} V${left.y}`);
      paths.push(dense ? `L${right.x},${right.y}` : `H${right.x} V${right.y}`);
      open = true;
    } else if (open) {
      paths.push(`V${baseline} Z`);
      open = false;
    }
  }
  if (open) paths.push(`V${baseline} Z`);
  return paths.join(' ');
}

/** Break lines when the underlying set of represented accounts changes. */
export function balancePlotPaths(
  points: BalanceMarker[],
  dense = false,
  recordedOnly = false,
) {
  const recorded: string[] = [];
  const carried: string[] = [];
  let previousPath: string[] | undefined;
  for (let index = 1; index < points.length; index++) {
    const current = points[index]!;
    const previous = points[index - 1]!;
    if (previous.scope !== current.scope || (recordedOnly && (!previous.recorded || !current.recorded || !adjacentDays(previous, current)))) {
      previousPath = undefined;
      continue;
    }
    const path = current.recorded && adjacentDays(previous, current) ? recorded : carried;
    if (path !== previousPath) path.push(`M${previous.x},${previous.y}`);
    // At a few pixels per day, vertical steps can conceal each other.
    // Connect adjacent dated observations directly, never interpolate gaps.
    if (dense && previous.recorded && path === recorded) {
      path.push(`L${current.x},${current.y}`);
      previousPath = path;
      continue;
    }
    path.push(`H${current.x}`);
    if (current.y !== previous.y) {
      if (path === carried) {
        recorded.push(`M${current.x},${previous.y}`);
        previousPath = undefined;
      }
      recorded.push(`V${current.y}`);
    } else {
      previousPath = path;
      continue;
    }
    if (path === recorded) previousPath = recorded;
  }
  return { recorded: recorded.join(' '), carried: carried.join(' ') };
}

/** Leave context around small forecast changes. A few cents should not
 * fill the entire plot or look like the account has gone to zero. */
export function forecastScale(low: number, high: number) {
  if (low <= 0) return { low, high };
  const middle = low + (high - low) / 2;
  const half = Math.max(50, high * 0.015, (high - low) / 2);
  return { low: Math.max(0, middle - half), high: middle + half };
}

/** Keep the values table bounded even on a five-year line. */
const chartValuePageSize = 12;

export function chartValueOffset(length: number, index: number) {
  return index < 0 || index >= length ? 0 : Math.floor((length - 1 - index) / chartValuePageSize) * chartValuePageSize;
}

export function chartValueWindow(length: number, offset: number, size = chartValuePageSize) {
  const first = Math.min(Math.max(0, offset), Math.max(0, Math.ceil(length / size) - 1) * size);
  const end = length - first;
  const start = Math.max(0, end - size);
  return { start, end, first, previous: first > 0 ? Math.max(0, first - size) : null, next: start > 0 ? first + size : null };
}

export function chartHeadlineSize(available: number, characters: number, featured: boolean, fontScale = 1, totalInset = 36) {
  // A 22px minimum clips international balances in a narrow chart on
  // the web. Let very long strings wrap at a readable size instead.
  const largest = featured ? 52 : 32;
  const fitted = (available - totalInset) / (Math.max(1, characters) * 0.59 * Math.max(1, fontScale));
  return { size: Math.max(16, Math.min(largest, fitted)), wrap: fitted < 16 };
}

export function chartTouchDirection(dx: number, dy: number) {
  const horizontal = Math.abs(dx);
  const vertical = Math.abs(dy);
  if (Math.max(horizontal, vertical) < 8) return 'pending';
  return horizontal > vertical ? 'scrub' : 'scroll';
}
