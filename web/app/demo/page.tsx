import type { Metadata } from "next";

import Editor from "../page";

/** The editor's earlier address, kept so existing links work. */
export const metadata: Metadata = {
  title: "Editor",
  alternates: { canonical: "https://moritzbrantner.github.io/shader-lab/" },
};

export default Editor;
