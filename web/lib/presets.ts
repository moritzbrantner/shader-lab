export type Preset = { id: string; label: string; question: string; hint: string; source: string };

export const presetInfo = [
  {
    id: "gradient",
    label: "Gradient",
    question: "How do interpolated coordinates become a color?",
    hint: "Change 6.283185 to 30.0 for narrower bands of blue.",
  },
  {
    id: "rings",
    label: "Rings",
    question: "How does a shader react to time and size?",
    hint: "Change 42.0 to 100.0 for thinner rings.",
  },
  {
    id: "pointer",
    label: "Pointer",
    question: "How does your pointer reach every pixel?",
    hint: "Move over the picture, then change 14.0 to 4.0 for a larger glow.",
  },
  {
    id: "cells",
    label: "Cells",
    question: "How much structure is possible without a texture?",
    hint: "Change 12.0 to 30.0 for more and smaller dots.",
  },
  {
    id: "triangle",
    label: "Triangle",
    question: "What is the smallest shader that draws?",
    hint: "Change 0.22 to 1.0 for a different color.",
  },
];
