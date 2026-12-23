export const share = (part: number, whole: number) => {
  const percent = (part / whole) * 100;
  return percent === 100 ? "100%" : `${Math.min(percent, 99.9).toFixed(1)}%`;
};

export const milliseconds = (value: number) => `${value.toFixed(2)} ms`;
export const wholePercent = (value: number) => `${Math.round(value * 100)}%`;
export const twoDecimals = (value: number) => value.toFixed(2);
