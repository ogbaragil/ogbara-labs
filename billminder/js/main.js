/* Cleared — Bootstrap: runs init() once every script above has loaded.
   Part of the app script, split from app.js (Phase 4a). The files in js/ are
   plain scripts that share one global scope and load in the order listed in
   index.html; that order matters only where noted. */
"use strict";

/* ============ bootstrap ============ */
if (document.readyState !== "loading") init();
else document.addEventListener("DOMContentLoaded", init);
