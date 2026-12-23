import { type SnapshotFrom, setup } from "xstate";

/**
 * What a visitor can do and what they must then see, written by hand. It imports
 * nothing from the site, so a wrong page cannot make its own expectation wrong.
 */

type Shown = { heading: string; pressed?: string };

const editor = (pressed: string): Shown => ({ heading: "Edit a shader while it runs", pressed });
const measurements = (pressed: string): Shown => ({
  heading: "What shaders cost and where GPUs disagree",
  pressed,
});
const gpu = (pressed: string): Shown => ({ heading: "What your GPU offers", pressed });

/** Every address in the site. */
export const addresses: Record<string, Shown> = {
  "/": editor("Gradient"),
  "/?preset=rings": editor("Rings"),
  "/?preset=pointer": editor("Pointer"),
  "/?preset=cells": editor("Cells"),
  "/?preset=triangle": editor("Triangle"),
  "/explain/": { heading: "From JavaScript to pixels in six steps" },
  "/measurements/": measurements("Simple filtering"),
  "/measurements/?filter=16": measurements("Sharp filtering at a distance"),
  "/analysis/": gpu("With the feature"),
  "/analysis/?unaligned=off": gpu("Without the feature"),
};

export type Event =
  | { type: "OPEN"; link: string; to: string }
  | { type: "PICK"; button: string; to: string }
  | { type: "BACK" | "FORWARD" | "RELOAD" }
  | { type: "BREAK SHADER" | "RESET" };

export const events: Event[] = [
  { type: "OPEN", link: "Editor", to: "/" },
  { type: "OPEN", link: "One frame", to: "/explain/" },
  { type: "OPEN", link: "Measurements", to: "/measurements/" },
  { type: "OPEN", link: "Your GPU", to: "/analysis/" },
  ...Object.entries(addresses)
    .filter(([, { pressed }]) => pressed)
    .map(([to, { pressed }]) => ({ type: "PICK" as const, button: pressed!, to })),
  { type: "BACK" },
  { type: "FORWARD" },
  { type: "RELOAD" },
  { type: "BREAK SHADER" },
  { type: "RESET" },
];

/** Longest history the model follows. Four let every page be followed by any other. */
const depth = 4;

type Context = { history: string[]; at: number; broken: boolean };
const address = ({ history, at }: Context) => history[at]!;
const path = (to: string) => to.split("?")[0]!;

function visit(context: Context, to: string): Context {
  if (to === address(context)) return context;
  const history = [...context.history.slice(0, context.at + 1), to];
  return { history, at: history.length - 1, broken: false };
}

const site = setup({ types: { context: {} as Context, events: {} as Event } });
const move = (next: (context: Context, event: Event) => Context) =>
  site.assign(({ context, event }) => next(context, event));
const to = (event: Event) => ("to" in event ? event.to : "");
const fits = (context: Context, event: Event) =>
  to(event) === address(context) || context.at + 1 < depth;

export const machine = site.createMachine({
  context: { history: ["/"], at: 0, broken: false },
  on: {
    OPEN: {
      guard: ({ context, event }) => fits(context, event),
      actions: move((context, event) => visit(context, to(event))),
    },
    PICK: {
      guard: ({ context, event }) =>
        path(address(context)) === path(event.to) && fits(context, event),
      actions: move((context, event) => ({ ...visit(context, to(event)), broken: false })),
    },
    BACK: {
      guard: ({ context }) => context.at > 0,
      actions: move((context) => ({ ...context, at: context.at - 1, broken: false })),
    },
    FORWARD: {
      guard: ({ context }) => context.at + 1 < context.history.length,
      actions: move((context) => ({ ...context, at: context.at + 1, broken: false })),
    },
    RELOAD: { actions: move((context) => ({ ...context, broken: false })) },
    "BREAK SHADER": {
      guard: ({ context }) => path(address(context)) === "/" && !context.broken,
      actions: move((context) => ({ ...context, broken: true })),
    },
    RESET: {
      guard: ({ context }) => context.broken,
      actions: move((context) => ({ ...context, broken: false })),
    },
  },
});

export type State = SnapshotFrom<typeof machine>;
export const addressOf = (state: State) => address(state.context);
/** What the visitor sees, without the history behind it. */
export const screenOf = (state: State) =>
  addressOf(state) + (state.context.broken ? " with a broken shader" : "");
