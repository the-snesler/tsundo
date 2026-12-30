export const LIBRARY_THEMES = ["classic", "black", "oak", "walnut"] as const;

export type LibraryTheme = (typeof LIBRARY_THEMES)[number];

export const DEFAULT_LIBRARY_THEME: LibraryTheme = "classic";

export interface OwnerPreferences {
  libraryTheme: LibraryTheme;
  showProgressBars: boolean;
  /** Home shows wishlisted titles in their own Wishlist section between
   *  Planned and Unreleased instead of mixing them into Planned. */
  separateWishlist: boolean;
}

export interface OwnerSettings extends OwnerPreferences {
  username: string;
}

/** The signed-in account, as the auth endpoints report it. */
export interface AuthUser {
  /** Opaque and permanent, unlike the username. */
  id: string;
  username: string;
  isAdmin: boolean;
}
