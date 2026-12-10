/* Copyright(C) 2026, mCast contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * identityModes.ts: The browser identity modes and the default Windows identity sites, apart from browserIdentity.ts so the settings can name them.
 */

/**
 * How Chrome presents itself: as itself (native), as Windows Chrome everywhere (windows), or as Windows Chrome only on the listed sites (auto).
 */
export type BrowserIdentityMode = "auto" | "native" | "windows";

// The modes, for the settings catalog.
export const BROWSER_IDENTITY_MODES: readonly BrowserIdentityMode[] = [ "auto", "native", "windows" ];

// The sites that get the Windows identity in auto mode unless the setting says otherwise.
export const DEFAULT_WINDOWS_IDENTITY_SITES = "verizon.com";
