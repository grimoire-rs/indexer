// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// What the view editor's footer menu and a bookmarked tab's menu share: the six
// ways to add or share a view, and the arrow-key walk of a menu. Kept apart so
// the tab menu can use them without loading the editor.
import { Braces, Code, FolderRoot, Globe, type LucideIcon, Share2, Sparkles } from "lucide-preact";

import { VSCODE_MIN_LINE } from "../lib/viewexport.js";
import type { EditorAction } from "./ViewEditor.js";

export type CopyKey = "copyGlobal" | "copyProject" | "shareLink" | "indexEntry" | "aiPrompt";
export type FormKey = CopyKey | "vscode";

export const FORMS: { key: FormKey; title: string; label: string; text: string; Icon: LucideIcon }[] = [
  { key: "copyGlobal", title: "Copy the command that adds this view for all your projects", label: "Copy the command that adds this view at global scope", text: "Global command", Icon: Globe },
  { key: "copyProject", title: "Copy the command that adds this view to this project", label: "Copy the command that adds this view at project scope", text: "Project command", Icon: FolderRoot },
  { key: "vscode", title: `Add this view via VS Code (${VSCODE_MIN_LINE})`, label: "Add this view via VS Code", text: "Open in VS Code", Icon: Code },
  { key: "shareLink", title: "Copy a link to this view", label: "Copy a link to this view", text: "Share link", Icon: Share2 },
  { key: "indexEntry", title: "Copy the entry for the index repository", label: "Copy the entry for the index repository", text: "Index entry", Icon: Braces },
  { key: "aiPrompt", title: "Copy a prompt that asks an agent to add this view to the index repository", label: "Copy a prompt that asks an agent to add this view to the index repository", text: "AI prompt", Icon: Sparkles },
];

/** The forms one tab's view offers; a form missing from `actions` is not offered for that view. */
export interface TabForms {
  vscode: { url: string | null; reason: string | null };
  actions: Partial<Record<CopyKey, EditorAction>>;
}

/** Arrow keys, Home and End move focus across `items`, wrapping; returns whether the key was one of them. */
export function walkMenu(event: KeyboardEvent, items: HTMLElement[]): boolean {
  const at = items.indexOf(document.activeElement as HTMLElement);
  const last = items.length - 1;
  const next =
    event.key === "ArrowDown" ? (at >= last ? 0 : at + 1)
    : event.key === "ArrowUp" ? (at <= 0 ? last : at - 1)
    : event.key === "Home" ? 0
    : event.key === "End" ? last
    : null;
  if (next === null) return false;
  event.preventDefault();
  items[next]?.focus();
  return true;
}
