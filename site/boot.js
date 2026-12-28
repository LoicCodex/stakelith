// Loaded before anything is displayed, on every page: where the site runs, in which colors and in which language.
{
  const root = document.documentElement;
  const languages = ["en", "fr", "es", "de", "it", "pt"];
  const stored = (key) => { try { return localStorage.getItem(`stakelith:${key}`); } catch { return null; } };

  // The first version saved the settings under French names: we copy them, so that nobody loses their choices
  try {
    const themes = { jour: "light", nuit: "dark" };
    for (const [former, key] of [["langue", "language"], ["theme", "theme"], ["masque", "hidden"]]) {
      const value = localStorage.getItem(former);
      if (value !== null && stored(key) === null) localStorage.setItem(`stakelith:${key}`, themes[value] ?? value);
    }
  } catch { /* the browser refuses: never mind */ }

  // Published on the Internet, the site has no program behind it: the pages read the blockchain themselves
  root.classList.toggle("online", !["127.0.0.1", "localhost"].includes(location.hostname));
  root.dataset.theme = stored("theme") ?? "";

  // The chosen language, or else the first one of the browser that the site knows, or else English
  root.lang = [stored("language"), ...navigator.languages].map((l) => l?.slice(0, 2)).find((l) => languages.includes(l)) ?? "en";
  if (root.lang !== "en") {
    window.translations = fetch(`languages/${root.lang}.json`).then((response) => response.json());
    // The page stays hidden while it is being translated. If something gets stuck, it shows up in English
    setTimeout(() => root.classList.add("translated"), 2500);
  }
}
