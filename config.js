/* =====================================================================
   Biyaheng Pampanga — site settings
   Edit ONLY this file to connect the website to the Admin Module,
   the report inbox, and Google Maps live traffic / ETA.
   Full instructions: docs/ADMIN_GUIDE.md
   ===================================================================== */
window.BP_CONFIG = {
  /* 1) ADMIN MODULE ENDPOINT (Google Apps Script web app URL ending in /exec).
        When set, the website reads stops, routes, fare settings and advisories
        from your Admin Workbook, and sends reports to its Moderation inbox.
        Leave "" to use the bundled CSV files in this folder instead. */
  ADMIN_API_URL: "https://script.google.com/macros/s/AKfycbxi7-AButJ_sZTLUvlkxWkztv4Xh-VLw2QEaQLME0PF11pkvkT1dRv2eBqMOK7WZ_-4-w/exec",

  /* 2) BUNDLED / PUBLISHED CSV SOURCES (used only when ADMIN_API_URL is ""). */
  STOPS_CSV_URL: "./stops.csv",
  ROUTES_CSV_URL: "./routes.csv",
  SETTINGS_CSV_URL: "./settings.csv",
  ADVISORIES_CSV_URL: "./advisories.csv",

  /* 3) OPTIONAL fallbacks for the report forms (used only if ADMIN_API_URL is ""). */
  FORM_ENDPOINT: "https://formspree.io/f/mljnewqp",                              // e.g. https://formspree.io/f/xxxxxxx
  REPORT_EMAIL: "serafinodarishi@gmail.com",   // mailto fallback address

  /* 4) LIVE TRAFFIC + ETA (Google Maps Platform).
        Paste your restricted browser key between the quotes. With no key the
        site still works: it shows typical travel times for the hour of day and
        a button that opens Google Maps' live-traffic layer. */
  GOOGLE_MAPS_API_KEY: "",
  GOOGLE_MAP_ID: "",                  // optional Map ID; "" uses Google's DEMO_MAP_ID
  ETA_AUTO_REFRESH_MINUTES: 5,        // 0 = never auto-refresh (the Refresh button still works)
  MAX_LIVE_REQUESTS_PER_VISIT: 30,    // safety cap on traffic-aware route requests per visit

  /* 5) MAP DEFAULTS (centre of Pampanga). */
  MAP_CENTER: { lat: 15.07, lng: 120.65 },
  MAP_ZOOM: 10
};
