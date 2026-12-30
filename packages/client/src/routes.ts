import {
  type RouteConfig,
  index,
  layout,
  route,
} from "@react-router/dev/routes";

export default [
  layout("App.tsx", [
    index("features/library/Library.tsx"),
    route("search", "features/search/Search.tsx"),
    route("games/:slug", "features/detail/GameDetail.tsx"),
    route("movies/:id", "features/detail/MovieDetail.tsx"),
    route("tv/:id", "features/detail/TvDetail.tsx"),
    route("books/:id", "features/detail/BookDetail.tsx"),
    route("people/:id", "features/detail/PersonDetail.tsx"),
    route("logbook", "features/logbook/Logbook.tsx"),
    route("u/:username", "features/profile/Profile.tsx"),
    route("tsundone/:year?", "features/tsundone/Tsundone.tsx"),
    route("calendar", "features/calendar/Calendar.tsx"),
    route("lists", "features/lists/Lists.tsx"),
    route("lists/:listId", "features/lists/ListView.tsx"),
    route("recommendations", "features/recommendations/Recommendations.tsx"),
    route("settings", "features/settings/Settings.tsx"),
    route("*", "catch-all.tsx"),
  ]),
] satisfies RouteConfig;
