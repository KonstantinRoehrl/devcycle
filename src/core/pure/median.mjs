// The median of a list of numbers, under one name per answer where two callers want different ones.
const inOrder = (numbers) => [...numbers].sort((a, b) => a - b);

// The middle value, or the mean of the two middle ones; 0 for an empty list.
export function median(numbers) {
  if (!numbers.length) return 0;
  const sorted = inOrder(numbers);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// The same, and null for an empty list: nothing measured is not a measured 0.
export const medianOrNull = (numbers) => (numbers.length ? median(numbers) : null);

// A value of the list itself: the upper of the two middle ones.
export const upperMedian = (numbers) => inOrder(numbers)[numbers.length >> 1];
