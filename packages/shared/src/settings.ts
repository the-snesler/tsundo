export const LIBRARY_THEMES = ["classic", "black", "oak", "walnut"] as const;

export type LibraryTheme = (typeof LIBRARY_THEMES)[number];

export const DEFAULT_LIBRARY_THEME: LibraryTheme = "classic";

export interface UserPreferences {
  libraryTheme: LibraryTheme;
  showProgressBars: boolean;
  /** Home shows wishlisted titles in their own Wishlist section between
   *  Planned and Unreleased instead of mixing them into Planned. */
  separateWishlist: boolean;
}

export interface UserSettings extends UserPreferences {
  username: string;
  /** Whether the user's logbook is shown at `/u/<username>`. Changed through
   *  the logbook feed's settings. */
  publicProfile: boolean;
}

/** The signed-in account, as the auth endpoints report it. */
export interface AuthUser {
  /** Opaque and permanent, unlike the username. */
  id: string;
  username: string;
  isAdmin: boolean;
}
