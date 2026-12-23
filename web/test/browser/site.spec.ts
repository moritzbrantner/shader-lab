import { type Page, expect, test } from "@playwright/test";

const problems = new WeakMap<Page, string[]>();

test.beforeEach(({ page }) => {
  const found: string[] = [];
  problems.set(page, found);
  page.on("pageerror", (error) => found.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") found.push(message.text());
  });
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)).toEqual([]);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

/** Colors of the drawn canvas at positions between 0 and 1, from the top left. */
function colors(page: Page, at: [number, number][]): Promise<number[][]> {
  return page.getByLabel("Shader output").evaluate(
    (canvas: HTMLCanvasElement, points) =>
      new Promise<number[][]>((resolve) => {
        // The page draws in the same animation frame, before this callback.
        requestAnimationFrame(() => {
          const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext("2d")!;
          copy.drawImage(canvas, 0, 0);
          const color = ([x, y]: [number, number]) =>
            copy.getImageData(x * canvas.width, y * canvas.height, 1, 1).data.slice(0, 3);
          resolve(points.map((point) => Array.from(color(point))));
        });
      }),
    at,
  );
}

test("the GPU draws what the source says", async ({ page }) => {
  await page.goto("./");
  await expect(page.getByRole("status")).toHaveText("Running");
  // The gradient puts x in red and y, counted from the bottom, in green.
  await expect(async () => {
    const [left, right] = await colors(page, [
      [0.1, 0.9],
      [0.9, 0.1],
    ]);
    for (const channel of [0, 1]) {
      expect(Math.abs(left![channel]! - 26)).toBeLessThan(6);
      expect(Math.abs(right![channel]! - 230)).toBeLessThan(6);
    }
  }).toPass();

  const source = page.getByRole("textbox", { name: "WGSL source" });
  const edited = (await source.inputValue()).replace(
    /return vec4<f32>\(.*\);/,
    "return vec4<f32>(0.0, 1.0, 0.0, 1.0);",
  );
  await source.fill(edited);
  await source.press("Control+Enter");
  await expect(async () => {
    expect(await colors(page, [[0.5, 0.5]])).toEqual([[0, 255, 0]]);
  }).toPass();
  await source.fill("broken");
  await page.getByRole("button", { name: "Compile" }).click();
  await expect(page.getByRole("status")).toContainText("does not compile");
  expect(await colors(page, [[0.5, 0.5]])).toEqual([[0, 255, 0]]);
});

test("the pointer reaches the shader", async ({ page }) => {
  await page.goto("./?preset=pointer");
  await expect(page.getByRole("status")).toHaveText("Running");
  const canvas = (await page.getByLabel("Shader output").boundingBox())!;
  await page.mouse.move(canvas.x + canvas.width * 0.2, canvas.y + canvas.height * 0.2);
  await expect(async () => {
    const [near, far] = await colors(page, [
      [0.22, 0.2],
      [0.8, 0.8],
    ]);
    expect(near![0]!).toBeGreaterThan(far![0]! + 60);
  }).toPass();
});

test("the texture comparison ends with a result", async ({ page }) => {
  for (const address of ["analysis/", "analysis/?unaligned=off"]) {
    await page.goto(address);
    const region = page.getByRole("region", { name: "Texture size" });
    await expect(region.getByRole("status")).not.toContainText("Uploading");
    await expect(region.getByRole("status")).not.toContainText("stopped");
    await expect(region.getByRole("row", { name: /SHA-256/ })).toContainText("matches manifest");
  }
});

test("the benchmark charts show the numbers of the tables", async ({ page }) => {
  await page.goto("benchmarks/?filter=16");
  // The page arrives with simple filtering and reads the address when its code has started.
  await expect(page.locator('main [aria-pressed="true"]')).toHaveText(
    "Sharp filtering at a distance",
  );
  const costs = page.getByRole("region", { name: "Cost of hiding repetition" });
  const rows = costs.getByRole("table").getByRole("row");
  await expect(rows).toHaveCount(12);
  const column = (index: number) =>
    rows.evaluateAll(
      (all, at) => all.slice(1).map((row) => row.querySelectorAll("td")[at]!.innerText),
      index,
    );
  const bars = (name: string) =>
    costs.getByRole("list", { name }).getByRole("listitem").allInnerTexts();
  const names = await column(0);
  const joined = async (index: number) =>
    (await column(index)).map((value, row) => `${names[row]}${value}`);
  const plain = (texts: string[]) => texts.map((text) => text.replaceAll("\n", ""));
  expect(plain(await bars("Texture reads per pixel"))).toEqual(await joined(1));
  expect(plain(await bars("GPU time"))).toEqual(await joined(3));
  await costs.getByRole("button", { name: "Simple filtering" }).click();
  await expect(async () => {
    expect(plain(await bars("GPU time"))).toEqual(await joined(2));
  }).toPass();

  const sizes = page.getByRole("region", { name: "Size of the hexagons" });
  const lines = sizes.locator("polyline");
  await expect(lines).toHaveCount(4);
  for (const line of await lines.all()) await expect(line).not.toHaveCSS("stroke", "none");
  for (const [chart, first] of [
    [0, 1],
    [1, 3],
  ] as const) {
    const figure = sizes.getByRole("figure").nth(chart);
    for (const [key, row] of [
      ["Home", 1],
      ["End", 4],
    ] as const) {
      await figure.getByRole("slider").press(key);
      const cells = sizes.getByRole("row").nth(row).getByRole("cell");
      const [size, weighted, contrast] = await Promise.all(
        [0, first, first + 1].map((at) => cells.nth(at).innerText()),
      );
      await expect(figure.locator("figcaption")).toHaveText(
        `Size in tiles ${size}Weighted by brightness ${weighted}Keeping the contrast ${contrast}`,
      );
    }
  }
});

test("the old address and the link to the other labs work", async ({ page }) => {
  await page.goto("demo/");
  await expect(page.getByRole("status")).toHaveText("Running");
  await page.getByRole("button", { name: "Labs" }).click();
  await expect(
    page.getByRole("dialog", { name: "Labs" }).getByRole("link", { name: /CRDT Lab/ }),
  ).toHaveAttribute("href", "https://moritzbrantner.github.io/crdt-lab/");
});

test("a GPU that disappears while compiling is reported", async ({ page }) => {
  await page.addInitScript(() => {
    const gone = () => Promise.reject(new Error("The GPU connection was lost."));
    GPUShaderModule.prototype.getCompilationInfo = gone;
  });
  await page.goto("./");
  await expect(page.getByRole("status")).toContainText("The GPU connection was lost.");
});

test("without WebGPU the page says so and still shows the source", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "gpu", { value: undefined });
  });
  await page.goto("./");
  await expect(page.getByRole("status")).toContainText("does not offer WebGPU");
  await expect(page.getByRole("textbox", { name: "WGSL source" })).toHaveValue(/fs_main/);
  await expect(page.getByRole("button", { name: "Compile" })).toBeDisabled();
});
