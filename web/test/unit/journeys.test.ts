import { expect, test } from "bun:test";

import { addresses, events } from "../journeys/model";
import { name, planJourneys } from "../journeys/plan";

test("the journeys reach every address and use every action", () => {
  const { journeys, pairs } = planJourneys();
  const editors = Object.keys(addresses).filter((address) => /^\/(\?|$)/.test(address));
  const covered = [...pairs].map((pair) => pair.split(" | ") as [string, string]);
  const screens = new Set(covered.map(([screen]) => screen));
  expect([...screens].sort()).toEqual(
    [
      ...Object.keys(addresses),
      ...editors.map((address) => `${address} with a broken shader`),
    ].sort(),
  );
  expect(new Set(covered.map(([, action]) => action))).toEqual(new Set(events.map(name)));
  expect(journeys.length).toBeLessThan(18);
});
