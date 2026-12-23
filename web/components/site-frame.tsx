"use client";

import { PageShell, ShowcaseShell, labCatalog } from "@moritzbrantner/ui/shell";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

const pages = [
  { label: "Editor", href: "/" },
  { label: "One frame", href: "/explain/" },
  { label: "Measurements", href: "/measurements/" },
  { label: "Your GPU", href: "/analysis/" },
];

export function SiteFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname().replace("/demo/", "/");
  return (
    <ShowcaseShell
      projects={labCatalog}
      currentId="shader-lab"
      homeHref="/"
      linkComponent={Link}
      familyLabel="Labs"
      nav={pages.map((page) => ({ ...page, active: pathname === page.href }))}
      builtWith={[
        {
          label: "ui",
          href: "https://github.com/moritzbrantner/ui",
          description: "Components, theme and this page frame.",
        },
      ]}
    >
      <PageShell background="none" maxWidth="wide">
        {children}
      </PageShell>
    </ShowcaseShell>
  );
}
