export type Preset = { id: string; label: string; question: string; source: string };

export const presetInfo = [
  {
    id: "gradient",
    label: "Gradient",
    question: "How do interpolated coordinates become a color?",
  },
  { id: "rings", label: "Rings", question: "How does a shader react to time and size?" },
  { id: "pointer", label: "Pointer", question: "How does your pointer reach every pixel?" },
  { id: "cells", label: "Cells", question: "How much structure is possible without a texture?" },
  { id: "triangle", label: "Triangle", question: "What is the smallest shader that draws?" },
];
