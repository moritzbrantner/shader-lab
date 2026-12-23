const missing =
  "This browser does not offer WebGPU. Current versions of Chrome, Edge, Safari and Firefox do on most computers.";

export async function requestAdapter(): Promise<GPUAdapter> {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw new Error(navigator.gpu ? "The browser found no usable GPU." : missing);
  return adapter;
}

export function describeAdapter({ info }: GPUAdapter): string {
  const names = [info.vendor, info.architecture, info.device, info.description];
  return [...new Set(names.filter(Boolean))].join(", ") || "Not reported by the browser";
}

export const formatNumber = (value: number) => value.toLocaleString("en-US");

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
