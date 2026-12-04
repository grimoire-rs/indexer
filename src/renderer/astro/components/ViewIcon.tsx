// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// A view's icon: one lucide glyph for a built-in name, the index's own image
// for an `x-` name once its bytes hash to the digest in the path, otherwise
// the generic folder (design § 6.2 rule 6). The glyph mapping is not contract.
import {
  type LucideIcon,
  Box,
  Briefcase,
  BookOpen,
  Building,
  ChartBar,
  Cloud,
  Code,
  Database,
  Folder,
  FlaskConical,
  Globe,
  Heart,
  Layers,
  Lock,
  Package,
  Rocket,
  Shield,
  Star,
  Tag,
  Terminal,
  User,
  Users,
  Wrench,
  Zap,
} from "lucide-preact";
import { useEffect, useState } from "preact/hooks";

import { withBase } from "../lib/base.js";
import { verifyIconBytes } from "../lib/views.js";

export const ICON_GLYPHS: Record<string, LucideIcon> = {
  building: Building,
  briefcase: Briefcase,
  users: Users,
  user: User,
  layers: Layers,
  folder: Folder,
  box: Box,
  package: Package,
  shield: Shield,
  lock: Lock,
  flask: FlaskConical,
  rocket: Rocket,
  wrench: Wrench,
  code: Code,
  terminal: Terminal,
  book: BookOpen,
  chart: ChartBar,
  database: Database,
  cloud: Cloud,
  globe: Globe,
  star: Star,
  bolt: Zap,
  heart: Heart,
  tag: Tag,
};

export type IndexIcons = Record<string, { path: string; type: string }>;

export default function ViewIcon({
  name,
  indexIcons,
  size = 16,
}: {
  name: string | null;
  indexIcons: IndexIcons | null;
  size?: number;
}) {
  const path = name !== null && name.startsWith("x-") ? (indexIcons?.[name]?.path ?? null) : null;
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    setSrc(null);
    if (path === null) return;
    let url: string | null = null;
    let live = true;
    (async () => {
      const res = await fetch(withBase("/" + path));
      if (!res.ok) return;
      const bytes = new Uint8Array(await res.arrayBuffer());
      // Checked again after the hash: an unmount meanwhile would leak the object URL.
      if (!live || !(await verifyIconBytes(path, bytes)) || !live) return;
      const type = indexIcons?.[name!]?.type;
      url = URL.createObjectURL(new Blob([bytes], type ? { type } : undefined));
      setSrc(url);
    })().catch(() => {});
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
    // The icon's identity is its path: a new list object with the same entry is not a refetch.
  }, [path]);
  if (src) return <img class="view-icon" alt="" src={src} width={size} height={size} />;
  const Glyph = (name !== null && Object.hasOwn(ICON_GLYPHS, name) ? ICON_GLYPHS[name] : undefined) ?? Folder;
  return <Glyph size={size} aria-hidden={true} />;
}
