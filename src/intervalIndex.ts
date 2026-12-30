export class IntervalIndex<T> {
  private readonly entries: {
    start: number;
    end: number;
    value: T;
    maxEnd: number;
  }[];
  constructor(
    values: readonly T[],
    start: (value: T) => number,
    end: (value: T) => number,
  ) {
    let maxEnd = -Infinity;
    this.entries = values
      .map((value) => ({
        start: start(value),
        end: end(value),
        value,
        maxEnd: 0,
      }))
      .sort((a, b) => a.start - b.start);
    for (const entry of this.entries)
      entry.maxEnd = maxEnd = Math.max(maxEnd, entry.end);
  }
  containing(point: number): T[] {
    let low = 0,
      high = this.entries.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.entries[middle].start <= point) low = middle + 1;
      else high = middle;
    }
    const result: T[] = [];
    for (
      let index = low - 1;
      index >= 0 && this.entries[index].maxEnd >= point;
      index--
    ) {
      const entry = this.entries[index];
      if (entry.end >= point) result.push(entry.value);
    }
    return result.reverse();
  }
}
