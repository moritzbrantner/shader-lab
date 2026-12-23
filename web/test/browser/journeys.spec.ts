import { type Page, expect, test } from "@playwright/test";
import { transition } from "xstate";

import { type Event, type State, addressOf, addresses, machine } from "../journeys/model";
import { name, planJourneys, start } from "../journeys/plan";

const { journeys } = planJourneys();

async function act(page: Page, event: Event) {
  switch (event.type) {
    case "OPEN": {
      const menu = page.getByRole("button", { name: "Menu" });
      if (await menu.isVisible()) await menu.click();
      return page.getByRole("link", { name: event.link, exact: true }).first().click();
    }
    case "PICK":
      return page.getByRole("button", { name: event.button, exact: true }).click();
    case "BACK":
      return page.goBack();
    case "FORWARD":
      return page.goForward();
    case "RELOAD":
      return page.reload();
    case "BREAK SHADER":
      await page.getByRole("textbox", { name: "WGSL source" }).fill("this is not a shader");
      return page.getByRole("button", { name: "Compile" }).click();
    case "RESET":
      return page.getByRole("button", { name: "Reset" }).click();
  }
}

async function expectState(page: Page, state: State) {
  const address = addressOf(state);
  const shown = addresses[address]!;
  await expect(page).toHaveURL((url) => url.pathname + url.search === `/shader-lab${address}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(shown.heading);
  if (shown.pressed) {
    await expect(page.getByRole("main").locator('[aria-pressed="true"]')).toHaveText(shown.pressed);
  }
  const path = address.split("?")[0];
  if (path === "/") {
    const { broken } = state.context;
    await expect(page.getByRole("status")).toHaveText(
      broken ? "The shader does not compile. The last working shader stays on screen." : "Running",
    );
    await expect(page.getByRole("list", { name: "Compiler messages" })).toHaveCount(broken ? 1 : 0);
  }
  if (path === "/measurements/") {
    const hash = page.getByRole("row", { name: /^Integer hash/ }).getByRole("cell");
    await expect(hash).toHaveText(["Integer hash", "100%", "100%", "100%"]);
  }
}

test.describe.configure({ mode: "parallel" });

for (const [index, journey] of journeys.entries()) {
  test(`journey ${index + 1} of ${journeys.length}`, async ({ page }) => {
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(error.message));
    await page.goto("./");
    let state: State = start;
    await expectState(page, state);
    for (const event of journey) {
      state = transition(machine, state, event)[0];
      await test.step(name(event), async () => {
        await act(page, event);
        await expectState(page, state);
      });
    }
    expect(problems).toEqual([]);
  });
}

test("a broken link shows the default instead of failing", async ({ page }) => {
  await page.goto("./?preset=nope");
  await expect(page.locator('main [aria-pressed="true"]')).toHaveText("Gradient");
  await expect(page.getByRole("status")).toHaveText("Running");
});
