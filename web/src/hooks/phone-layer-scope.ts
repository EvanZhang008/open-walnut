/**
 * The phone layer a subtree sits on.
 *
 * A layer that opens another one inside it (the notifications panel's letter opening a file, a
 * Settings pane opening its rules file) wraps that part in `PhoneLayerScope`; every phone layer
 * registered under it takes it as its `parentId` unless it names one itself (usePhoneOverlay). So
 * the inner layer registers above it even when both register in one tick (a rotation back to
 * phone, a reload), Back closes the inner one first, and a wider window that keeps the inner one
 * keeps the one holding it (2026-12-13: a file opened from a letter sat under the panel, and one
 * Back closed both). The id is the owner's layer id while that layer is meant to be open, null
 * otherwise (a child of a layer that is not open would never register).
 */
import { createContext, createElement, type ReactNode } from 'react';

export const PhoneLayerParentContext = createContext<string | null>(null);

export function PhoneLayerScope({ id, children }: { id: string | null; children?: ReactNode }) {
  return createElement(PhoneLayerParentContext.Provider, { value: id }, children);
}
